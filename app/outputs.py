"""Audio outputs: the TV's current outputs and other AirPlay receivers it could send sound to."""

from pyatv.const import Protocol


async def list_outputs(remote):
    tv = remote.require()
    current = [{"id": d.identifier, "name": d.name} for d in tv.audio.output_devices]
    current_ids = {d["id"] for d in current}
    own = set(remote.conf.all_identifiers) if remote.conf else set()
    candidates = []
    # Other AirPlay receivers on the network (HomePods, AirPlay speakers, other TVs).
    for conf in await remote.scan(timeout=4, protocol=Protocol.AirPlay):
        ids = set(conf.all_identifiers)
        if own & ids:
            continue
        svc = conf.get_service(Protocol.AirPlay)
        device_id = (svc.properties.get("deviceid") if svc else None) or conf.identifier
        if ids & current_ids or device_id in current_ids:
            continue
        candidates.append({"id": device_id, "name": conf.name, "model": str(conf.device_info)})
    own_id = next((d["id"] for d in current if d["name"] == remote.name), current[0]["id"] if current else None)
    return {"current": current, "candidates": candidates, "own": own_id}
