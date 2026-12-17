"use strict";

const $ = (id) => document.getElementById(id);
const buzz = (ms = 8) => navigator.vibrate && navigator.vibrate(ms);

/* ---------- theme: system / light / dark ---------- */

const THEMES = ["system", "light", "dark"];
const THEME_ICON = { system: "auto", light: "sun", dark: "moon" };
const systemDark = matchMedia("(prefers-color-scheme: dark)");

function getTheme() {
  try { return THEMES.includes(localStorage.getItem("theme")) ? localStorage.getItem("theme") : "system"; }
  catch { return "system"; }
}

function applyTheme(t) {
  const root = document.documentElement;
  if (t === "system") delete root.dataset.theme;
  else root.dataset.theme = t;
  const btn = $("themebtn");
  btn.querySelector("use").setAttribute("href", "#i-" + THEME_ICON[t]);
  const label = `Theme: ${t}${t === "system" ? (systemDark.matches ? " (dark)" : " (light)") : ""}`;
  btn.setAttribute("aria-label", label);
  btn.title = label;
  document.querySelector('meta[name="theme-color"]').content =
    getComputedStyle(root).getPropertyValue("--bg").trim() || "#16130f";
}

$("themebtn").addEventListener("click", () => {
  const next = THEMES[(THEMES.indexOf(getTheme()) + 1) % THEMES.length];
  try { localStorage.setItem("theme", next); } catch { /* private mode */ }
  applyTheme(next);
  toast(`Theme: ${next}`);
});
systemDark.addEventListener("change", () => applyTheme(getTheme()));
applyTheme(getTheme());

/* ---------- connection ---------- */

let ws = null;
let nextId = 1;
const pending = new Map();
let state = { status: "starting" };

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "state") return render(msg);
    if (msg.type === "result") {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error));
    }
  };
  ws.onclose = (ev) => {
    for (const p of pending.values()) p.reject(new Error("Disconnected"));
    pending.clear();
    render({ ...state, status: "server" });
    if (ev.code === 1006 && !navigator.onLine) return setTimeout(connect, 3000);
    setTimeout(connect, 1500);
  };
}

function send(cmd, extra = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    toast("Not connected to the server");
    return Promise.reject(new Error("offline"));
  }
  const id = nextId++;
  ws.send(JSON.stringify({ id, cmd, ...extra }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function fire(cmd, extra) {
  send(cmd, extra).catch((e) => e.message !== "offline" && toast(e.message));
}

/* ---------- rendering ---------- */

const STATUS = {
  connected: ["ok", "Connected"],
  searching: ["busy", "Looking for Apple TV…"],
  starting: ["busy", "Starting…"],
  error: ["bad", "Not connected"],
  server: ["bad", "Server unreachable"],
  setup: ["bad", "Not paired yet: tap the gear"],
};

function render(s) {
  state = s;
  const [cls, label] = STATUS[s.status] || ["bad", s.status];
  $("dot").className = "dot " + cls;
  $("status").textContent = s.status === "error" && s.error ? s.error : label;
  $("status").title = s.error || "";
  $("name").textContent = s.name || "Apple TV";
  document.body.classList.toggle("offline", s.status !== "connected");
  document.querySelector(".power").classList.toggle("on", s.power === "On");

  $("kbdtab").classList.toggle("alert", !!s.keyboard);
  $("kstate").textContent = s.keyboard ? "TV is waiting for text" : "No text field is selected on the TV.";
  $("kstate").classList.toggle("on", !!s.keyboard);

  renderPlaying(s.playing);

  if (s.status === "setup" && !setupAuto) {
    setupAuto = true;
    openSetup();
  }
}

let lastArt = null;

function renderPlaying(p) {
  const active = p && (p.title || p.app) && p.state && p.state !== "Idle";
  $("np").hidden = !active;
  if (!active) return;
  $("npapp").textContent = p.app || (p.media && p.media !== "Unknown" ? p.media : "");
  $("nptitle").textContent = p.title || p.app || "Playing";
  const ep = p.season && p.episode ? `S${p.season} E${p.episode}` : "";
  $("npline").textContent = [p.series, ep, p.artist, p.album].filter(Boolean).join(" · ") || (p.state || "");
  if (p.artwork !== lastArt) {
    lastArt = p.artwork;
    const img = $("artimg");
    if (p.artwork) {
      img.onerror = () => img.removeAttribute("src");
      img.src = `/api/artwork?id=${encodeURIComponent(p.artwork)}`;
    } else img.removeAttribute("src");
  }
  tickProgress();
}

const fmt = (s) => {
  if (s == null || !isFinite(s)) return "";
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

function tickProgress() {
  const p = state.playing;
  if (!p || $("np").hidden) return;
  let pos = p.position;
  if (pos != null && p.state === "Playing") pos += Date.now() / 1000 - p.at;
  if (p.total && pos != null) pos = Math.min(pos, p.total);
  $("npbar").style.width = p.total && pos != null ? `${(pos / p.total) * 100}%` : "0";
  $("nppos").textContent = fmt(pos);
  $("nptot").textContent = p.total ? fmt(p.total) : "";
}
setInterval(tickProgress, 1000);

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

/* ---------- keys: tap, long-press, auto-repeat ---------- */

function parse(spec) {
  const [cmd, action] = spec.split(":");
  return action ? [cmd, { action }] : [cmd, {}];
}

document.querySelectorAll(".key[data-cmd]").forEach((btn) => {
  let holdTimer, repeatTimer, held;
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
    if (btn.dataset.repeat !== undefined) {
      fire(btn.dataset.cmd);
      holdTimer = setTimeout(() => (repeatTimer = setInterval(() => fire(btn.dataset.cmd), 140)), 400);
    } else if (btn.dataset.hold) {
      holdTimer = setTimeout(() => {
        held = true;
        buzz(20);
        fire(...parse(btn.dataset.hold));
      }, 550);
    }
  });
  btn.addEventListener("pointerup", () => {
    const repeat = btn.dataset.repeat !== undefined;
    release();
    if (!repeat && !held) fire(...parse(btn.dataset.cmd));
  });
  btn.addEventListener("pointercancel", () => { held = true; release(); });
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
});

/* ---------- touchpad ---------- */

const pad = $("pad");
const glow = $("glow");
const STEP = 46;          // px of travel per navigation step
const TAP_SLOP = 10;      // px of movement still counted as a tap
const HOLD_MS = 550;
let g = null;

function flash(dir) {
  glow.className = "glow " + dir;
  requestAnimationFrame(() => requestAnimationFrame(() => (glow.className = "glow")));
  const tick = pad.querySelector(".tick." + { up: "t", down: "b", left: "l", right: "r" }[dir]);
  tick.classList.add("lit");
  setTimeout(() => tick.classList.remove("lit"), 180);
}

function mark(cls, x, y) {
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
  const dx = e.clientX - g.ax, dy = e.clientY - g.ay;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < STEP) return;
  const dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
  g.ax = e.clientX;
  g.ay = e.clientY;
  g.steps++;
  nav(dir, e.clientX, e.clientY);
});

function endGesture(e, cancelled) {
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
  if (done.steps === 0) {
    // short flick that never reached a full step
    const dx = e.clientX - done.x0, dy = e.clientY - done.y0;
    if (Math.hypot(dx, dy) < 18) return;
    nav(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up"), e.clientX, e.clientY);
  }
}
pad.addEventListener("pointerup", (e) => endGesture(e, false));
pad.addEventListener("pointercancel", (e) => endGesture(e, true));
pad.addEventListener("contextmenu", (e) => e.preventDefault());

/* hardware keyboard on desktop: arrows, enter, escape, space */
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  const map = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", Enter: "select", Escape: "menu", Backspace: "menu", " ": "play_pause" };
  const cmd = map[e.key];
  if (!cmd) return;
  e.preventDefault();
  if (["up", "down", "left", "right"].includes(cmd)) flash(cmd);
  fire(cmd);
});

/* ---------- sheets ---------- */

let openSheet = null;
function showSheet(el) {
  openSheet = el;
  $("scrim").hidden = false;
  el.hidden = false;
}
function closeSheet() {
  if (!openSheet) return;
  if (openSheet.id === "setupsheet") cancelPairing();
  openSheet.hidden = true;
  $("scrim").hidden = true;
  openSheet = null;
  document.activeElement && document.activeElement.blur();
}
$("scrim").addEventListener("click", closeSheet);
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeSheet));

/* keyboard */
const kin = $("kbdinput");
let kTimer;
$("kbdtab").addEventListener("click", async () => {
  showSheet($("kbdsheet"));
  kin.value = "";
  kin.focus();
  if (state.keyboard) {
    try { kin.value = (await send("text_get")).text || ""; } catch { /* not focused */ }
  }
});
kin.addEventListener("input", () => {
  clearTimeout(kTimer);
  kTimer = setTimeout(() => fire("text_set", { text: kin.value }), 220);
});
kin.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitText();
  }
});
async function submitText() {
  clearTimeout(kTimer);
  try {
    await send("text_set", { text: kin.value });
    closeSheet();
    fire("select");
  } catch (e) { toast(e.message); }
}
$("kbdsend").addEventListener("click", submitText);
$("kbdclear").addEventListener("click", () => {
  kin.value = "";
  fire("text_clear");
  kin.focus();
});

/* apps */
let apps = null;
let appIcons = false;
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

function drawApps() {
  const box = $("apps");
  const q = $("appfilter").value.trim().toLowerCase();
  box.replaceChildren();
  const list = (apps || []).filter((a) => !q || (a.name || "").toLowerCase().includes(q) || a.id.toLowerCase().includes(q));
  if (!list.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = apps ? "No apps match." : "Loading…";
    box.append(p);
    return;
  }
  for (const a of list) {
    const b = document.createElement("button");
    b.className = "appbtn";
    const ico = document.createElement("div");
    ico.className = "ico";
    const name = a.name || a.id;
    ico.textContent = name.replace(/[^\p{L}\p{N}]/gu, "").charAt(0).toUpperCase() || "•";
    ico.style.background = `hsl(${hue(a.id)} 70% 68%)`;
    if (appIcons) {
      const img = new Image();
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.onload = () => ico.classList.add("has-img");
      img.onerror = () => img.remove();
      img.src = `/api/icon/${encodeURIComponent(a.id)}`;
      ico.append(img);
    }
    const label = document.createElement("span");
    label.textContent = name;
    b.append(ico, label);
    b.addEventListener("click", async () => {
      buzz();
      try {
        await send("launch", { id: a.id });
        closeSheet();
        toast(`Opening ${name}`);
      } catch (e) { toast(e.message); }
    });
    box.append(b);
  }
}

$("appstab").addEventListener("click", async () => {
  showSheet($("appsheet"));
  drawApps();
  if (apps) return;
  try {
    const res = await send("apps");
    apps = res.apps;
    appIcons = !!res.icons;
  } catch (e) {
    apps = null;
    $("apps").innerHTML = "";
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = `Could not load apps: ${e.message}`;
    $("apps").append(p);
    return;
  }
  drawApps();
});
$("appfilter").addEventListener("input", drawApps);

/* ---------- setup: scan, pair, choose, forget ---------- */

const S = $("setup");
let setupAuto = false;
let pairing = null;   // { session, d, protocol, busy }
let lastScan = null;
let scanHost = "";
const PROTO = { companion: "Remote", airplay: "Now playing" };

async function api(path, body = {}) {
  const r = await fetch(`/api/setup/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  let data = {};
  try { data = await r.json(); } catch { /* empty body */ }
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v != null && v !== false) el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}

function openSetup() {
  showSheet($("setupsheet"));
  if (!pairing) scanView();
}
$("setupbtn").addEventListener("click", openSetup);

function cancelPairing() {
  const p = pairing;
  pairing = null;
  if (p && p.session) api("cancel", { session: p.session }).catch(() => {});
}

async function scanView(host = scanHost) {
  scanHost = host;
  $("setuptitle").textContent = "Setup";
  S.replaceChildren(h("p", {}, h("span", { class: "spin" }), host ? `Looking for ${host}…` : "Looking for Apple TVs on your network…"));
  try {
    lastScan = await api("scan", host ? { host } : {});
  } catch (e) {
    S.replaceChildren(h("p", { class: "err" }, `Search failed: ${e.message}`), hostForm(),
      h("button", { class: "linkish", onclick: () => scanView("") }, "Search the network again"));
    return;
  }
  drawDevices();
}

function hostForm() {
  const inp = h("input", { type: "text", inputmode: "decimal", placeholder: "IP address, e.g. 192.168.1.20", value: scanHost, autocomplete: "off" });
  const go = () => scanView(inp.value.trim());
  inp.addEventListener("keydown", (e) => e.key === "Enter" && go());
  return h("div", {},
    h("p", {}, "Not listed? Search one address directly:"),
    h("div", { class: "inline", style: "margin-top:8px" }, inp, h("button", { class: "key", onclick: go }, "Search")));
}

function drawDevices() {
  const { devices, locked } = lastScan;
  const kids = [];
  if (!devices.length) {
    kids.push(h("p", { class: "lead" }, "No Apple TV found."),
      h("p", {}, "Check that it is switched on and on the same network as this server, and that the container uses host networking."));
  } else {
    kids.push(h("p", {}, "Pair Remote to control the TV. Also pair Now playing to see what is on, with progress and artwork."));
  }
  for (const d of devices) {
    const s = d.services;
    const chips = h("div", { class: "chips" },
      ...Object.keys(PROTO).filter((k) => s[k].available).map((k) =>
        h("span", { class: "chip" + (s[k].paired ? " yes" : "") }, s[k].paired ? icon("check") : null, PROTO[k] + (s[k].paired ? "" : ": not paired"))),
      d.connected ? h("span", { class: "chip on" }, "in use") : null);
    const btns = h("div", { class: "btns" });
    if (!s.companion.paired) {
      btns.append(h("button", { class: "key accent", onclick: () => startPair(d, "companion") }, "Pair"));
    } else {
      if (s.airplay.available && !s.airplay.paired) btns.append(h("button", { class: "key accent", onclick: () => startPair(d, "airplay") }, "Pair now playing"));
      if (!d.connected && !locked) btns.append(h("button", { class: "key", onclick: () => useDevice(d) }, "Use this TV"));
      btns.append(h("button", { class: "key flat", onclick: () => startPair(d, "companion") }, "Re-pair"));
      btns.append(h("button", { class: "key flat", onclick: () => forget(d) }, "Forget"));
    }
    kids.push(h("div", { class: "dev" + (d.connected ? " current" : "") },
      h("div", {}, h("div", { class: "dname" }, d.name), h("div", { class: "dmeta" }, `${d.model} · ${d.address}`)),
      chips, btns));
  }
  if (locked) kids.push(h("p", {}, "TV_ID is set on the server, so the TV in use is chosen there."));
  kids.push(hostForm(), h("button", { class: "linkish", onclick: () => scanView(scanHost) }, "Search again"));
  S.replaceChildren(...kids);
}

const steps = (protocol) => h("div", { class: "steps" }, h("i", { class: "done" }), h("i", { class: protocol === "airplay" ? "done" : "" }));

const cancelBtn = () => h("button", { class: "key flat", onclick: () => { cancelPairing(); scanView(); } }, "Cancel");

async function startPair(d, protocol) {
  cancelPairing();
  const what = protocol === "companion" ? "the remote" : "now playing";
  $("setuptitle").textContent = `Pair ${d.name}`;
  S.replaceChildren(steps(protocol), h("p", {}, h("span", { class: "spin" }), "Asking the TV for a PIN…"));
  let res;
  try {
    res = await api("pair", { id: d.id, protocol, host: scanHost || undefined });
  } catch (e) {
    return pairError(d, protocol, e);
  }
  if (res.mode === "not_needed") return afterPair(d, protocol);
  pairing = { session: res.session, d, protocol, busy: false };

  if (res.mode === "show_pin") {
    S.replaceChildren(steps(protocol), h("p", { class: "lead" }, `Enter this PIN on ${d.name}:`),
      h("div", { class: "bigpin" }, res.pin),
      h("button", { class: "key accent", onclick: () => submitPin(null) }, "I've entered it"), cancelBtn());
    return;
  }
  const inp = h("input", { class: "pinbox", type: "text", inputmode: "numeric", pattern: "[0-9]*", maxlength: "8", autocomplete: "one-time-code", placeholder: "····" });
  const go = () => submitPin(inp.value);
  inp.addEventListener("keydown", (e) => e.key === "Enter" && go());
  inp.addEventListener("input", () => {
    inp.value = inp.value.replace(/\D/g, "");
    if (inp.value.length === 4) go();
  });
  S.replaceChildren(steps(protocol),
    h("p", { class: "lead" }, `Pairing ${what} with ${d.name}.`),
    h("p", {}, "Type the PIN shown on the TV."),
    inp, h("button", { class: "key accent", onclick: go }, "Pair"), cancelBtn());
  inp.focus();
}

async function submitPin(pin) {
  if (!pairing || pairing.busy) return;
  pairing.busy = true;
  const { d, protocol, session } = pairing;
  S.querySelectorAll("button, input").forEach((el) => (el.disabled = true));
  try {
    await api("pin", { session, pin });
  } catch (e) {
    pairing = null; // the server ends the session on failure
    return pairError(d, protocol, e);
  }
  pairing = null;
  afterPair(d, protocol);
}

function pairError(d, protocol, e) {
  S.replaceChildren(steps(protocol), h("p", { class: "err" }, e.message),
    h("p", {}, "Retrying shows a new PIN on the TV."),
    h("button", { class: "key accent", onclick: () => startPair(d, protocol) }, "Try again"),
    h("button", { class: "key flat", onclick: () => scanView() }, "Back"));
}

function afterPair(d, protocol) {
  if (protocol === "companion" && d.services.airplay.available && !d.services.airplay.paired) {
    S.replaceChildren(steps("airplay"),
      h("p", { class: "lead" }, "Remote paired."),
      h("p", {}, "Next, pair Now playing so the remote can show titles, progress and artwork. The TV shows a second PIN."),
      h("button", { class: "key accent", onclick: () => startPair(d, "airplay") }, "Pair now playing"),
      h("button", { class: "key flat", onclick: finishSetup }, "Skip for now"));
    return;
  }
  finishSetup();
}

function finishSetup() {
  closeSheet();
  toast("Paired. Connecting…");
}

async function useDevice(d) {
  try {
    await api("select", { id: d.id, host: scanHost || undefined });
    closeSheet();
    toast(`Switching to ${d.name}…`);
  } catch (e) { toast(e.message); }
}

async function forget(d) {
  if (!confirm(`Forget ${d.name}? You will need to pair it again.`)) return;
  try {
    await api("forget", { id: d.id });
    toast(`Forgot ${d.name}`);
    scanView();
  } catch (e) { toast(e.message); }
}

connect();
