// Now playing card: title, artwork, live progress, seek by dragging, shuffle and repeat; screen mirroring.

import { $, buzz, fmtTime } from "./dom.js";
import { fire } from "./connection.js";
import { state, subscribe } from "./store.js";

const REPEAT_ORDER = ["Off", "All", "Track"];
// tvOS reports only this receiver app, with no title or progress, while a phone mirrors its screen.
const AIRPLAY_RECEIVER = "com.apple.TVAirPlay";
let lastArt = null;

function render(s) {
  const p = s.playing;
  const mirroring = !!p && !p.title && !p.app && p.app_id === AIRPLAY_RECEIVER;
  const active = p && (p.title || p.app || mirroring) && p.state && p.state !== "Idle";
  $("np").hidden = !active;
  $("npbarwrap").hidden = $("nppos").parentElement.hidden = mirroring;
  $("art").classList.toggle("mirror", mirroring);
  $("articon").toggleAttribute("hidden", !mirroring); // SVG elements have no .hidden property
  if (active && mirroring) {
    $("npapp").textContent = "AirPlay";
    $("nptitle").textContent = "Screen mirroring";
    $("npline").textContent = "From a phone or computer";
    renderArt(p, false);
  } else if (active) {
    $("npapp").textContent = p.app || (p.media && p.media !== "Unknown" ? p.media : "");
    $("nptitle").textContent = p.title || p.app || "Playing";
    const ep = p.season && p.episode ? `S${p.season} E${p.episode}` : "";
    $("npline").textContent = [p.series, ep, p.artist, p.album].filter(Boolean).join(" · ") || p.state || "";
    renderArt(p, s.icons);
    tick();
  }
  const f = s.features || {};
  $("npbarwrap").classList.toggle("seek", !!(f.seek && p && p.total));
  const shuf = $("shufbtn"),
    rep = $("repbtn");
  shuf.hidden = !(f.shuffle && p && p.shuffle != null);
  rep.hidden = !(f.repeat && p && p.repeat != null);
  if (p) {
    shuf.classList.toggle("on", !!p.shuffle && p.shuffle !== "Off");
    rep.classList.toggle("on", !!p.repeat && p.repeat !== "Off");
    rep.querySelector("span").textContent = p.repeat === "Track" ? "Repeat 1" : "Repeat";
  }
}

// Artwork from the TV; apps that publish none (YouTube, for one) show their app icon.
function renderArt(p, icons) {
  const key = p.artwork ? `art:${p.artwork}` : p.app_id && icons ? `app:${p.app_id}` : null;
  if (key === lastArt) return;
  lastArt = key;
  const img = $("artimg");
  $("art").classList.toggle("appicon", !p.artwork && !!key);
  img.onerror = () => img.removeAttribute("src");
  if (p.artwork) img.src = `/api/artwork?id=${encodeURIComponent(p.artwork)}`;
  else if (key) img.src = `/api/icon/${encodeURIComponent(p.app_id)}`;
  else img.removeAttribute("src");
}

function showPosition(pos, total) {
  const pct = total && pos != null ? `${(pos / total) * 100}%` : "0";
  $("npbar").style.width = $("npknob").style.left = pct;
  $("nppos").textContent = fmtTime(pos);
}

// The server sends position at a moment; advance it locally while playing.
function tick() {
  const p = state.playing;
  if (!p || $("np").hidden) return;
  let pos = p.position;
  if (pos != null && p.state === "Playing") pos += Date.now() / 1000 - p.at;
  if (p.total && pos != null) pos = Math.min(pos, p.total);
  showPosition(pos, p.total);
  $("nptot").textContent = p.total ? fmtTime(p.total) : "";
}

function initSeek() {
  const bar = $("npbarwrap");
  let dragging = false;
  const preview = (e) => {
    const p = state.playing;
    if (!p || !p.total) return;
    const r = bar.getBoundingClientRect();
    const pos = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * p.total;
    showPosition(pos, p.total);
    return pos;
  };
  bar.addEventListener("pointerdown", (e) => {
    if (!bar.classList.contains("seek")) return;
    dragging = true;
    bar.setPointerCapture(e.pointerId);
    preview(e);
  });
  bar.addEventListener("pointermove", (e) => dragging && preview(e));
  bar.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    const pos = preview(e);
    if (pos == null) return;
    buzz();
    Object.assign(state.playing, { position: pos, at: Date.now() / 1000 });
    fire("seek", { position: Math.round(pos) });
  });
  bar.addEventListener("pointercancel", () => {
    dragging = false;
  });
}

export function initNowPlaying() {
  initSeek();
  $("shufbtn").addEventListener("click", () => {
    const p = state.playing || {};
    fire("shuffle", { state: p.shuffle && p.shuffle !== "Off" ? "Off" : "Songs" });
  });
  $("repbtn").addEventListener("click", () => {
    const p = state.playing || {};
    fire("repeat", { state: REPEAT_ORDER[(REPEAT_ORDER.indexOf(p.repeat || "Off") + 1) % REPEAT_ORDER.length] });
  });
  setInterval(tick, 1000);
  subscribe(render);
}
