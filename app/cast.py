"""Cast a link: play a media URL on the TV with AirPlay (pyatv play_url)."""

import asyncio
import logging
import time
from urllib.parse import urlparse

from pyatv import exceptions

log = logging.getLogger("couchwand")

CAST_START_TIMEOUT = 20            # seconds for playback to show up before giving up
ACTIVE_STATES = ("Playing", "Paused", "Loading", "Seeking")


class Caster:
    def __init__(self, remote):
        self.remote = remote
        self.current = None        # {"url": ...} while a cast is playing
        self._task = None

    def cancel(self):
        if self._task and not self._task.done():
            self._task.cancel()

    def start(self, url):
        url = url.strip()
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError("Enter an http(s) link to a video or audio file or stream")
        tv = self.remote.require()
        self.cancel()
        self.current = {"url": url}
        self._task = asyncio.create_task(self._play(tv, url))
        self.remote.spawn(self.remote.broadcast())
        return {"casting": True}

    async def _play(self, tv, url):
        try:
            await tv.stream.play_url(url)  # returns when playback stops
            log.info("Cast ended")
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.info("Cast failed: %s", exc)
            await self.remote.notify(f"Cast failed: {exc}")
        finally:
            # A cancelled cast finishes after start() set up the next one: leave that one alone.
            if self._task is asyncio.current_task():
                self.current = None
                self._task = None
                self.remote.spawn(self.remote.broadcast())

    async def stop(self):
        self.cancel()
        try:
            await self.remote.require().remote_control.stop()
        except Exception:  # noqa: BLE001
            pass
        self.current = None
        await self.remote.broadcast()

    async def wait_end(self):
        """Follow a cast through now-playing when the TV refuses /playback-info.

        tvOS reports the AirPlay player (com.apple.TVAirPlay) as the active app while a
        cast plays. The cast has ended when that player stops or another app takes over.
        Returns False if playback never started.
        """
        started = False
        deadline = time.monotonic() + CAST_START_TIMEOUT
        while self.remote.tv:
            await asyncio.sleep(1)
            p = self.remote.playing or {}
            airplay = "airplay" in (p.get("app_id") or "").lower()
            if airplay and p.get("state") in ACTIVE_STATES:
                started = True
            elif started:
                return True
            elif time.monotonic() > deadline:
                return False
        return started


def patch_airplay_player(wait_cast_end):
    """Work around tvOS refusing GET /playback-info (HTTP 403) during play_url.

    pyatv polls /playback-info to learn when a cast ends and treats the 403 newer
    tvOS returns as fatal, closing the connection, which stops playback at once
    (POST /play itself succeeds). On that error, keep the connection open and
    follow the cast through now-playing with wait_cast_end instead. Other errors
    behave as before.
    """
    try:
        from pyatv.protocols.airplay.player import AirPlayPlayer
    except ImportError:
        return
    original = getattr(AirPlayPlayer, "_wait_for_media_to_end", None)
    if original is None or getattr(original, "_couchwand_patched", False):
        return

    async def wait_for_media_to_end(self):
        try:
            return await original(self)
        except exceptions.AuthenticationError:
            log.info("Apple TV refused /playback-info; following the cast via now playing")
        if not await wait_cast_end():
            raise exceptions.PlaybackError(
                "the Apple TV accepted the link but did not play it. Recent tvOS versions "
                "can refuse AirPlay video from pyatv; use Screen Mirroring from an iPhone instead")

    wait_for_media_to_end._couchwand_patched = True
    AirPlayPlayer._wait_for_media_to_end = wait_for_media_to_end
