// Remote buttons (tap, hold, auto-repeat) and desktop keyboard shortcuts.

import { buzz } from "./dom.js";
import { fire } from "./connection.js";
import { state } from "./store.js";
import { flash } from "./touchpad.js";

const HOLD_MS = 550;
const REPEAT_DELAY = 400,
  REPEAT_EVERY = 140;
const SHORTCUTS = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Enter: "select",
  Escape: "menu",
  Backspace: "menu",
  " ": "play_pause",
};

// "home:hold" -> ["home", { action: "hold" }]
function parse(spec) {
  const [cmd, action] = spec.split(":");
  return action ? [cmd, { action }] : [cmd, {}];
}

// Power wakes the TV (Wake-on-LAN + reconnect) when the remote is not connected.
const cmdFor = (btn) =>
  btn.dataset.cmd === "power" && state.status !== "connected" && state.can_wake ? "wake" : btn.dataset.cmd;

function bindKey(btn) {
  let holdTimer, repeatTimer, held;
  const repeats = btn.dataset.repeat !== undefined;
  const release = () => {
    btn.classList.remove("down");
    clearTimeout(holdTimer);
    clearInterval(repeatTimer);
  };
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    btn.classList.add("down");
    held = false;
    buzz();
    if (repeats) {
      fire(btn.dataset.cmd);
      holdTimer = setTimeout(
        () => (repeatTimer = setInterval(() => fire(btn.dataset.cmd), REPEAT_EVERY)),
        REPEAT_DELAY,
      );
    } else if (btn.dataset.hold) {
      holdTimer = setTimeout(() => {
        held = true;
        buzz(20);
        fire(...parse(btn.dataset.hold));
      }, HOLD_MS);
    }
  });
  btn.addEventListener("pointerup", () => {
    release();
    if (!repeats && !held) fire(...parse(cmdFor(btn)));
  });
  btn.addEventListener("pointercancel", () => {
    held = true;
    release();
  });
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
}

export function initKeys() {
  document.querySelectorAll(".key[data-cmd]").forEach(bindKey);
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT") return;
    const cmd = SHORTCUTS[e.key];
    if (!cmd) return;
    e.preventDefault();
    if (["up", "down", "left", "right"].includes(cmd)) flash(cmd);
    fire(cmd);
  });
}
