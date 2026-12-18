"""Run with: python -m unittest discover -s tests (needs requirements.txt installed)."""

import asyncio
import os
import re
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

HOME = tempfile.mkdtemp()
os.environ["HOME"] = HOME  # config.DATA is $HOME; keep tests out of the real one
os.environ["APP_ICONS"] = "off"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))

from aiohttp.test_utils import TestClient, TestServer  # noqa: E402
from yarl import URL  # noqa: E402

import commands  # noqa: E402
from scenes import clean_scenes  # noqa: E402
from settings import Settings  # noqa: E402


class SceneTests(unittest.TestCase):
    def test_cleans_and_clamps_steps(self):
        out = clean_scenes(
            [
                {
                    "name": " Movie ",
                    "steps": [
                        {"type": "power_on", "junk": 1},
                        {"type": "wait", "seconds": 999},
                        {"type": "volume", "level": "-5"},
                        {"type": "key", "key": "select"},
                        {"type": "launch", "id": "com.netflix.Netflix", "name": "Netflix"},
                    ],
                }
            ]
        )
        self.assertEqual(
            out,
            [
                {
                    "name": "Movie",
                    "steps": [
                        {"type": "power_on"},
                        {"type": "wait", "seconds": 60.0},
                        {"type": "volume", "level": 0},
                        {"type": "key", "key": "select"},
                        {"type": "launch", "id": "com.netflix.Netflix", "name": "Netflix"},
                    ],
                }
            ],
        )

    def test_drops_scenes_without_name_or_steps(self):
        self.assertEqual(clean_scenes([{"name": "", "steps": [{"type": "power_on"}]}, {"name": "x"}]), [])

    def test_rejects_bad_input(self):
        for bad in (
            "nope",
            [{"name": "a", "steps": [{"type": "rm -rf"}]}],
            [{"name": "a", "steps": [{"type": "key", "key": "power"}]}],
            [{"name": "a", "steps": [{"type": "launch", "id": "../etc"}]}],
        ):
            with self.assertRaises(ValueError):
                clean_scenes(bad)


class SettingsTests(unittest.TestCase):
    def test_tracks_apps(self):
        d = Path(tempfile.mkdtemp())
        (d / "new.json").write_text('{"device": "AA", "recents": ["a", "b"]}')
        s = Settings(d / "new.json")
        self.assertEqual(s.get("device"), "AA")
        s.add_recent("b")
        s.set_favorite("com.x.y", "Y", True)
        s.update(device=None)
        again = Settings(d / "new.json")
        self.assertEqual(again.get("recents"), ["b", "a"])
        self.assertEqual(again.get("favorites"), [{"id": "com.x.y", "name": "Y"}])
        self.assertIsNone(again.get("device"))
        with self.assertRaises(ValueError):
            s.set_favorite("../x", "bad", True)


class AnnounceTests(unittest.TestCase):
    def test_lan_ip(self):
        from announce import lan_ip

        self.assertEqual(lan_ip("10.1.2.3"), "10.1.2.3")  # BIND wins
        ip = lan_ip("0.0.0.0")
        self.assertTrue(ip is None or ip.count(".") == 3)


class PairingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        from pairing import Pairing

        async def noop():
            pass

        class Storage:
            removed = []

            async def get_settings(self, conf):
                return conf.name

            async def remove_settings(self, settings):
                self.removed.append(settings)

        self.settings = Settings(Path(tempfile.mkdtemp()) / "s.json")
        self.remote = SimpleNamespace(
            settings=self.settings,
            storage=Storage(),
            reload_storage=noop,
            save_storage=noop,
            reconnect=lambda: None,
            spawn=lambda coro: asyncio.ensure_future(coro),
        )
        self.pairing = Pairing(self.remote)
        self.conf = SimpleNamespace(identifier="AA", all_identifiers=["AA", "BB"], name="TV")

    async def test_forget_keeps_scenes_and_apps(self):
        scene = {"name": "Movie", "steps": [{"type": "power_on"}]}
        self.settings.update(
            device="BB", name="TV", mac="aa:bb", scenes=[scene], favorites=[{"id": "a.b", "name": "B"}]
        )
        self.pairing.scanned = {"AA": self.conf}
        await self.pairing.forget("AA")
        self.assertEqual(self.remote.storage.removed, ["TV"])
        self.assertIsNone(self.settings.get("device"))
        self.assertIsNone(self.settings.get("mac"))
        self.assertEqual(self.settings.get("scenes"), [scene])
        self.assertEqual(self.settings.get("favorites"), [{"id": "a.b", "name": "B"}])

    async def test_select_needs_companion_pairing(self):
        self.conf.get_service = lambda proto: None
        self.pairing.scanned = {"AA": self.conf}
        with self.assertRaises(RuntimeError):
            await self.pairing.select("AA")
        self.assertIsNone(self.settings.get("device"))

    async def test_pairing_by_ip_remembers_the_ip(self):
        import pairing
        from pyatv.const import PairingRequirement

        async def nothing():
            pass

        handler = SimpleNamespace(
            begin=nothing,
            finish=nothing,
            close=nothing,
            device_provides_pin=True,
            has_paired=True,
            pin=lambda pin: None,
        )
        self.conf.get_service = lambda proto: SimpleNamespace(pairing=PairingRequirement.Mandatory)
        self.pairing.scanned = {"AA": self.conf}

        async def pair(*args, **kwargs):
            return handler

        with mock.patch.object(pairing.pyatv, "pair", pair):
            sid = (await self.pairing.begin("AA", "companion", "10.0.0.50"))["session"]
            await self.pairing.finish(sid, "1234")
        self.assertEqual(self.settings.get("device"), "AA")
        self.assertEqual(self.settings.get("host"), "10.0.0.50")

    async def test_abandoned_pairing_is_closed(self):
        import pairing
        from pyatv.const import PairingRequirement

        closed = []

        async def begin():
            pass

        async def close():
            closed.append(True)

        handler = SimpleNamespace(begin=begin, close=close, device_provides_pin=True)
        self.conf.get_service = lambda proto: SimpleNamespace(pairing=PairingRequirement.Mandatory)
        self.pairing.scanned = {"AA": self.conf}

        async def pair(*args, **kwargs):
            return handler

        with mock.patch.object(pairing, "PAIRING_TTL", 0.01), mock.patch.object(pairing.pyatv, "pair", pair):
            out = await self.pairing.begin("AA", "companion")
            self.assertEqual(out["mode"], "enter_pin")
            await asyncio.sleep(0.05)
        self.assertEqual(closed, [True])
        self.assertEqual(self.pairing.sessions, {})


class IconTests(unittest.IsolatedAsyncioTestCase):
    async def test_failed_download_is_not_cached_as_missing(self):
        import icons

        class Resp:
            def __init__(self, status, body):
                self.status, self.body, self.content_type = status, body, "image/png"

            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc):
                pass

            async def json(self, content_type=None):
                return self.body

        class Http:
            def get(self, url, params=None):
                if params:  # the lookup works, the image CDN does not
                    return Resp(200, {"results": [{"artworkUrl512": "https://img/512x512bb.png"}]})
                return Resp(503, None)

        d = Path(tempfile.mkdtemp())
        with mock.patch.object(icons, "ICON_DIR", d):
            store = icons.Icons()
            store._http = Http()
            self.assertIsNone(await store.get("com.x.y"))
        self.assertFalse((d / "com.x.y.none").exists())


class CommandTests(unittest.IsolatedAsyncioTestCase):
    # Every command the browser sends (static/js) must have a handler.
    UI_COMMANDS = {
        "up",
        "down",
        "left",
        "right",
        "select",
        "menu",
        "home",
        "top_menu",
        "play_pause",
        "next",
        "previous",
        "skip_forward",
        "skip_backward",
        "stop",
        "seek",
        "shuffle",
        "repeat",
        "volume_up",
        "volume_down",
        "set_volume",
        "mute",
        "power",
        "wake",
        "screensaver",
        "control_center",
        "app_switcher",
        "text_set",
        "text_clear",
        "text_get",
        "apps",
        "launch",
        "favorite",
        "outputs",
        "outputs_set",
        "accounts",
        "account_switch",
        "sleep",
        "cast",
        "cast_stop",
        "scenes_save",
        "scene_run",
    }

    def test_all_ui_commands_registered(self):
        self.assertEqual(self.UI_COMMANDS - set(commands.COMMANDS), set())

    async def test_dispatch(self):
        calls = []

        class RC:
            async def set_position(self, pos):
                calls.append(pos)

        remote = SimpleNamespace(require=lambda: SimpleNamespace(remote_control=RC()))
        await commands.dispatch(remote, {"cmd": "seek", "position": "-3.5"})
        self.assertEqual(calls, [0])
        with self.assertRaises(ValueError):
            await commands.dispatch(remote, {"cmd": "format_disk"})


class CastTests(unittest.IsolatedAsyncioTestCase):
    async def test_second_cast_keeps_its_state(self):
        from cast import Caster

        async def play_url(url):
            await asyncio.sleep(60)

        async def noop():
            pass

        tv = SimpleNamespace(stream=SimpleNamespace(play_url=play_url))
        remote = SimpleNamespace(require=lambda: tv, broadcast=noop, spawn=lambda coro: asyncio.ensure_future(coro))
        caster = Caster(remote)
        caster.start("http://a/1.mp4")
        await asyncio.sleep(0)
        caster.start("http://a/2.mp4")
        await asyncio.sleep(0.01)  # let the first cast's cancellation finish
        self.assertEqual(caster.current, {"url": "http://a/2.mp4"})
        self.assertIsNotNone(caster._task)
        caster.cancel()
        await asyncio.sleep(0.01)
        self.assertIsNone(caster.current)


class SleepTimerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        from pyatv.const import DeviceState
        from sleep import SleepTimer

        self.DeviceState = DeviceState
        self.turned_off = []

        async def turn_off():
            self.turned_off.append(True)

        async def noop():
            pass

        tv = SimpleNamespace(power=SimpleNamespace(turn_off=turn_off))
        self.remote = SimpleNamespace(
            require=lambda: tv, broadcast=noop, spawn=lambda coro: asyncio.ensure_future(coro)
        )
        self.timer = SleepTimer(self.remote)

    def status(self, state, position=None, total=None):
        return SimpleNamespace(device_state=state, position=position, total_time=total)

    async def test_minutes_are_clamped_and_cancel_clears(self):
        out = await self.timer.set("timer", "9999")
        self.assertAlmostEqual(out["sleep"]["at"] - time.time(), 600 * 60, delta=5)
        await self.timer.set("cancel")
        self.assertIsNone(self.timer.state)
        self.assertIsNone(self.timer._task)

    async def test_bad_minutes_keep_the_old_timer(self):
        await self.timer.set("timer", 30)
        before = self.timer.state
        with self.assertRaises(ValueError):
            await self.timer.set("timer", "abc")
        self.assertEqual(self.timer.state, before)
        self.assertFalse(self.timer._task.done())
        self.timer.cancel()

    async def test_end_of_show_turns_off_when_playback_stops(self):
        await self.timer.set("end")
        self.timer.on_playstatus(self.status(self.DeviceState.Playing, 10, 100))
        self.assertEqual(self.turned_off, [])
        self.timer.on_playstatus(self.status(self.DeviceState.Idle))
        await asyncio.sleep(0.01)
        self.assertEqual(self.turned_off, [True])
        self.assertIsNone(self.timer.state)

    async def test_end_of_show_ignores_playback_when_off(self):
        self.timer.on_playstatus(self.status(self.DeviceState.Playing, 99, 100))
        await asyncio.sleep(0.01)
        self.assertEqual(self.turned_off, [])


class SceneRunTests(unittest.TestCase):
    def test_unknown_scene_index(self):
        from scenes import Scenes

        remote = SimpleNamespace(settings=SimpleNamespace(get=lambda k, d=None: [{"name": "a", "steps": []}]))
        for bad in (None, "x", 5, -2):
            with self.assertRaises(ValueError):
                Scenes(remote).run(bad)


class ArtworkTests(unittest.IsolatedAsyncioTestCase):
    async def test_stale_artwork_id_is_not_served(self):
        from remote import Remote

        async def art(width, height):
            return SimpleNamespace(bytes=b"img", mimetype="image/png")

        remote = Remote()
        remote.tv = SimpleNamespace(metadata=SimpleNamespace(artwork_id="new", artwork=art))
        self.assertIsNone(await remote.artwork_bytes("old"))
        self.assertEqual(await remote.artwork_bytes("new"), (b"img", "image/png"))


class AuthTests(unittest.IsolatedAsyncioTestCase):
    """REMOTE_TOKEN set: everything but the public files needs the token or the cookie it sets."""

    async def asyncSetUp(self):
        import routes
        from server import build_app

        self.patch = mock.patch.multiple(routes, TOKEN="secret", SESSION="session-value")
        self.patch.start()
        self.client = TestClient(TestServer(build_app()))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        self.patch.stop()

    async def test_needs_token(self):
        self.assertEqual((await self.client.get("/")).status, 401)
        self.assertEqual((await self.client.post("/api/setup/scan", json={})).status, 401)
        self.assertEqual((await self.client.get("/healthz")).status, 200)  # public

    async def test_wrong_token_refused(self):
        resp = await self.client.get("/?token=nope", allow_redirects=False)
        self.assertEqual(resp.status, 401)
        self.assertIn("did not match", await resp.text())

    async def test_sign_in_link_sets_cookie(self):
        resp = await self.client.get("/?token=secret", allow_redirects=False)
        self.assertEqual(resp.status, 302)
        self.assertEqual(resp.cookies["couchwand_session"].value, "session-value")
        self.assertEqual((await self.client.get("/")).status, 200)  # cookie now sent

    async def test_bearer_token(self):
        ok = await self.client.get("/", headers={"Authorization": "Bearer secret"})
        self.assertEqual(ok.status, 200)
        bad = await self.client.get("/", headers={"Authorization": "Bearer secreT"})
        self.assertEqual(bad.status, 401)


class AppTests(unittest.IsolatedAsyncioTestCase):
    async def test_health_page_and_websocket(self):
        from server import build_app

        async with TestClient(TestServer(build_app())) as client:
            health = await (await client.get("/healthz")).json()
            self.assertIn("version", health)
            page = await client.get("/")
            self.assertIn("Couchwand", await page.text())
            # Everything the service worker precaches (all the JS modules) must exist.
            sw = await (await client.get("/sw.js")).text()
            shell = re.findall(r'"(/[^"]*)"', sw[sw.index("SHELL") : sw.index("];")])
            self.assertIn("/static/js/main.js", shell)
            modules = {p.name for p in (Path(__file__).resolve().parent.parent / "app/static/js").glob("*.js")}
            self.assertEqual({p.rsplit("/", 1)[1] for p in shell if p.startswith("/static/js/")}, modules)
            for path in shell:
                resp = await client.get(path)
                self.assertEqual(resp.status, 200, path)
            js = await client.get("/static/js/main.js")
            self.assertEqual(js.headers.get("Cache-Control"), "no-cache")
            ws = await client.ws_connect("/ws")
            state = await ws.receive_json(timeout=5)
            self.assertEqual(state["type"], "state")
            await ws.send_json({"cmd": "nope", "rid": 1})
            while (reply := await ws.receive_json(timeout=5))["type"] != "result":
                pass
            self.assertEqual(reply, {"type": "result", "rid": 1, "ok": False, "error": "Unknown command: nope"})
            await ws.close()
            bad = await client.post("/api/setup/scan", data="x", headers={"Content-Type": "text/plain"})
            self.assertEqual(bad.status, 415)

    async def test_requests_without_a_tv(self):
        from server import build_app

        async with TestClient(TestServer(build_app())) as client:
            # Cross-site writes are refused even without a token.
            evil = await client.post("/api/setup/scan", json={}, headers={"Origin": "http://evil.example"})
            self.assertEqual(evil.status, 403)
            # DNS rebinding: a public domain pointed at this server, with a matching Origin.
            rebound = {"Host": "evil.example:8095", "Origin": "http://evil.example:8095"}
            self.assertEqual((await client.post("/api/setup/scan", json={}, headers=rebound)).status, 403)
            self.assertEqual((await client.get("/", headers={"Host": "evil.example"})).status, 403)
            self.assertEqual((await client.get("/healthz", headers={"Host": "tv.home.arpa"})).status, 200)
            self.assertEqual((await client.post("/api/setup/nope", json={})).status, 404)
            pair = await client.post("/api/setup/pair", json={"id": "x", "protocol": "telnet"})
            self.assertEqual(pair.status, 400)
            self.assertIn("protocol", (await pair.json())["error"])
            # A shared link opens the Cast sheet.
            share = await client.get("/share?text=watch%20https://a.example/v.mp4%20now", allow_redirects=False)
            self.assertEqual(URL(share.headers["Location"]).query["cast"], "https://a.example/v.mp4")
            signed = await client.get(
                "/share", params={"url": "https://a.example/v.mp4?sig=1&exp=2#t"}, allow_redirects=False
            )
            self.assertEqual(URL(signed.headers["Location"]).query["cast"], "https://a.example/v.mp4?sig=1&exp=2#t")
            self.assertEqual((await client.get("/api/icon/com.x.y")).status, 404)  # APP_ICONS=off
            ws = await client.ws_connect("/ws")
            await ws.receive_json(timeout=5)
            await ws.send_json({"cmd": "play_pause", "rid": 2})
            while (reply := await ws.receive_json(timeout=5))["type"] != "result":
                pass
            self.assertEqual(reply["error"], "Not connected to the Apple TV")
            await ws.close()


if __name__ == "__main__":
    unittest.main()
