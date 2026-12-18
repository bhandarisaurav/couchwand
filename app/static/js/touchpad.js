// Touchpad: swipe to move (long swipes move several steps), tap to select, hold for the menu.

import { $, buzz, local } from "./dom.js";
import { fire } from "./connection.js";

const TAP_SLOP = 10; // px of movement still counted as a tap
const HOLD_MS = 550;
const FLICK_MIN = 18; // px for a short flick that never reached a full step
const TICK = { up: "t", down: "b", left: "l", right: "r" };

let step = Number(local.get("padstep")) || 46; // px of travel per navigation step
export const getStep = () => step;
export function setStep(px) {
  step = px;
  local.set("padstep", String(px));
}

const direction = (dx, dy) => (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");

// Light up the edge of the pad in the direction moved.
export function flash(dir) {
  const pad = $("pad"),
    glow = $("glow");
  glow.className = "glow " + dir;
  requestAnimationFrame(() => requestAnimationFrame(() => (glow.className = "glow")));
  const tick = pad.querySelector(".tick." + TICK[dir]);
  tick.classList.add("lit");
  setTimeout(() => tick.classList.remove("lit"), 180);
}

function mark(cls, x, y) {
  const pad = $("pad");
  const r = pad.getBoundingClientRect();
  const el = document.createElement("i");
  el.className = cls;
  el.style.left = `${x - r.left}px`;
  el.style.top = `${y - r.top}px`;
  pad.appendChild(el);
  el.addEventListener("animationend", () => el.remove());
}

function nav(dir, x, y) {
  buzz(6);
  flash(dir);
  mark("trail", x, y);
  fire(dir);
}

export function initTouchpad() {
  const pad = $("pad");
  let g = null; // the gesture in progress

  pad.addEventListener("pointerdown", (e) => {
    pad.setPointerCapture(e.pointerId);
    g = { x0: e.clientX, y0: e.clientY, ax: e.clientX, ay: e.clientY, moved: false, steps: 0, held: false };
    g.timer = setTimeout(() => {
      if (!g || g.moved) return;
      g.held = true;
      buzz(25);
      mark("ripple hold", e.clientX, e.clientY);
      fire("select", { action: "hold" });
    }, HOLD_MS);
  });

  pad.addEventListener("pointermove", (e) => {
    if (!g || g.held) return;
    if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > TAP_SLOP) {
      g.moved = true;
      clearTimeout(g.timer);
    }
    if (!g.moved) return;
    const dx = e.clientX - g.ax,
      dy = e.clientY - g.ay;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < step) return;
    g.ax = e.clientX;
    g.ay = e.clientY;
    g.steps++;
    nav(direction(dx, dy), e.clientX, e.clientY);
  });

  const end = (e, cancelled) => {
    if (!g) return;
    clearTimeout(g.timer);
    const done = g;
    g = null;
    if (cancelled || done.held) return;
    if (!done.moved) {
      buzz(10);
      mark("ripple", e.clientX, e.clientY);
      return fire("select");
    }
    const dx = e.clientX - done.x0,
      dy = e.clientY - done.y0;
    if (done.steps === 0 && Math.hypot(dx, dy) >= FLICK_MIN) nav(direction(dx, dy), e.clientX, e.clientY);
  };
  pad.addEventListener("pointerup", (e) => end(e, false));
  pad.addEventListener("pointercancel", (e) => end(e, true));
  pad.addEventListener("contextmenu", (e) => e.preventDefault());
}
