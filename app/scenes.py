"""Scenes: named lists of steps (power on, open an app, wait, set the volume...) run in order."""

import asyncio
import logging

from config import BUNDLE_RE
from commands import NAV, SIMPLE, dispatch

log = logging.getLogger("couchwand")

SCENE_KEYS = NAV | SIMPLE | {"volume_up", "volume_down"}
MAX_SCENES, MAX_STEPS = 24, 20


def _clamp(value, low, high):
    return min(high, max(low, value))


# Each step type: how to clean what the browser sent (fields besides "type").
def _clean_launch(st):
    step = {"id": str(st.get("id", "")), "name": str(st.get("name", ""))[:60]}
    if not BUNDLE_RE.match(step["id"]):
        raise ValueError("Pick an app for the launch step")
    return step


def _clean_key(st):
    key = str(st.get("key", ""))
    if key not in SCENE_KEYS:
        raise ValueError(f"Unknown button: {key}")
    return {"key": key}


STEP_CLEANERS = {
    "power_on": lambda st: {},
    "power_off": lambda st: {},
    "launch": _clean_launch,
    "key": _clean_key,
    "wait": lambda st: {"seconds": _clamp(float(st.get("seconds", 1)), 0.0, 60.0)},
    "volume": lambda st: {"level": _clamp(int(float(st.get("level", 30))), 0, 100)},
    "text": lambda st: {"text": str(st.get("text", ""))[:200]},
}


def clean_scenes(scenes):
    """Validate scenes from the browser; drop ones without a name or steps."""
    if not isinstance(scenes, list) or len(scenes) > MAX_SCENES:
        raise ValueError("Bad scenes")
    clean = []
    for sc in scenes:
        name = str(sc.get("name", "")).strip()[:40]
        steps = []
        for st in (sc.get("steps") or [])[:MAX_STEPS]:
            kind = st.get("type")
            if kind not in STEP_CLEANERS:
                raise ValueError(f"Unknown step: {kind}")
            steps.append({"type": kind, **STEP_CLEANERS[kind](st)})
        if name and steps:
            clean.append({"name": name, "steps": steps})
    return clean


class Scenes:
    def __init__(self, remote):
        self.remote = remote
        self._task = None

    def cancel(self):
        if self._task and not self._task.done():
            self._task.cancel()

    def save(self, scenes):
        self.remote.settings.update(scenes=clean_scenes(scenes))
        self.remote.spawn(self.remote.broadcast())

    def run(self, index):
        try:
            scene = self.remote.settings.get("scenes", [])[int(index)]
        except (TypeError, ValueError, IndexError):
            raise ValueError("Unknown scene") from None
        self.cancel()
        self._task = asyncio.create_task(self._run(scene))
        return {"started": scene["name"]}

    async def _run(self, scene):
        name = scene["name"]
        try:
            for step in scene["steps"]:
                await self._step(step)
            await self.remote.notify(f"Scene “{name}” done")
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.info("Scene %s failed: %s", name, exc)
            await self.remote.notify(f"Scene “{name}”: {exc}")

    async def _step(self, step):
        remote, kind = self.remote, step["type"]
        if kind == "wait":
            await asyncio.sleep(step["seconds"])
            return
        if kind == "power_on":
            if not remote.tv:
                await remote.wake()
            tv = await remote.wait_connected(30)
            await tv.power.turn_on()
            await asyncio.sleep(2)
            return
        tv = await remote.wait_connected(10)
        if kind == "power_off":
            await tv.power.turn_off()
        elif kind == "launch":
            await dispatch(remote, {"cmd": "launch", "id": step["id"]})
        elif kind == "key":
            await dispatch(remote, {"cmd": step["key"]})
        elif kind == "volume":
            if not remote.features.get("volume"):
                raise RuntimeError("This TV does not report volume, so 'Set volume' is skipped")
            await tv.audio.set_volume(float(step["level"]))
        elif kind == "text":
            await tv.keyboard.text_set(step["text"])
        await asyncio.sleep(0.4)
