"""App icons from Apple's iTunes Lookup API, cached in DATA/icons.

<bundle>.img is a cached icon; <bundle>.none marks an app with no App Store icon,
retried after ICON_MISS_TTL.
"""

import asyncio
import logging
import time

import aiohttp

from config import ICON_COUNTRIES, ICON_DIR, ICON_MISS_TTL

log = logging.getLogger("couchwand")
LOOKUP_URL = "https://itunes.apple.com/lookup"


def sniff_image_type(head):
    if head.startswith(b"\x89PNG"):
        return "image/png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def _icon(data):
    return data, sniff_image_type(data[:12])


class Icons:
    def __init__(self):
        self._locks = {}
        self._sem = asyncio.Semaphore(4)
        self._http = None

    async def close(self):
        if self._http:
            await self._http.close()

    async def get(self, bundle):
        """Return (bytes, mimetype) or None if the App Store has no icon."""
        img, none = ICON_DIR / f"{bundle}.img", ICON_DIR / f"{bundle}.none"
        if img.exists():
            return _icon(img.read_bytes())
        if none.exists() and time.time() - none.stat().st_mtime < ICON_MISS_TTL:
            return None
        async with self._locks.setdefault(bundle, asyncio.Lock()), self._sem:
            if img.exists():
                return _icon(img.read_bytes())
            data = await self._fetch(bundle)
            if data is None:  # network trouble: try again next time
                return None
            ICON_DIR.mkdir(parents=True, exist_ok=True)
            if not data:
                none.touch()
                return None
            tmp = img.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(img)
            none.unlink(missing_ok=True)
            return _icon(data)

    async def _fetch(self, bundle):
        """Icon bytes, b"" when no store has one, None on network trouble (don't cache)."""
        if self._http is None:
            self._http = aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=10), headers={"User-Agent": "couchwand"}
            )
        for country in ICON_COUNTRIES:
            try:
                async with self._http.get(LOOKUP_URL, params={"bundleId": bundle, "country": country}) as resp:
                    if resp.status != 200:
                        continue
                    found = (await resp.json(content_type=None)).get("results") or []
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as exc:
                log.debug("Icon lookup for %s failed: %s", bundle, exc)
                return None
            url = next(
                (
                    r.get("artworkUrl512") or r.get("artworkUrl100")
                    for r in found
                    if r.get("artworkUrl512") or r.get("artworkUrl100")
                ),
                None,
            )
            if not url:
                continue
            try:
                async with self._http.get(url.replace("/512x512bb.", "/256x256bb.")) as resp:
                    if resp.status != 200:  # CDN trouble: try again next time, don't cache a miss
                        return None
                    if resp.content_type.startswith("image/"):
                        return await resp.read()
            except (aiohttp.ClientError, asyncio.TimeoutError):
                return None
        return b""
