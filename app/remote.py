"""The shared Apple TV connection: connect and reconnect, pyatv listeners, state for browsers.

Features (sleep timer, cast, scenes, pairing) are separate objects that hold a reference to
the Remote; commands from browsers are dispatched in commands.py.
"""

import asyncio
import logging
import time

import pyatv
from pyatv.const import FeatureName, FeatureState, KeyboardFocusState, Protocol
from pyatv.interface import AudioListener, DeviceListener, KeyboardListener, PowerListener, PushListener
from pyatv.storage.file_storage import FileStorage

from cast import Caster
from config import APP_ICONS, ENV_TV_HOST, ENV_TV_ID, PYATV_CONF, SETTINGS_FILE, VERSION
from devices import enum_name, has_creds, is_tvos, send_wake_on_lan
from pairing import Pairing
from scenes import Scenes
from settings import Settings
from sleep import SleepTimer

log = logging.getLogger("couchwand")

# Features the UI shows or hides, keyed by the name the browser sees.
FEATURES = {
    "seek": FeatureName.SetPosition,
    "shuffle": FeatureName.SetShuffle,
    "repeat": FeatureName.SetRepeat,
    "volume": FeatureName.SetVolume,
    "outputs": FeatureName.SetOutputDevices,
    "accounts": FeatureName.SwitchAccount,
    "cast": FeatureName.PlayUrl,
    "screensaver": FeatureName.Screensaver,
    "control_center": FeatureName.ControlCenter,
}


class NeedsSetup(Exception):
    """No paired device to connect to yet."""


def _safe(read, default=None):
    """Read a pyatv property that raises when the device does not support it."""
    try:
        return read()
    except Exception:  # noqa: BLE001
        return default


class Remote(DeviceListener, PushListener, PowerListener, KeyboardListener, AudioListener):
    def __init__(self):
        self.tv = None
        self.conf = None
        self.storage = None
        self.settings = Settings(SETTINGS_FILE)
        self.clients = set()  # open WebSockets
        self.status = "starting"
        self.error = None
        self.name = None
        self.power = None
        self.keyboard = False
        self.playing = None
        self.apps = None  # cached app list
        self.artwork = None  # (artwork_id, bytes, mimetype)
        self.volume = None  # 0-100 when the TV reports it (AirPlay speakers), else None
        self.features = {}
        self.sleep_timer = SleepTimer(self)
        self.caster = Caster(self)
        self.scenes = Scenes(self)
        self.pairing = Pairing(self)
        self._storage_mtime = None
        self._storage_lock = asyncio.Lock()
        self._lost = asyncio.Event()
        self._kick = asyncio.Event()
        self._task = None
        self._bg = set()

    # ---- lifecycle -------------------------------------------------------

    async def start(self):
        self.storage = FileStorage(str(PYATV_CONF), asyncio.get_running_loop())
        await self.reload_storage(force=True)
        self._task = asyncio.create_task(self._run())

    async def stop(self):
        if self._task:
            self._task.cancel()
        self.sleep_timer.cancel()
        self.caster.cancel()
        self.scenes.cancel()
        await self.pairing.cancel_all()
        await self._close()

    @property
    def target(self):
        """Identifier of the TV to use: TV_ID, else the one chosen in the UI."""
        return ENV_TV_ID or self.settings.get("device")

    @property
    def connected(self):
        return self.status == "connected"

    def reconnect(self):
        """Drop the current connection (if any) and connect again now."""
        self._lost.set()
        self._kick.set()

    def kick(self):
        """Try to connect now instead of waiting for the retry delay."""
        self._kick.set()

    async def _run(self):
        delay = 2
        while True:
            try:
                await self._connect()
                delay = 2
                await self._lost.wait()
                log.info("Disconnected from %s; reconnecting", self.name)
            except asyncio.CancelledError:
                raise
            except NeedsSetup as exc:
                await self._set_status("setup", str(exc))
                delay = 10
            except Exception as exc:  # noqa: BLE001 - keep retrying whatever happens
                log.warning("Connect failed: %s", exc)
                await self._set_status("error", str(exc) or exc.__class__.__name__)
                delay = min(delay * 2, 30)
            finally:
                await self._close()
            self._kick.clear()
            try:
                await asyncio.wait_for(self._kick.wait(), delay)
            except asyncio.TimeoutError:
                pass

    async def _set_status(self, status, error=None):
        self.status, self.error = status, error
        await self.broadcast()

    async def _close(self):
        tv, self.tv = self.tv, None
        if tv:
            try:
                await asyncio.gather(*tv.close(), return_exceptions=True)
            except Exception:  # noqa: BLE001
                pass

    async def reload_storage(self, force=False):
        """Pick up changes to the credentials file made outside the server.

        Skipped while a web pairing is in flight: reloading would swap the settings
        object the pairing writes its credentials into.
        """
        async with self._storage_lock:
            mtime = _safe(lambda: PYATV_CONF.stat().st_mtime)
            if self.pairing.active and not force:
                return
            if force or mtime != self._storage_mtime:
                await self.storage.load()
                self._storage_mtime = mtime
                self.settings.reload()

    async def save_storage(self):
        async with self._storage_lock:
            await self.storage.save()
            self._storage_mtime = _safe(lambda: PYATV_CONF.stat().st_mtime)

    async def scan(self, host=None, timeout=5, **kwargs):
        if host:
            kwargs["hosts"] = [host]
        return await pyatv.scan(asyncio.get_running_loop(), storage=self.storage, timeout=timeout, **kwargs)

    async def _connect(self):
        self._lost.clear()
        await self._set_status("searching")
        await self.reload_storage()

        target = self.target
        confs = await self.scan(ENV_TV_HOST or self.settings.get("host"), **({"identifier": target} if target else {}))
        paired = [c for c in confs if has_creds(c, Protocol.Companion)]
        paired.sort(key=lambda c: (not is_tvos(c), not has_creds(c, Protocol.AirPlay)))
        if not paired:
            if target and not confs:
                raise RuntimeError(f"Apple TV {target} not found on the network")
            raise NeedsSetup("No Apple TV paired yet. Open setup to pair one.")
        conf = paired[0]

        tv = await pyatv.connect(conf, asyncio.get_running_loop(), storage=self.storage)
        self.tv, self.conf, self.name = tv, conf, conf.name
        self.apps = self.artwork = self.playing = None
        tv.listener = tv.power.listener = tv.keyboard.listener = tv.audio.listener = self
        tv.push_updater.listener = self
        tv.push_updater.start()
        self._read_volume()
        self._refresh_features()
        mac = conf.device_info.mac
        if mac and self.settings.get("mac") != mac:
            self.settings.update(mac=mac)
        self.power = _safe(lambda: enum_name(tv.power.power_state))
        self.keyboard = _safe(lambda: tv.keyboard.text_focus_state == KeyboardFocusState.Focused, False)
        log.info("Connected to %s (%s) at %s", conf.name, conf.identifier, conf.address)
        await self._set_status("connected")

    def require(self):
        if not self.tv:
            raise RuntimeError("Not connected to the Apple TV")
        return self.tv

    async def wait_connected(self, timeout):
        end = time.monotonic() + timeout
        while not self.tv and time.monotonic() < end:
            self.kick()
            await asyncio.sleep(1)
        return self.require()

    async def wake(self):
        """Wake-on-LAN magic packet, then reconnect (for a TV in deep sleep)."""
        mac = self.settings.get("mac")
        if not mac:
            raise RuntimeError("MAC address unknown; connect once first")
        send_wake_on_lan(mac)
        log.info("Sent wake-on-LAN to %s", mac)
        if self.tv:
            await self.tv.power.turn_on()
        else:
            self.kick()
        return {"woke": True}

    # ---- pyatv listeners -------------------------------------------------

    def connection_lost(self, exception):
        self._lost.set()

    def connection_closed(self):
        self._lost.set()

    def playstatus_update(self, updater, playstatus):
        self.playing = self._now_playing(playstatus)
        self._refresh_features()
        app = _safe(lambda: self.tv.metadata.app)
        if app and app.identifier:
            self.settings.add_recent(app.identifier)
        self.sleep_timer.on_playstatus(playstatus)
        self.spawn(self.broadcast())

    def playstatus_error(self, updater, exception):
        log.debug("Push update error: %s", exception)

    def volume_update(self, old_level, new_level):
        self.volume = round(new_level)
        log.info(
            "Volume reported: %s%% (level %s)",
            self.volume,
            "available" if self.features.get("volume") else "not available",
        )
        self.spawn(self.broadcast())

    def volume_device_update(self, output_device, old_level, new_level):
        pass

    def outputdevices_update(self, old_devices, new_devices):
        self.spawn(self.broadcast())

    def powerstate_update(self, old_state, new_state):
        self.power = enum_name(new_state)
        self.spawn(self.broadcast())

    def focusstate_update(self, old_state, new_state):
        self.keyboard = new_state == KeyboardFocusState.Focused
        self.spawn(self.broadcast())

    def _read_volume(self):
        available = _safe(lambda: self.tv.features.in_state(FeatureState.Available, FeatureName.Volume), False)
        self.volume = _safe(lambda: round(self.tv.audio.volume)) if available else None

    def _refresh_features(self):
        self.features = {
            key: _safe(lambda n=name: self.tv.features.in_state(FeatureState.Available, n), False)
            for key, name in FEATURES.items()
        }
        if not self.features["volume"]:
            self.volume = None
        elif self.volume is None:
            self._read_volume()

    def spawn(self, coro):
        """Run a coroutine in the background from a sync callback, keeping a reference."""
        task = asyncio.ensure_future(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    # ---- state for browsers ----------------------------------------------

    def _now_playing(self, p):
        app = _safe(lambda: self.tv.metadata.app)
        return {
            "title": p.title,
            "artist": p.artist,
            "album": p.album,
            "series": p.series_name,
            "season": p.season_number,
            "episode": p.episode_number,
            "state": enum_name(p.device_state),
            "media": enum_name(p.media_type),
            "position": p.position,
            "total": p.total_time,
            "shuffle": enum_name(p.shuffle),
            "repeat": enum_name(p.repeat),
            "at": time.time(),
            "app": app.name if app else None,
            "app_id": app.identifier if app else None,
            "artwork": _safe(lambda: self.tv.metadata.artwork_id) or None,
        }

    def snapshot(self):
        connected = self.connected
        return {
            "type": "state",
            "version": VERSION,
            "status": self.status,
            "error": self.error,
            "name": self.name,
            "device": self.conf.identifier if connected and self.conf else None,
            "nowplaying": bool(connected and self.conf and has_creds(self.conf, Protocol.AirPlay)),
            "power": self.power,
            "keyboard": self.keyboard,
            "playing": self.playing if connected else None,
            "volume": self.volume if connected and self.features.get("volume") else None,
            "features": self.features if connected else {},
            "sleep": self.sleep_timer.state,
            "cast": self.caster.current,
            "favorites": self.settings.get("favorites", []),
            "recents": self.settings.get("recents", []),
            "scenes": self.settings.get("scenes", []),
            "can_wake": bool(self.settings.get("mac")),
            "icons": APP_ICONS,
        }

    async def _send_all(self, msg):
        for ws in list(self.clients):
            try:
                await ws.send_json(msg)
            except Exception:  # noqa: BLE001
                self.clients.discard(ws)

    async def broadcast(self):
        await self._send_all(self.snapshot())

    async def notify(self, text):
        await self._send_all({"type": "toast", "text": text})

    async def artwork_bytes(self, wanted=None):
        """Current artwork, or None if it is no longer the one asked for (browsers cache it by id)."""
        tv = self.require()
        art_id = tv.metadata.artwork_id
        if wanted and wanted != art_id:
            return None
        if self.artwork and self.artwork[0] == art_id:
            return self.artwork[1:]
        art = await tv.metadata.artwork(width=600, height=600)
        if not art or not art.bytes:
            return None
        self.artwork = (art_id, art.bytes, art.mimetype or "image/jpeg")
        return self.artwork[1:]
