"""Sleep timer: turn the TV off after some minutes, or when the current show ends."""

import asyncio
import logging
import time

from pyatv.const import DeviceState

log = logging.getLogger("couchwand")

END_OF_SHOW_LIMIT = 6 * 3600  # give up waiting for the show to end after 6 hours
WAS_PLAYING = (DeviceState.Playing, DeviceState.Paused, DeviceState.Seeking)
STOPPED = (DeviceState.Idle, DeviceState.Stopped)


class SleepTimer:
    def __init__(self, remote):
        self.remote = remote
        self.state = None  # {"mode": "timer"|"end", "at": epoch|None}
        self._task = None
        self._last_state = None

    def cancel(self):
        if self._task:
            self._task.cancel()
            self._task = None

    async def set(self, mode=None, minutes=30):
        if mode not in ("cancel", "end"):
            minutes = min(600, max(1, int(float(minutes))))  # bad input raises before the old timer is touched
        self.cancel()
        if mode == "cancel":
            self.state = None
        elif mode == "end":
            self.state = {"mode": "end", "at": None}
            self._task = asyncio.create_task(self._expire(END_OF_SHOW_LIMIT))
        else:
            self.state = {"mode": "timer", "at": time.time() + minutes * 60}
            self._task = asyncio.create_task(self._turn_off_after(minutes * 60))
        await self.remote.broadcast()
        return {"sleep": self.state}

    async def _expire(self, seconds):
        await asyncio.sleep(seconds)
        self.state = None
        await self.remote.broadcast()

    async def _turn_off_after(self, seconds):
        await asyncio.sleep(seconds)
        await self._turn_off()

    async def _turn_off(self):
        self.state = None
        self._task = None
        try:
            await self.remote.require().power.turn_off()
            log.info("Sleep timer: turned the Apple TV off")
        except Exception as exc:  # noqa: BLE001
            log.info("Sleep timer could not turn off: %s", exc)
        await self.remote.broadcast()

    def on_playstatus(self, playstatus):
        """In end-of-show mode, turn off when playback stops or reaches its last two seconds."""
        state, was = playstatus.device_state, self._last_state
        self._last_state = state
        if not self.state or self.state["mode"] != "end":
            return
        ended = was in WAS_PLAYING and state in STOPPED
        total, position = playstatus.total_time, playstatus.position
        near_end = state == DeviceState.Playing and total and position and total - position <= 2
        if ended or near_end:
            self.cancel()
            self.remote.spawn(self._turn_off())
