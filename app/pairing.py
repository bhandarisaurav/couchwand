"""Setup from the browser: scan, pair with a PIN, choose the TV to use, forget a TV."""

import asyncio
import logging
import secrets
import time

import pyatv
from pyatv.const import PairingRequirement, Protocol

from config import ENV_TV_ID, PAIRING_TTL
from devices import PAIRABLE, describe, has_creds, matches

log = logging.getLogger("couchwand")
PAIRING_NAME = "Couchwand"  # what tvOS lists under Remotes and Devices


class Pairing:
    def __init__(self, remote):
        self.remote = remote
        self.sessions = {}  # session id -> {"handler", "started", "conf", "protocol", "host", "pin"?}
        self.scanned = {}  # identifier -> config from the last scan

    @property
    def active(self):
        """A pairing is in flight (abandoned ones stop counting after PAIRING_TTL)."""
        now = time.monotonic()
        return any(now - p["started"] < PAIRING_TTL for p in self.sessions.values())

    async def scan(self, host=None):
        remote = self.remote
        await remote.reload_storage()
        # Only devices that can be remote-controlled (Companion protocol).
        confs = [c for c in await remote.scan(host) if c.get_service(Protocol.Companion)]
        self.scanned = {c.identifier: c for c in confs}
        connected_id = remote.conf.identifier if remote.conf and remote.connected else None
        devices = [describe(c, remote.target, connected_id) for c in confs]
        devices.sort(key=lambda d: (not d["tvos"], d["name"].casefold()))
        return {"devices": devices, "locked": bool(ENV_TV_ID)}

    async def _conf_for(self, identifier, host=None):
        conf = self.scanned.get(identifier)
        if conf:
            return conf
        confs = await self.remote.scan(host, identifier=identifier)
        if not confs:
            raise RuntimeError("Device not found; scan again")
        self.scanned[confs[0].identifier] = confs[0]
        return confs[0]

    async def begin(self, identifier, protocol_key, host=None):
        protocol = PAIRABLE.get(protocol_key)
        if not protocol:
            raise ValueError("protocol must be 'companion' or 'airplay'")
        await self.cancel_all()  # one pairing at a time

        await self.remote.reload_storage()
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
        handler = await pyatv.pair(
            conf, protocol, asyncio.get_running_loop(), storage=self.remote.storage, name=PAIRING_NAME
        )
        # Register before begin() so a storage reload cannot happen mid-pairing.
        self.sessions[sid] = {
            "handler": handler,
            "started": time.monotonic(),
            "conf": conf,
            "protocol": protocol_key,
            "host": host,  # typed under "Not listed?": mDNS may never find this TV
        }
        # Close an abandoned pairing; cancel() ignores a session that already finished.
        asyncio.get_running_loop().call_later(PAIRING_TTL, lambda: self.remote.spawn(self.cancel(sid)))
        try:
            await handler.begin()
        except Exception:
            await self.cancel(sid)
            raise

        if handler.device_provides_pin:
            return {"session": sid, "mode": "enter_pin"}
        # Device wants us to choose a PIN and the user types it on the device.
        pin = f"{secrets.randbelow(10000):04d}"
        handler.pin(pin)
        self.sessions[sid]["pin"] = pin
        return {"session": sid, "mode": "show_pin", "pin": pin}

    async def finish(self, sid, pin=None):
        p = self.sessions.get(sid)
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
            await self.remote.save_storage()
        finally:
            await self.cancel(sid)

        conf = p["conf"]
        log.info("Paired %s with %s", p["protocol"], conf.name)
        self.scanned.pop(conf.identifier, None)  # stale: has no credentials
        if p["protocol"] == "companion" and not ENV_TV_ID:
            self.remote.settings.update(device=conf.identifier, name=conf.name, host=p["host"])
        self.remote.reconnect()
        return {"paired": True}

    async def cancel(self, sid):
        p = self.sessions.pop(sid, None)
        if p:
            try:
                await p["handler"].close()
            except Exception:  # noqa: BLE001
                pass

    async def cancel_all(self):
        for sid in list(self.sessions):
            await self.cancel(sid)

    async def select(self, identifier, host=None):
        if ENV_TV_ID:
            raise RuntimeError("TV_ID is set in the environment; change it there")
        conf = await self._conf_for(identifier, host)
        if not has_creds(conf, Protocol.Companion):
            raise RuntimeError("Pair the remote (Companion) first")
        self.remote.settings.update(device=conf.identifier, name=conf.name, host=host)
        self.remote.reconnect()

    async def forget(self, identifier):
        remote = self.remote
        await remote.reload_storage()
        conf = self.scanned.get(identifier)
        if not conf:
            raise RuntimeError("Scan again before forgetting a device")
        await remote.storage.remove_settings(await remote.storage.get_settings(conf))
        await remote.save_storage()
        self.scanned.pop(identifier, None)
        device = remote.settings.get("device")
        if device and matches(conf, device):
            # Keep scenes, pinned and recent apps: they are not tied to one TV.
            remote.settings.update(device=None, name=None, host=None, mac=None)
        log.info("Forgot credentials for %s", conf.name)
        remote.reconnect()
