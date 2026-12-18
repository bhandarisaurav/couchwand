"""Commands browsers send over the WebSocket, one small handler each.

Register a handler with @command("name"). Handlers get (remote, tv, msg) and return a
JSON-able result or None; tv is None for commands registered with needs_tv=False.
"""

from pyatv.const import InputAction, PowerState, RepeatState, ShuffleState

from config import APP_ICONS
from outputs import list_outputs

ACTIONS = {"tap": InputAction.SingleTap, "double": InputAction.DoubleTap, "hold": InputAction.Hold}
# remote_control methods that take an InputAction
NAV = {"up", "down", "left", "right", "select", "menu", "home"}
# remote_control methods with no arguments
SIMPLE = {
    "play_pause",
    "next",
    "previous",
    "skip_forward",
    "skip_backward",
    "top_menu",
    "stop",
    "screensaver",
    "control_center",
    "guide",
    "channel_up",
    "channel_down",
}
MAX_TEXT = 500
DEFAULT_UNMUTE = 25

COMMANDS = {}  # name -> (handler, needs_tv)


def command(*names, needs_tv=True):
    def register(fn):
        for name in names:
            COMMANDS[name] = (fn, needs_tv)
        return fn

    return register


async def dispatch(remote, msg):
    cmd = msg.get("cmd")
    if cmd not in COMMANDS:
        raise ValueError(f"Unknown command: {cmd}")
    handler, needs_tv = COMMANDS[cmd]
    return await handler(remote, remote.require() if needs_tv else None, msg)


# ---- navigation and playback ------------------------------------------------


@command(*NAV)
async def navigate(remote, tv, msg):
    await getattr(tv.remote_control, msg["cmd"])(ACTIONS.get(msg.get("action"), InputAction.SingleTap))


@command(*SIMPLE)
async def simple(remote, tv, msg):
    await getattr(tv.remote_control, msg["cmd"])()


@command("app_switcher")
async def app_switcher(remote, tv, msg):
    await tv.remote_control.home(InputAction.DoubleTap)


@command("seek")
async def seek(remote, tv, msg):
    await tv.remote_control.set_position(max(0, int(float(msg["position"]))))


@command("shuffle")
async def shuffle(remote, tv, msg):
    await tv.remote_control.set_shuffle(ShuffleState[str(msg["state"])])


@command("repeat")
async def repeat(remote, tv, msg):
    await tv.remote_control.set_repeat(RepeatState[str(msg["state"])])


@command("power")
async def power(remote, tv, msg):
    if tv.power.power_state == PowerState.On:
        await tv.power.turn_off()
    else:
        await tv.power.turn_on()


@command("wake", needs_tv=False)
async def wake(remote, tv, msg):
    return await remote.wake()


# ---- volume and audio output -----------------------------------------------


@command("volume_up", "volume_down")
async def volume_step(remote, tv, msg):
    await getattr(tv.audio, msg["cmd"])()


@command("set_volume")
async def set_volume(remote, tv, msg):
    await tv.audio.set_volume(min(100.0, max(0.0, float(msg["level"]))))


@command("mute")
async def mute(remote, tv, msg):
    level = remote.volume or 0
    if level > 0:
        remote.settings.update(unmute=level)
        await tv.audio.set_volume(0.0)
    else:
        await tv.audio.set_volume(float(remote.settings.get("unmute") or DEFAULT_UNMUTE))


@command("outputs")
async def outputs(remote, tv, msg):
    return await list_outputs(remote)


@command("outputs_set")
async def outputs_set(remote, tv, msg):
    ids = [str(i) for i in msg.get("ids") or []]
    if not ids:
        raise ValueError("Choose at least one output")
    await tv.audio.set_output_devices(*ids)


# ---- profiles ----------------------------------------------------------------


@command("accounts")
async def accounts(remote, tv, msg):
    found = await tv.user_accounts.account_list()
    return {"accounts": [{"id": a.identifier, "name": a.name} for a in found]}


@command("account_switch")
async def account_switch(remote, tv, msg):
    await tv.user_accounts.switch_account(str(msg["id"]))


# ---- text --------------------------------------------------------------------


@command("text_set")
async def text_set(remote, tv, msg):
    await tv.keyboard.text_set(str(msg.get("text", ""))[:MAX_TEXT])


@command("text_clear")
async def text_clear(remote, tv, msg):
    await tv.keyboard.text_clear()


@command("text_get")
async def text_get(remote, tv, msg):
    return {"text": await tv.keyboard.text_get() or ""}


# ---- apps --------------------------------------------------------------------


@command("apps")
async def apps(remote, tv, msg):
    if remote.apps is None or msg.get("refresh"):
        found = await tv.apps.app_list()
        remote.apps = sorted(
            ({"name": a.name, "id": a.identifier} for a in found), key=lambda a: (a["name"] or "").casefold()
        )
    return {"apps": remote.apps, "icons": APP_ICONS}


@command("launch")
async def launch(remote, tv, msg):
    await tv.apps.launch_app(str(msg["id"]))
    remote.settings.add_recent(str(msg["id"]))


@command("favorite", needs_tv=False)
async def favorite(remote, tv, msg):
    remote.settings.set_favorite(str(msg.get("id", "")), str(msg.get("name") or ""), bool(msg.get("on")))
    await remote.broadcast()


# ---- features: sleep timer, cast, scenes ---------------------------------------


@command("sleep", needs_tv=False)
async def sleep(remote, tv, msg):
    return await remote.sleep_timer.set(msg.get("mode"), msg.get("minutes", 30))


@command("cast")
async def cast(remote, tv, msg):
    return remote.caster.start(str(msg.get("url", "")))


@command("cast_stop")
async def cast_stop(remote, tv, msg):
    await remote.caster.stop()


@command("scenes_save", needs_tv=False)
async def scenes_save(remote, tv, msg):
    remote.scenes.save(msg.get("scenes"))


@command("scene_run", needs_tv=False)
async def scene_run(remote, tv, msg):
    return remote.scenes.run(msg.get("index"))
