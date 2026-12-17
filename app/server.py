"""Couchwand: a web remote for Apple TV, built on pyatv + aiohttp.

One long-lived pyatv connection is shared by every browser. Browsers talk to
the server over a WebSocket: they send remote commands and receive state
pushes (connection status, power, keyboard focus, now playing). Setup (scan,
pair, choose device, forget) is plain JSON over HTTP under /api/setup/.

Credentials live in pyatv's FileStorage ($HOME/.pyatv.conf).
"""

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from pathlib import Path

import aiohttp
import pyatv
from aiohttp import WSMsgType, web
from pyatv.const import (
    InputAction,
    KeyboardFocusState,
    OperatingSystem,
    PairingRequirement,
    PowerState,
    Protocol,
)
from pyatv.interface import (
    DeviceListener,
    KeyboardListener,
    PowerListener,
    PushListener,
)
from pyatv.storage.file_storage import FileStorage

log = logging.getLogger("couchwand")

BIND = os.environ.get("BIND", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8095"))
TOKEN = os.environ.get("REMOTE_TOKEN", "").strip()
ENV_TV_ID = os.environ.get("TV_ID", "").strip() or None
ENV_TV_HOST = os.environ.get("TV_HOST", "").strip() or None
DATA = Path.home()
PYATV_CONF = DATA / ".pyatv.conf"
APP_CONF = DATA / "couchwand.json"
STATIC = Path(__file__).parent / "static"

# App icons: Apple TV does not expose them, so look them up on the App Store by bundle ID.
APP_ICONS = os.environ.get("APP_ICONS", "on").strip().lower() not in ("off", "0", "false", "no")
ICON_COUNTRIES = list(dict.fromkeys(
    c for c in (os.environ.get("APP_ICONS_COUNTRY", "us").strip().lower(), "us") if c))
ICON_DIR = DATA / "icons"
ICON_MISS_TTL = 7 * 86400          # retry apps without an icon after a week
BUNDLE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")

COOKIE = "couchwand_session"
# The cookie holds a value derived from the token, not the token itself.
SESSION = hmac.new(TOKEN.encode(), b"couchwand-session", hashlib.sha256).hexdigest() if TOKEN else ""
PUBLIC_PATHS = {"/healthz", "/manifest.webmanifest", "/static/icon.svg"}

ACTIONS = {"tap": InputAction.SingleTap, "double": InputAction.DoubleTap, "hold": InputAction.Hold}
# remote_control methods that take an InputAction
NAV = {"up", "down", "left", "right", "select", "menu", "home"}
# remote_control methods with no arguments
SIMPLE = {"play_pause", "next", "previous", "skip_forward", "skip_backward", "top_menu", "stop"}

PAIRABLE = {"companion": Protocol.Companion, "airplay": Protocol.AirPlay}
PAIRING_TTL = 300


class NeedsSetup(Exception):
    """No paired device to connect to yet."""


def _enum(value):
    return value.name if value is not None else None


def _has_creds(conf, protocol):
    service = conf.get_service(protocol)
    return bool(service and service.credentials)


def _matches(conf, identifier):
    return identifier in conf.all_identifiers


def _load_app_conf():
    try:
        return json.loads(APP_CONF.read_text())
    except (OSError, ValueError):
        return {}


def _save_app_conf(data):
    tmp = APP_CONF.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    tmp.replace(APP_CONF)


class Remote(DeviceListener, PushListener, PowerListener, KeyboardListener):
    def __init__(self):
        self.tv = None
        self.conf = None
        self.storage = None
        self.clients = set()
        self.status = "starting"
        self.error = None
        self.name = None
        self.power = None
        self.keyboard = False
        self.playing = None
        self.apps = None
        self.artwork = None  # (artwork_id, bytes, mimetype)
        self.pairings = {}   # session id -> dict
        self.scanned = {}    # identifier -> BaseConfig from the last setup scan
        self.app_conf = _load_app_conf()
        self._storage_mtime = None
        self._lost = asyncio.Event()
        self._kick = asyncio.Event()
        self._storage_lock = asyncio.Lock()
        self._task = None
        self._bg = set()

    # ---- lifecycle -------------------------------------------------------

    async def start(self):
        self.storage = FileStorage(str(PYATV_CONF), asyncio.get_running_loop())
        await self._reload_storage(force=True)
        self._task = asyncio.create_task(self._run())

    async def stop(self):
        if self._task:
            self._task.cancel()
        for sid in list(self.pairings):
            await self.cancel_pairing(sid)
        await self._close()

    @property
    def target(self):
        return ENV_TV_ID or self.app_conf.get("device")

    def reconnect(self):
        """Drop the current connection (if any) and connect again now."""
        self._lost.set()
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
                self.status, self.error = "setup", str(exc)
                await self.broadcast()
                delay = 10
            except Exception as exc:  # noqa: BLE001 - keep retrying whatever happens
                log.warning("Connect failed: %s", exc)
                self.status, self.error = "error", str(exc) or exc.__class__.__name__
                await self.broadcast()
                delay = min(delay * 2, 30)
            finally:
                await self._close()
            self._kick.clear()
            try:
                await asyncio.wait_for(self._kick.wait(), delay)
            except asyncio.TimeoutError:
                pass

    async def _close(self):
        tv, self.tv = self.tv, None
        if tv:
            try:
                await asyncio.gather(*tv.close(), return_exceptions=True)
            except Exception:  # noqa: BLE001
                pass

    async def _reload_storage(self, force=False):
        """Pick up changes to the credentials file made outside the server.

        Skipped while a web pairing is in flight: reloading would swap the settings
        object the pairing writes its credentials into.
        """
        async with self._storage_lock:
            try:
                mtime = PYATV_CONF.stat().st_mtime
            except FileNotFoundError:
                mtime = None
            if self.pairings and not force:
                return
            if force or mtime != self._storage_mtime:
                await self.storage.load()
                self._storage_mtime = mtime
                self.app_conf = _load_app_conf()

    async def _save_storage(self):
        async with self._storage_lock:
            await self.storage.save()
            try:
                self._storage_mtime = PYATV_CONF.stat().st_mtime
            except FileNotFoundError:
                pass

    async def _connect(self):
        self._lost.clear()
        self.status, self.error = "searching", None
        await self.broadcast()
        await self._reload_storage()

        loop = asyncio.get_running_loop()
        kwargs = {"storage": self.storage, "timeout": 5}
        target = self.target
        if target:
            kwargs["identifier"] = target
        host = ENV_TV_HOST or self.app_conf.get("host")
        if host:
            kwargs["hosts"] = [host]
        confs = await pyatv.scan(loop, **kwargs)

        paired = [c for c in confs if _has_creds(c, Protocol.Companion)]
        paired.sort(key=lambda c: (
            c.device_info.operating_system != OperatingSystem.TvOS,
            not _has_creds(c, Protocol.AirPlay),
        ))
        if not paired:
            if target and not confs:
                raise RuntimeError(f"Apple TV {target} not found on the network")
            raise NeedsSetup("No Apple TV paired yet. Open setup to pair one.")
        conf = paired[0]

        tv = await pyatv.connect(conf, loop, storage=self.storage)
        self.tv, self.conf, self.name = tv, conf, conf.name
        self.apps = self.artwork = self.playing = None
        tv.listener = self
        tv.push_updater.listener = self
        tv.push_updater.start()
        tv.power.listener = self
        tv.keyboard.listener = self
        try:
            self.power = _enum(tv.power.power_state)
        except Exception:  # noqa: BLE001
            self.power = None
        try:
            self.keyboard = tv.keyboard.text_focus_state == KeyboardFocusState.Focused
        except Exception:  # noqa: BLE001
            self.keyboard = False
        self.status = "connected"
        log.info("Connected to %s (%s) at %s", conf.name, conf.identifier, conf.address)
        await self.broadcast()

    # ---- pyatv listeners -------------------------------------------------

    def connection_lost(self, exception):
        self._lost.set()

    def connection_closed(self):
        self._lost.set()

    def playstatus_update(self, updater, playstatus):
        self.playing = self._playing(playstatus)
        self._spawn(self.broadcast())

    def playstatus_error(self, updater, exception):
        log.debug("Push update error: %s", exception)

    def powerstate_update(self, old_state, new_state):
        self.power = _enum(new_state)
        self._spawn(self.broadcast())

    def focusstate_update(self, old_state, new_state):
        self.keyboard = new_state == KeyboardFocusState.Focused
        self._spawn(self.broadcast())

    def _spawn(self, coro):
        task = asyncio.ensure_future(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)

    # ---- state -----------------------------------------------------------

    def _playing(self, p):
        data = {
            "title": p.title,
            "artist": p.artist,
            "album": p.album,
            "series": p.series_name,
            "season": p.season_number,
            "episode": p.episode_number,
            "state": _enum(p.device_state),
            "media": _enum(p.media_type),
            "position": p.position,
            "total": p.total_time,
            "at": time.time(),
            "app": None,
            "artwork": None,
        }
        try:
            app = self.tv.metadata.app
            data["app"] = app.name if app else None
        except Exception:  # noqa: BLE001
            pass
        try:
            data["artwork"] = self.tv.metadata.artwork_id or None
        except Exception:  # noqa: BLE001
            pass
        return data

    def snapshot(self):
        connected = self.status == "connected"
        return {
            "type": "state",
            "status": self.status,
            "error": self.error,
            "name": self.name,
            "device": self.conf.identifier if connected and self.conf else None,
            "nowplaying": bool(connected and self.conf and _has_creds(self.conf, Protocol.AirPlay)),
            "power": self.power,
            "keyboard": self.keyboard,
            "playing": self.playing if connected else None,
        }

    async def broadcast(self):
        msg = self.snapshot()
        for ws in list(self.clients):
            try:
                await ws.send_json(msg)
            except Exception:  # noqa: BLE001
                self.clients.discard(ws)

    async def artwork_bytes(self):
        tv = self._require()
        art_id = tv.metadata.artwork_id
        if self.artwork and self.artwork[0] == art_id:
            return self.artwork[1:]
        art = await tv.metadata.artwork(width=600, height=600)
        if not art or not art.bytes:
            return None
        self.artwork = (art_id, art.bytes, art.mimetype or "image/jpeg")
        return self.artwork[1:]

    # ---- remote commands -------------------------------------------------

    def _require(self):
        if not self.tv:
            raise RuntimeError("Not connected to the Apple TV")
        return self.tv

    async def command(self, msg):
        tv = self._require()
        cmd = msg.get("cmd")
        rc = tv.remote_control

        if cmd in NAV:
            await getattr(rc, cmd)(ACTIONS.get(msg.get("action"), InputAction.SingleTap))
        elif cmd in SIMPLE:
            await getattr(rc, cmd)()
        elif cmd in ("volume_up", "volume_down"):
            await getattr(tv.audio, cmd)()
        elif cmd == "power":
            if tv.power.power_state == PowerState.On:
                await tv.power.turn_off()
            else:
                await tv.power.turn_on()
        elif cmd == "text_set":
            await tv.keyboard.text_set(str(msg.get("text", ""))[:500])
        elif cmd == "text_clear":
            await tv.keyboard.text_clear()
        elif cmd == "text_get":
            return {"text": await tv.keyboard.text_get() or ""}
        elif cmd == "apps":
            if self.apps is None or msg.get("refresh"):
                apps = await tv.apps.app_list()
                self.apps = sorted(
                    ({"name": a.name, "id": a.identifier} for a in apps),
                    key=lambda a: (a["name"] or "").casefold(),
                )
            return {"apps": self.apps, "icons": APP_ICONS}
        elif cmd == "launch":
            await tv.apps.launch_app(str(msg["id"]))
        else:
            raise ValueError(f"Unknown command: {cmd}")
        return None

    # ---- setup: scan, pair, select, forget -------------------------------

    def _describe(self, conf):
        services = {}
        for key, proto in PAIRABLE.items():
            svc = conf.get_service(proto)
            services[key] = {
                "available": svc is not None,
                "paired": bool(svc and svc.credentials),
                "pairing": _enum(svc.pairing) if svc else None,
            }
        info = conf.device_info
        return {
            "id": conf.identifier,
            "ids": list(conf.all_identifiers),
            "name": conf.name,
            "address": str(conf.address),
            "model": str(info),
            "tvos": info.operating_system == OperatingSystem.TvOS,
            "services": services,
            "selected": any(_matches(conf, i) for i in [self.target] if i),
            "connected": bool(self.conf and self.status == "connected" and _matches(conf, self.conf.identifier)),
        }

    async def scan(self, host=None):
        await self._reload_storage()
        kwargs = {"storage": self.storage, "timeout": 5}
        if host:
            kwargs["hosts"] = [host]
        confs = await pyatv.scan(asyncio.get_running_loop(), **kwargs)
        # Only devices that can be remote-controlled (Companion protocol).
        confs = [c for c in confs if c.get_service(Protocol.Companion)]
        self.scanned = {c.identifier: c for c in confs}
        devices = [self._describe(c) for c in confs]
        devices.sort(key=lambda d: (not d["tvos"], d["name"].casefold()))
        return {"devices": devices, "locked": bool(ENV_TV_ID)}

    async def _conf_for(self, identifier, host=None):
        conf = self.scanned.get(identifier)
        if conf:
            return conf
        kwargs = {"storage": self.storage, "timeout": 5, "identifier": identifier}
        if host:
            kwargs["hosts"] = [host]
        confs = await pyatv.scan(asyncio.get_running_loop(), **kwargs)
        if not confs:
            raise RuntimeError("Device not found; scan again")
        self.scanned[confs[0].identifier] = confs[0]
        return confs[0]

    def _expire_pairings(self):
        now = time.monotonic()
        for sid, p in list(self.pairings.items()):
            if now - p["started"] > PAIRING_TTL:
                self._spawn(self.cancel_pairing(sid))

    async def begin_pairing(self, identifier, protocol_key, host=None):
        protocol = PAIRABLE.get(protocol_key)
        if not protocol:
            raise ValueError("protocol must be 'companion' or 'airplay'")
        self._expire_pairings()
        for sid, p in list(self.pairings.items()):  # one pairing at a time
            await self.cancel_pairing(sid)

        await self._reload_storage()
        conf = await self._conf_for(identifier, host)
        svc = conf.get_service(protocol)
        if not svc:
            raise RuntimeError(f"{conf.name} does not offer {protocol.name}")
        if svc.pairing == PairingRequirement.Disabled:
            raise RuntimeError(
                f"Pairing is disabled on {conf.name}. On the Apple TV, set Settings > AirPlay and "
                "HomeKit > Allow Access to 'Anyone on the Same Network' and try again."
            )
        if svc.pairing == PairingRequirement.NotNeeded:
            return {"session": None, "mode": "not_needed"}

        sid = secrets.token_urlsafe(12)
        handler = await pyatv.pair(conf, protocol, asyncio.get_running_loop(),
                                   storage=self.storage, name="Couchwand")
        # Register before begin() so a storage reload cannot happen mid-pairing.
        self.pairings[sid] = {"handler": handler, "started": time.monotonic(),
                              "conf": conf, "protocol": protocol_key,
                              "host": host}  # typed under "Not listed?": mDNS may never find this TV
        try:
            await handler.begin()
        except Exception:
            await self.cancel_pairing(sid)
            raise

        if handler.device_provides_pin:
            return {"session": sid, "mode": "enter_pin"}
        # Device wants us to choose a PIN and the user types it on the device.
        pin = f"{secrets.randbelow(10000):04d}"
        handler.pin(pin)
        self.pairings[sid]["pin"] = pin
        return {"session": sid, "mode": "show_pin", "pin": pin}

    async def finish_pairing(self, sid, pin=None):
        p = self.pairings.get(sid)
        if not p:
            raise RuntimeError("Pairing session expired; start again")
        handler = p["handler"]
        try:
            if pin is not None and "pin" not in p:
                pin = "".join(ch for ch in str(pin) if ch.isdigit())
                if not pin:
                    raise ValueError("Enter the PIN shown on the TV")
                handler.pin(pin)
            await handler.finish()
            if not handler.has_paired:
                raise RuntimeError("Pairing did not complete; check the PIN and try again")
            await self._save_storage()
        finally:
            self.pairings.pop(sid, None)
            try:
                await handler.close()
            except Exception:  # noqa: BLE001
                pass

        conf = p["conf"]
        log.info("Paired %s with %s", p["protocol"], conf.name)
        self.scanned.pop(conf.identifier, None)  # stale: has no credentials
        if p["protocol"] == "companion" and not ENV_TV_ID:
            self.app_conf["device"] = conf.identifier
            self.app_conf["name"] = conf.name
            if p["host"]:
                self.app_conf["host"] = p["host"]
            else:
                self.app_conf.pop("host", None)
            _save_app_conf(self.app_conf)
        self.reconnect()
        return {"paired": True}

    async def cancel_pairing(self, sid):
        p = self.pairings.pop(sid, None)
        if p:
            try:
                await p["handler"].close()
            except Exception:  # noqa: BLE001
                pass
        return None

    async def select(self, identifier, host=None):
        if ENV_TV_ID:
            raise RuntimeError("TV_ID is set in the environment; change it there")
        conf = await self._conf_for(identifier, host)
        if not _has_creds(conf, Protocol.Companion):
            raise RuntimeError("Pair the remote (Companion) first")
        self.app_conf.update(device=conf.identifier, name=conf.name)
        if host:
            self.app_conf["host"] = host
        else:
            self.app_conf.pop("host", None)
        _save_app_conf(self.app_conf)
        self.reconnect()
        return None

    async def forget(self, identifier):
        await self._reload_storage()
        conf = self.scanned.get(identifier)
        if not conf:
            raise RuntimeError("Scan again before forgetting a device")
        settings = await self.storage.get_settings(conf)
        await self.storage.remove_settings(settings)
        await self._save_storage()
        self.scanned.pop(identifier, None)
        if self.app_conf.get("device") and _matches(conf, self.app_conf["device"]):
            self.app_conf = {}
            _save_app_conf(self.app_conf)
        log.info("Forgot credentials for %s", conf.name)
        self.reconnect()
        return None


remote = Remote()


class Icons:
    """Fetch app icons from the iTunes Lookup API and cache them in DATA/icons."""

    def __init__(self):
        self._locks = {}
        self._sem = asyncio.Semaphore(4)
        self._http = None

    async def close(self):
        if self._http:
            await self._http.close()

    def _paths(self, bundle):
        return ICON_DIR / f"{bundle}.img", ICON_DIR / f"{bundle}.none"

    async def get(self, bundle):
        """Return (bytes, mimetype) or None if the App Store has no icon."""
        img, none = self._paths(bundle)
        if img.exists():
            return img.read_bytes(), _sniff(img.read_bytes()[:12])
        if none.exists() and time.time() - none.stat().st_mtime < ICON_MISS_TTL:
            return None
        lock = self._locks.setdefault(bundle, asyncio.Lock())
        async with lock, self._sem:
            if img.exists():
                return img.read_bytes(), _sniff(img.read_bytes()[:12])
            data = await self._fetch(bundle)
            if data is None:  # network trouble: try again next time
                return None
            ICON_DIR.mkdir(parents=True, exist_ok=True)
            if data:
                tmp = img.with_suffix(".tmp")
                tmp.write_bytes(data)
                tmp.replace(img)
                none.unlink(missing_ok=True)
                return data, _sniff(data[:12])
            none.touch()
            return None

    async def _fetch(self, bundle):
        if self._http is None:
            self._http = aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=10),
                headers={"User-Agent": "couchwand"},
            )
        for country in ICON_COUNTRIES:
            try:
                async with self._http.get(
                    "https://itunes.apple.com/lookup",
                    params={"bundleId": bundle, "country": country},
                ) as resp:
                    if resp.status != 200:
                        continue
                    found = (await resp.json(content_type=None)).get("results") or []
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as exc:
                log.debug("Icon lookup for %s failed: %s", bundle, exc)
                return None  # network trouble: don't cache a miss
            url = next((r.get("artworkUrl512") or r.get("artworkUrl100")
                        for r in found if r.get("artworkUrl512") or r.get("artworkUrl100")), None)
            if not url:
                continue
            url = url.replace("/512x512bb.", "/256x256bb.")
            try:
                async with self._http.get(url) as resp:
                    if resp.status == 200 and resp.content_type.startswith("image/"):
                        return await resp.read()
            except (aiohttp.ClientError, asyncio.TimeoutError):
                return None
        return b""  # looked everywhere: no icon (cached as a miss)


def _sniff(head):
    if head.startswith(b"\x89PNG"):
        return "image/png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


icons = Icons()


# ---- auth ----------------------------------------------------------------

def _authed(request):
    if not TOKEN:
        return True
    cookie = request.cookies.get(COOKIE, "")
    bearer = request.headers.get("Authorization", "").removeprefix("Bearer ").strip()
    return bool((cookie and hmac.compare_digest(cookie, SESSION)) or (
        bearer and hmac.compare_digest(bearer.encode(), TOKEN.encode())
    ))


def _same_origin(request):
    origin = request.headers.get("Origin")
    return not origin or origin.split("://", 1)[-1] == request.host


@web.middleware
async def auth_middleware(request, handler):
    # Refuse cross-site writes and WebSockets even without a token.
    if (request.method != "GET" or request.path == "/ws") and not _same_origin(request):
        return web.json_response({"error": "cross-origin request refused"}, status=403)

    if not TOKEN or request.path in PUBLIC_PATHS:
        return await handler(request)

    given = request.query.get("token")
    if given is not None:
        if hmac.compare_digest(given.encode(), TOKEN.encode()):
            resp = web.Response(status=302, headers={"Location": "/"})
            resp.set_cookie(COOKIE, SESSION, max_age=400 * 86400, httponly=True, samesite="Strict")
            return resp
        return _login(bad=True)

    if _authed(request):
        return await handler(request)
    if request.path.startswith(("/api/", "/ws")):
        return web.json_response({"error": "unauthorized"}, status=401)
    return _login()


def _login(bad=False):
    note = '<p class="bad">That token did not match.</p>' if bad else ""
    html = (STATIC / "login.html").read_text().replace("<!--NOTE-->", note)
    return web.Response(text=html, content_type="text/html", status=401)


# ---- handlers ------------------------------------------------------------

async def index(request):
    return web.FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})


async def manifest(request):
    return web.FileResponse(STATIC / "manifest.webmanifest",
                            headers={"Content-Type": "application/manifest+json"})


async def healthz(request):
    return web.json_response({"status": remote.status})


async def artwork(request):
    try:
        art = await asyncio.wait_for(remote.artwork_bytes(), 10)
    except Exception:  # noqa: BLE001
        art = None
    if not art:
        raise web.HTTPNotFound()
    data, mime = art
    return web.Response(body=data, content_type=mime, headers={"Cache-Control": "private, max-age=3600"})


async def app_icon(request):
    bundle = request.match_info["bundle"]
    if not APP_ICONS or not BUNDLE_RE.match(bundle) or ".." in bundle:
        raise web.HTTPNotFound()
    try:
        icon = await asyncio.wait_for(icons.get(bundle), 25)
    except asyncio.TimeoutError:
        icon = None
    if not icon:
        raise web.HTTPNotFound(headers={"Cache-Control": "private, max-age=3600"})
    data, mime = icon
    return web.Response(body=data, content_type=mime,
                        headers={"Cache-Control": "private, max-age=604800"})


def _setup_route(fn):
    async def handler(request):
        if request.content_type != "application/json":
            return web.json_response({"error": "expected application/json"}, status=415)
        try:
            body = await request.json()
        except ValueError:
            body = {}
        try:
            result = await asyncio.wait_for(fn(body if isinstance(body, dict) else {}), 60)
            return web.json_response(result or {"ok": True})
        except asyncio.TimeoutError:
            return web.json_response({"error": "Timed out talking to the Apple TV"}, status=504)
        except Exception as exc:  # noqa: BLE001
            log.info("Setup %s failed: %s", request.path, exc)
            return web.json_response({"error": str(exc) or exc.__class__.__name__}, status=400)
    return handler


def _host(body):
    host = str(body.get("host") or "").strip()
    return host or None


setup_routes = {
    "scan": lambda b: remote.scan(_host(b)),
    "pair": lambda b: remote.begin_pairing(str(b.get("id", "")), str(b.get("protocol", "")), _host(b)),
    "pin": lambda b: remote.finish_pairing(str(b.get("session", "")), b.get("pin")),
    "cancel": lambda b: remote.cancel_pairing(str(b.get("session", ""))),
    "select": lambda b: remote.select(str(b.get("id", "")), _host(b)),
    "forget": lambda b: remote.forget(str(b.get("id", ""))),
}


async def websocket(request):
    ws = web.WebSocketResponse(heartbeat=25)
    await ws.prepare(request)
    remote.clients.add(ws)
    await ws.send_json(remote.snapshot())
    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue
            try:
                data = json.loads(msg.data)
            except ValueError:
                continue
            reply = {"type": "result", "id": data.get("id"), "ok": True}
            try:
                reply["result"] = await asyncio.wait_for(remote.command(data), 15)
            except Exception as exc:  # noqa: BLE001
                reply.update(ok=False, error=str(exc) or exc.__class__.__name__)
                log.info("Command %s failed: %s", data.get("cmd"), reply["error"])
            await ws.send_json(reply)
    finally:
        remote.clients.discard(ws)
    return ws


async def on_startup(app):
    await remote.start()


async def on_cleanup(app):
    await remote.stop()
    await icons.close()


def main():
    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    app = web.Application(middlewares=[auth_middleware])
    app.router.add_get("/", index)
    app.router.add_get("/ws", websocket)
    app.router.add_get("/api/artwork", artwork)
    app.router.add_get("/api/icon/{bundle}", app_icon)
    for name, fn in setup_routes.items():
        app.router.add_post(f"/api/setup/{name}", _setup_route(fn))
    app.router.add_get("/healthz", healthz)
    app.router.add_get("/manifest.webmanifest", manifest)
    app.router.add_static("/static/", STATIC)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    log.info("Data in %s; listening on %s:%s (token %s, app icons %s)", DATA, BIND, PORT,
             "required" if TOKEN else "off",
             f"on, store {'/'.join(ICON_COUNTRIES)}" if APP_ICONS else "off")
    web.run_app(app, host=BIND, port=PORT, print=None)


if __name__ == "__main__":
    main()
