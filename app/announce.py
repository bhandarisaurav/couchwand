"""Announce the remote on the LAN as couchwand.local (mDNS), so phones can open it without an IP."""

import logging
import socket

from zeroconf import IPVersion
from zeroconf.asyncio import AsyncServiceInfo, AsyncZeroconf

log = logging.getLogger("couchwand")
HOSTNAME = "couchwand.local"


def in_docker_desktop():
    """Docker Desktop (macOS, Windows) runs containers in a VM: its addresses and mDNS stay inside it.

    Only Docker Desktop resolves host.docker.internal for containers on the host network.
    """
    try:
        socket.gethostbyname("host.docker.internal")
        return True
    except OSError:
        return False


def lan_ip(bind):
    """The address phones reach this server on: BIND if set, else the default-route interface."""
    if bind not in ("", "0.0.0.0", "::"):
        return bind
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect(("192.0.2.1", 9))  # TEST-NET address: picks the route, sends nothing
            return sock.getsockname()[0]
        except OSError:
            return None


async def announce(ip, port):
    """Register couchwand.local and an _http._tcp service; returns the handle to close, or None."""
    # shortcut: one fixed name, so a second Couchwand on the same LAN needs its IP; add a setting if that happens.
    try:
        zc = AsyncZeroconf(ip_version=IPVersion.V4Only)
        info = AsyncServiceInfo(
            "_http._tcp.local.",
            "Couchwand._http._tcp.local.",
            addresses=[socket.inet_aton(ip)],
            port=port,
            server=HOSTNAME + ".",
            properties={"path": "/"},
        )
        await zc.async_register_service(info, allow_name_change=True)
        return zc
    except Exception as exc:  # noqa: BLE001 - the remote works without it, by IP
        log.warning("Could not announce %s on the network: %s", HOSTNAME, exc)
        return None
