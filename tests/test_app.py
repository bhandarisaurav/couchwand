"""Run with: python -m unittest discover -s tests (needs requirements.txt installed)."""

import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

HOME = tempfile.mkdtemp()
os.environ["HOME"] = HOME              # config.DATA is $HOME; keep tests out of the real one
os.environ["APP_ICONS"] = "off"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))

from aiohttp.test_utils import TestClient, TestServer  # noqa: E402

import commands  # noqa: E402
from scenes import clean_scenes  # noqa: E402
from settings import Settings  # noqa: E402


class SceneTests(unittest.TestCase):
    def test_cleans_and_clamps_steps(self):
        out = clean_scenes([{"name": " Movie ", "steps": [
            {"type": "power_on", "junk": 1},
            {"type": "wait", "seconds": 999},
            {"type": "volume", "level": "-5"},
            {"type": "key", "key": "select"},
            {"type": "launch", "id": "com.netflix.Netflix", "name": "Netflix"},
        ]}])
        self.assertEqual(out, [{"name": "Movie", "steps": [
            {"type": "power_on"},
            {"type": "wait", "seconds": 60.0},
            {"type": "volume", "level": 0},
            {"type": "key", "key": "select"},
            {"type": "launch", "id": "com.netflix.Netflix", "name": "Netflix"},
        ]}])

    def test_drops_scenes_without_name_or_steps(self):
        self.assertEqual(clean_scenes([{"name": "", "steps": [{"type": "power_on"}]}, {"name": "x"}]), [])

    def test_rejects_bad_input(self):
        for bad in ("nope", [{"name": "a", "steps": [{"type": "rm -rf"}]}],
                    [{"name": "a", "steps": [{"type": "key", "key": "power"}]}],
                    [{"name": "a", "steps": [{"type": "launch", "id": "../etc"}]}]):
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


class CommandTests(unittest.IsolatedAsyncioTestCase):
    # Every command the browser sends (static/js) must have a handler.
    UI_COMMANDS = {
        "up", "down", "left", "right", "select", "menu", "home", "top_menu", "play_pause", "next",
        "previous", "skip_forward", "skip_backward", "stop", "seek", "shuffle", "repeat", "volume_up",
        "volume_down", "set_volume", "mute", "power", "wake", "screensaver", "control_center",
        "app_switcher", "text_set", "text_clear", "text_get", "apps", "launch", "favorite", "outputs",
        "outputs_set", "accounts", "account_switch", "sleep", "cast", "cast_stop", "scenes_save",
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
        import asyncio
        from cast import Caster

        async def play_url(url):
            await asyncio.sleep(60)

        async def noop():
            pass

        tv = SimpleNamespace(stream=SimpleNamespace(play_url=play_url))
        remote = SimpleNamespace(require=lambda: tv, broadcast=noop,
                                 spawn=lambda coro: asyncio.ensure_future(coro))
        caster = Caster(remote)
        caster.start("http://a/1.mp4")
        await asyncio.sleep(0)
        caster.start("http://a/2.mp4")
        await asyncio.sleep(0.01)   # let the first cast's cancellation finish
        self.assertEqual(caster.current, {"url": "http://a/2.mp4"})
        self.assertIsNotNone(caster._task)
        caster.cancel()
        await asyncio.sleep(0.01)
        self.assertIsNone(caster.current)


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
            shell = re.findall(r'"(/[^"]*)"', sw[sw.index("SHELL"):sw.index("];")])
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


if __name__ == "__main__":
    unittest.main()
