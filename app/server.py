"""Couchwand: a web remote for Apple TV, built on pyatv + aiohttp.

One long-lived pyatv connection (remote.py) is shared by every browser. Browsers talk to
the server over a WebSocket: they send commands (commands.py) and receive state pushes
(connection status, power, keyboard focus, now playing). Setup (scan, pair, choose device,
forget; pairing.py) is plain JSON over HTTP under /api/setup/ (routes.py).

Credentials live in pyatv's FileStorage ($HOME/.pyatv.conf).
"""

import logging

from aiohttp import web

from announce import HOSTNAME, announce, in_docker_desktop, lan_ip
from cast import patch_airplay_player
from config import APP_ICONS, BIND, DATA, ICON_COUNTRIES, LOG_LEVEL, PORT, TOKEN
from icons import Icons
from remote import Remote
from routes import ICONS, REMOTE, add_routes, auth_middleware

log = logging.getLogger("couchwand")


def build_app():
    app = web.Application(middlewares=[auth_middleware])
    app[REMOTE] = remote = Remote()
    app[ICONS] = icons = Icons()
    patch_airplay_player(remote.caster.wait_end)
    add_routes(app)

    async def on_startup(app):
        await remote.start()

    async def on_cleanup(app):
        await remote.stop()
        await icons.close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def main():
    logging.basicConfig(level=LOG_LEVEL, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    app = build_app()
    log.info(
        "Data in %s; listening on %s:%s (token %s, app icons %s)",
        DATA,
        BIND,
        PORT,
        "required" if TOKEN else "off",
        f"on, store {'/'.join(ICON_COUNTRIES)}" if APP_ICONS else "off",
    )
    ip = lan_ip(BIND)

    async def start_announce(app):
        if in_docker_desktop():
            # Its VM address (192.168.65.x) is not one phones can open, and mDNS stays in the VM.
            log.warning(
                "Docker Desktop: couchwand.local and finding the Apple TV need Docker on Linux. On this "
                "computer, turn on Settings > Resources > Network > Enable host networking, set TV_HOST, "
                "and open http://localhost:%s",
                PORT,
            )
            return
        if not ip:
            return
        zc = await announce(ip, PORT)
        if zc:
            log.info("Open http://%s:%s or http://%s:%s", HOSTNAME, PORT, ip, PORT)
            app.on_cleanup.append(lambda app: zc.async_close())
        else:
            log.info("Open http://%s:%s", ip, PORT)

    app.on_startup.append(start_announce)
    web.run_app(app, host=BIND, port=PORT, print=None)


if __name__ == "__main__":
    main()
