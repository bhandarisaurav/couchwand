"""Small helpers around pyatv device configs."""

import socket

from pyatv.const import OperatingSystem, Protocol

PAIRABLE = {"companion": Protocol.Companion, "airplay": Protocol.AirPlay}


def enum_name(value):
    return value.name if value is not None else None


def has_creds(conf, protocol):
    service = conf.get_service(protocol)
    return bool(service and service.credentials)


def matches(conf, identifier):
    return identifier in conf.all_identifiers


def is_tvos(conf):
    return conf.device_info.operating_system == OperatingSystem.TvOS


def describe(conf, selected_id=None, connected_id=None):
    """A device as the setup page shows it."""
    services = {}
    for key, proto in PAIRABLE.items():
        svc = conf.get_service(proto)
        services[key] = {
            "available": svc is not None,
            "paired": bool(svc and svc.credentials),
            "pairing": enum_name(svc.pairing) if svc else None,
        }
    return {
        "id": conf.identifier,
        "ids": list(conf.all_identifiers),
        "name": conf.name,
        "address": str(conf.address),
        "model": str(conf.device_info),
        "tvos": is_tvos(conf),
        "services": services,
        "selected": bool(selected_id and matches(conf, selected_id)),
        "connected": bool(connected_id and matches(conf, connected_id)),
    }


def send_wake_on_lan(mac):
    raw = bytes.fromhex(mac.replace(":", "").replace("-", ""))
    packet = b"\xff" * 6 + raw * 16
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for port in (9, 7):
            sock.sendto(packet, ("255.255.255.255", port))
