"""HTTP side: access token check, pages, setup API, artwork and icons, the WebSocket."""

import asyncio
import hmac
import ipaddress
import json
import logging
import re
from urllib.parse import quote

from aiohttp import WSMsgType, web

from commands import dispatch
from config import (
    APP_ICONS,
    BUNDLE_RE,
    COMMAND_TIMEOUT,
    COOKIE,
    PUBLIC_PATHS,
    SESSION,
    SETUP_TIMEOUT,
    STATIC,
    TOKEN,
    VERSION,
)

log = logging.getLogger("couchwand")

REMOTE = web.AppKey("remote", object)
ICONS = web.AppKey("icons", object)
COOKIE_MAX_AGE = 400 * 86400
LAN_SUFFIXES = (".local", ".lan", ".home.arpa", ".internal")  # nobody can register these publicly


def _error(exc):
    return str(exc) or exc.__class__.__name__


# ---- auth ----------------------------------------------------------------


def _authed(request):
    cookie = request.cookies.get(COOKIE, "")
    bearer = request.headers.get("Authorization", "").removeprefix("Bearer ").strip()
    return bool(
        (cookie and hmac.compare_digest(cookie, SESSION))
        or (bearer and hmac.compare_digest(bearer.encode(), TOKEN.encode()))
    )


def _same_origin(request):
    origin = request.headers.get("Origin")
    return not origin or origin.split("://", 1)[-1] == request.host


def _local_host(request):
    """Host is an IP, localhost, a single-label name or one under a LAN-only suffix.

    Without a token this stops DNS rebinding: a site whose domain is pointed at this
    server sends Origin and Host with its own name, so the Origin check alone passes.
    """
    host = request.url.host or ""
    try:
        ipaddress.ip_address(host.strip("[]"))
        return True
    except ValueError:
        return "." not in host or host.endswith(LAN_SUFFIXES)


def _login(bad=False):
    note = '<p class="bad">That token did not match.</p>' if bad else ""
    html = (STATIC / "login.html").read_text().replace("<!--NOTE-->", note)
    return web.Response(text=html, content_type="text/html", status=401)


@web.middleware
async def auth_middleware(request, handler):
    # Refuse cross-site writes and WebSockets even without a token.
    if (request.method != "GET" or request.path == "/ws") and not _same_origin(request):
        return web.json_response({"error": "cross-origin request refused"}, status=403)

    if not TOKEN and not _local_host(request):
        return web.json_response(
            {"error": "Open the remote by IP address or a local name, or set REMOTE_TOKEN to use a domain name"},
            status=403,
        )

    if not TOKEN or request.path in PUBLIC_PATHS:
        return await handler(request)

    given = request.query.get("token")
    if given is not None:  # sign-in link: /?token=...
        if not hmac.compare_digest(given.encode(), TOKEN.encode()):
            return _login(bad=True)
        resp = web.Response(status=302, headers={"Location": "/"})
        resp.set_cookie(COOKIE, SESSION, max_age=COOKIE_MAX_AGE, httponly=True, samesite="Strict")
        return resp

    if _authed(request):
        return await handler(request)
    if request.path.startswith(("/api/", "/ws")):
        return web.json_response({"error": "unauthorized"}, status=401)
    return _login()


async def revalidate_static(request, response):
    """Browsers check static files on each load (cheap 304s), so updates show up at once."""
    if request.path.startswith("/static/"):
        response.headers.setdefault("Cache-Control", "no-cache")


# ---- pages ---------------------------------------------------------------


def _file(name, **headers):
    async def handler(request):
        return web.FileResponse(STATIC / name, headers=headers)

    return handler


async def share(request):
    """Web Share Target: shared links open the Cast sheet."""
    shared = request.query.get("url") or request.query.get("text") or ""
    found = re.search(r"https?://\S+", shared)
    raise web.HTTPFound("/?cast=" + quote(found.group(0), safe="") if found else "/")


async def healthz(request):
    return web.json_response({"status": request.app[REMOTE].status, "version": VERSION})


async def artwork(request):
    try:
        art = await asyncio.wait_for(request.app[REMOTE].artwork_bytes(request.query.get("id")), 10)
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
        icon = await asyncio.wait_for(request.app[ICONS].get(bundle), 25)
    except asyncio.TimeoutError:
        icon = None
    if not icon:
        raise web.HTTPNotFound(headers={"Cache-Control": "private, max-age=3600"})
    data, mime = icon
    return web.Response(body=data, content_type=mime, headers={"Cache-Control": "private, max-age=604800"})


# ---- setup API: POST /api/setup/<name> with a JSON body ---------------------


def _host(body):
    return str(body.get("host") or "").strip() or None


SETUP_ACTIONS = {
    "scan": lambda p, b: p.scan(_host(b)),
    "pair": lambda p, b: p.begin(str(b.get("id", "")), str(b.get("protocol", "")), _host(b)),
    "pin": lambda p, b: p.finish(str(b.get("session", "")), b.get("pin")),
    "cancel": lambda p, b: p.cancel(str(b.get("session", ""))),
    "select": lambda p, b: p.select(str(b.get("id", "")), _host(b)),
    "forget": lambda p, b: p.forget(str(b.get("id", ""))),
}


async def setup_api(request):
    action = SETUP_ACTIONS.get(request.match_info["action"])
    if not action:
        raise web.HTTPNotFound()
    if request.content_type != "application/json":
        return web.json_response({"error": "expected application/json"}, status=415)
    try:
        body = await request.json()
    except ValueError:
        body = {}
    try:
        pairing = request.app[REMOTE].pairing
        result = await asyncio.wait_for(action(pairing, body if isinstance(body, dict) else {}), SETUP_TIMEOUT)
        return web.json_response(result or {"ok": True})
    except asyncio.TimeoutError:
        return web.json_response({"error": "Timed out talking to the Apple TV"}, status=504)
    except Exception as exc:  # noqa: BLE001
        log.info("Setup %s failed: %s", request.path, exc)
        return web.json_response({"error": _error(exc)}, status=400)


# ---- WebSocket: commands in, state and toasts out ---------------------------


async def websocket(request):
    remote = request.app[REMOTE]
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
            # "rid" pairs a reply with its request; commands use "id" for apps and profiles.
            reply = {"type": "result", "rid": data.get("rid"), "ok": True}
            try:
                reply["result"] = await asyncio.wait_for(dispatch(remote, data), COMMAND_TIMEOUT)
            except Exception as exc:  # noqa: BLE001
                reply.update(ok=False, error=_error(exc))
                log.info("Command %s failed: %s", data.get("cmd"), reply["error"])
            await ws.send_json(reply)
    finally:
        remote.clients.discard(ws)
    return ws


def add_routes(app):
    app.router.add_get("/", _file("index.html", **{"Cache-Control": "no-cache"}))
    app.router.add_get("/ws", websocket)
    app.router.add_get("/api/artwork", artwork)
    app.router.add_get("/api/icon/{bundle}", app_icon)
    app.router.add_post("/api/setup/{action}", setup_api)
    app.router.add_get("/healthz", healthz)
    app.router.add_get("/share", share)
    app.router.add_get(
        "/sw.js",
        _file(
            "sw.js", **{"Content-Type": "text/javascript", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/"}
        ),
    )
    app.router.add_get(
        "/manifest.webmanifest", _file("manifest.webmanifest", **{"Content-Type": "application/manifest+json"})
    )
    app.router.add_static("/static/", STATIC)
    app.on_response_prepare.append(revalidate_static)
