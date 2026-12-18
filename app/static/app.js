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
    if (msg.type === "toast") return toast(msg.text);
    if (msg.type === "result") {
      const p = pending.get(msg.rid);
      if (!p) return;
      pending.delete(msg.rid);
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
  ws.send(JSON.stringify({ ...extra, cmd, rid: id }));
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
  $("version").textContent = `Couchwand ${s.version}`;
  document.body.classList.toggle("offline", s.status !== "connected");
  document.querySelector(".power").classList.toggle("on", s.power === "On");

  $("kbdtab").classList.toggle("alert", !!s.keyboard);
  $("kstate").textContent = s.keyboard ? "TV is waiting for text" : "No text field is selected on the TV.";
  $("kstate").classList.toggle("on", !!s.keyboard);

  renderPlaying(s.playing);
  renderExtras(s);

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
  // Artwork from the TV; apps that publish none (YouTube, for one) show their app icon.
  const artKey = p.artwork ? `art:${p.artwork}` : p.app_id && state.icons ? `app:${p.app_id}` : null;
  if (artKey !== lastArt) {
    lastArt = artKey;
    const img = $("artimg");
    $("art").classList.toggle("appicon", !p.artwork && !!artKey);
    img.onerror = () => img.removeAttribute("src");
    if (p.artwork) img.src = `/api/artwork?id=${encodeURIComponent(p.artwork)}`;
    else if (artKey) img.src = `/api/icon/${encodeURIComponent(p.app_id)}`;
    else img.removeAttribute("src");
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
  const pct = p.total && pos != null ? `${(pos / p.total) * 100}%` : "0";
  $("npbar").style.width = pct;
  $("npknob").style.left = pct;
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

// Power wakes the TV (Wake-on-LAN + reconnect) when the remote is not connected.
const cmdFor = (btn) => (btn.dataset.cmd === "power" && state.status !== "connected" && state.can_wake ? "wake" : btn.dataset.cmd);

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
    if (!repeat && !held) fire(...parse(cmdFor(btn)));
  });
  btn.addEventListener("pointercancel", () => { held = true; release(); });
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
});

/* ---------- touchpad ---------- */

const pad = $("pad");
const glow = $("glow");
let STEP = 46;            // px of travel per navigation step (adjustable in More)
try { STEP = Number(localStorage.getItem("padstep")) || 46; } catch { /* private mode */ }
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
  drawRecentTexts();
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
const RECENT_KEY = "recentText";
function recentTexts() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
}
function rememberText(t) {
  t = t.trim();
  if (!t) return;
  const list = [t, ...recentTexts().filter((x) => x !== t)].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}
function drawRecentTexts() {
  const box = $("kbdrecent");
  box.replaceChildren(...recentTexts().map((t) => {
    const b = document.createElement("button");
    b.className = "chip btn";
    b.textContent = t;
    b.addEventListener("click", () => {
      kin.value = t;
      fire("text_set", { text: t });
      kin.focus();
    });
    return b;
  }));
}
if (navigator.clipboard && navigator.clipboard.readText && window.isSecureContext) {
  $("kbdpaste").hidden = false;
  $("kbdpaste").addEventListener("click", async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (!t) return;
      kin.value = t.slice(0, 500);
      fire("text_set", { text: kin.value });
    } catch { toast("Clipboard not available"); }
  });
}

async function submitText() {
  clearTimeout(kTimer);
  rememberText(kin.value);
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

function appTile(a, onclick) {
  const b = document.createElement("button");
  b.className = "appbtn";
  const ico = document.createElement("div");
  ico.className = "ico";
  const name = a.name || a.id;
  ico.textContent = name.replace(/[^\p{L}\p{N}]/gu, "").charAt(0).toUpperCase() || "•";
  ico.style.background = `hsl(${hue(a.id)} 70% 68%)`;
  if (appIcons || state.icons) {
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.onload = () => ico.classList.add("has-img");
    img.onerror = () => img.remove();
    img.src = `/api/icon/${encodeURIComponent(a.id)}`;
    ico.append(img);
  }
  const label = document.createElement("span");
  label.textContent = name;
  b.append(ico, label);
  b.addEventListener("click", onclick);
  return b;
}

const isFav = (id) => (state.favorites || []).some((f) => f.id === id);

function drawApps() {
  const box = $("apps");
  const q = $("appfilter").value.trim().toLowerCase();
  box.replaceChildren();
  const list = (apps || []).filter((a) => !q || (a.name || "").toLowerCase().includes(q) || a.id.toLowerCase().includes(q));
  if (apps && !q) {
    const byId = new Map(apps.map((a) => [a.id, a]));
    const recent = (state.recents || []).map((id) => byId.get(id)).filter(Boolean).slice(0, 4);
    if (recent.length) {
      const h3 = document.createElement("div");
      h3.className = "apphead";
      h3.textContent = "Recent";
      box.append(h3, ...recent.map((a) => launchTile(a)));
      const all = document.createElement("div");
      all.className = "apphead";
      all.textContent = "All apps";
      box.append(all);
    }
  }
  if (!list.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = apps ? "No apps match." : "Loading…";
    box.append(p);
    return;
  }
  for (const a of list) {
    const wrap = document.createElement("div");
    wrap.className = "appwrap";
    const star = document.createElement("button");
    star.className = "appstar" + (isFav(a.id) ? " on" : "");
    star.setAttribute("aria-label", isFav(a.id) ? `Unpin ${a.name}` : `Pin ${a.name}`);
    star.append(icon("star"));
    star.addEventListener("click", async (e) => {
      e.stopPropagation();
      const on = !isFav(a.id);
      try {
        await send("favorite", { id: a.id, name: a.name, on });
        star.classList.toggle("on", on);
        toast(on ? `Pinned ${a.name} to the main screen` : `Unpinned ${a.name}`);
      } catch (err) { toast(err.message); }
    });
    wrap.append(launchTile(a), star);
    box.append(wrap);
  }
}

function launchTile(a) {
  return appTile(a, async () => {
    buzz();
    try {
      await send("launch", { id: a.id });
      closeSheet();
      toast(`Opening ${a.name || a.id}`);
    } catch (e) { toast(e.message); }
  });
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

/* ---------- extras: seek, shuffle/repeat, volume, banners, quick strips ---------- */

let volDragging = false;

function renderExtras(s) {
  const f = s.features || {};
  const p = s.playing;

  // feature-gated buttons in the extras row
  document.querySelectorAll("[data-feature]").forEach((b) => {
    b.hidden = s.status === "connected" ? f[b.dataset.feature] === false || (b.dataset.feature === "volume" && !f.volume) : b.dataset.feature === "volume";
  });

  // seek
  const bar = $("npbarwrap");
  bar.classList.toggle("seek", !!(f.seek && p && p.total));

  // shuffle / repeat
  const shuf = $("shufbtn"), rep = $("repbtn");
  shuf.hidden = !(f.shuffle && p && p.shuffle != null);
  rep.hidden = !(f.repeat && p && p.repeat != null);
  if (p) {
    shuf.classList.toggle("on", p.shuffle && p.shuffle !== "Off");
    rep.classList.toggle("on", p.repeat && p.repeat !== "Off");
    rep.querySelector("span").textContent = p.repeat === "Track" ? "Repeat 1" : "Repeat";
  }

  // volume: percentage between - and +, slider under it
  const slider = $("volslider");
  const hasVol = s.status === "connected" && f.volume && s.volume != null;
  slider.hidden = !hasVol;
  $("volpct").hidden = !hasVol;
  $("vollabel").hidden = !!hasVol;
  if (hasVol && !volDragging) {
    slider.value = s.volume;
    $("volpct").textContent = `${s.volume}%`;
  }

  // banners: sleep timer, casting
  const banners = [];
  if (s.sleep) {
    const text = s.sleep.mode === "end" ? "TV turns off when this ends" : `TV turns off in ${Math.max(1, Math.round((s.sleep.at - Date.now() / 1000) / 60))} min`;
    banners.push(banner("timer", text, "Cancel", () => fire("sleep", { mode: "cancel" })));
  }
  if (s.cast) banners.push(banner("cast", `Casting ${s.cast.url}`, "Stop", () => fire("cast_stop")));
  $("banners").replaceChildren(...banners);
  $("moretab").classList.toggle("alert-soft", !!(s.sleep || s.cast));

  // quick strips: favourite apps and scenes
  const favs = (s.favorites || []).map((a) => {
    const t = appTile(a, () => { buzz(); fire("launch", { id: a.id }); toast(`Opening ${a.name}`); });
    t.className = "fav";
    return t;
  });
  $("favs").replaceChildren(...favs);
  const scenes = (s.scenes || []).map((sc, i) => {
    const b = document.createElement("button");
    b.className = "scene";
    b.append(icon("bolt"), sc.name);
    b.addEventListener("click", () => { buzz(); fire("scene_run", { index: i }); toast(`Running ${sc.name}…`); });
    return b;
  });
  $("scenesrow").replaceChildren(...scenes);
  $("quick").hidden = !favs.length && !scenes.length;
}

function banner(ic, text, action, fn) {
  const el = document.createElement("div");
  el.className = "banner";
  const span = document.createElement("span");
  span.textContent = text;
  const b = document.createElement("button");
  b.textContent = action;
  b.addEventListener("click", fn);
  el.append(icon(ic), span, b);
  return el;
}
setInterval(() => state.sleep && state.sleep.mode === "timer" && renderExtras(state), 30000);

// Seek by tapping or dragging the progress bar.
(() => {
  const bar = $("npbarwrap");
  let dragging = false;
  const frac = (e) => {
    const r = bar.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const preview = (e) => {
    const p = state.playing;
    if (!p || !p.total) return;
    const pos = frac(e) * p.total;
    $("npbar").style.width = $("npknob").style.left = `${frac(e) * 100}%`;
    $("nppos").textContent = fmt(pos);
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
    state.playing.position = pos;
    state.playing.at = Date.now() / 1000;
    fire("seek", { position: Math.round(pos) });
  });
  bar.addEventListener("pointercancel", () => { dragging = false; });
})();

$("shufbtn").addEventListener("click", () => {
  const p = state.playing || {};
  fire("shuffle", { state: p.shuffle && p.shuffle !== "Off" ? "Off" : "Songs" });
});
$("repbtn").addEventListener("click", () => {
  const order = ["Off", "All", "Track"];
  const p = state.playing || {};
  fire("repeat", { state: order[(order.indexOf(p.repeat || "Off") + 1) % order.length] });
});

(() => {
  const slider = $("volslider");
  let t;
  slider.addEventListener("pointerdown", () => { volDragging = true; });
  slider.addEventListener("pointerup", () => { volDragging = false; });
  slider.addEventListener("input", () => {
    $("volpct").textContent = `${slider.value}%`;
    clearTimeout(t);
    t = setTimeout(() => fire("set_volume", { level: Number(slider.value) }), 120);
  });
  slider.addEventListener("change", () => { volDragging = false; fire("set_volume", { level: Number(slider.value) }); });
})();

/* ---------- device switcher (tap the TV name) ---------- */

$("devbtn").addEventListener("click", async () => {
  const box = $("devs");
  showSheet($("devsheet"));
  box.replaceChildren(h("p", {}, h("span", { class: "spin" }), "Looking for Apple TVs…"));
  let res;
  try { res = await api("scan"); } catch (e) { box.replaceChildren(h("p", { class: "err" }, e.message)); return; }
  const paired = res.devices.filter((d) => d.services.companion.paired);
  const rows = paired.map((d) => h("div", { class: "item" },
    h("span", {}, d.name, h("br"), h("small", {}, `${d.model} · ${d.address}`)),
    d.connected ? h("span", { class: "chip on" }, "in use")
      : res.locked ? h("small", {}, "fixed by TV_ID")
      : h("button", { class: "key", onclick: () => useDevice(d) }, "Switch")));
  box.replaceChildren(
    ...(rows.length ? rows : [h("p", {}, "No paired Apple TV found on the network.")]),
    h("button", { class: "linkish", onclick: () => { closeSheet(); openSetup(); } }, "Pair another Apple TV"));
});

/* ---------- More sheet: sleep, output, profiles, cast, scenes, touchpad ---------- */

const M = $("more");
const SLEEP_OPTIONS = [15, 30, 60, 90];

function openMore(opts = {}) {
  showSheet($("moresheet"));
  $("moretitle").textContent = "More";
  drawMore(opts);
}
$("moretab").addEventListener("click", () => openMore());

function sect(ic, title, ...kids) {
  return h("div", { class: "sect" }, h("h3", {}, icon(ic), title), ...kids);
}

function drawMore(opts = {}) {
  const f = state.features || {};
  const connected = state.status === "connected";
  const kids = [];

  // Sleep timer
  const sleepChips = h("div", { class: "chips" },
    ...SLEEP_OPTIONS.map((m) => h("button", { class: "chip", onclick: () => setSleep({ minutes: m }) }, `${m} min`)),
    h("button", { class: "chip" + (state.sleep && state.sleep.mode === "end" ? " on" : ""), onclick: () => setSleep({ mode: "end" }) }, "End of show"),
    state.sleep ? h("button", { class: "chip", onclick: () => setSleep({ mode: "cancel" }) }, "Off") : null);
  const sleepText = !state.sleep ? "Turn the Apple TV off after a while."
    : state.sleep.mode === "end" ? "On: turns off when the current show or movie ends."
    : `On: turns off in ${Math.max(1, Math.round((state.sleep.at - Date.now() / 1000) / 60))} min.`;
  kids.push(sect("timer", "Sleep timer", h("p", {}, sleepText), sleepChips));

  // Audio output
  const outBox = h("div", { class: "list" });
  kids.push(sect("speaker", "Audio output",
    h("p", {}, "Send the TV's sound to AirPlay speakers or HomePods."),
    outBox,
    h("button", { class: "key", disabled: !connected || f.outputs === false, onclick: () => loadOutputs(outBox) }, "Choose speakers…")));

  // Profiles
  const accBox = h("div", { class: "list" });
  kids.push(sect("user", "Profiles",
    accBox,
    h("button", { class: "key", disabled: !connected || f.accounts === false, onclick: () => loadAccounts(accBox) }, "Show profiles")));

  // Cast
  const url = h("input", { type: "url", placeholder: "https://…/video.mp4", value: opts.cast || "", autocomplete: "off" });
  kids.push(sect("cast", "Cast a link",
    h("p", {}, "Play a video or audio file or stream on the TV over AirPlay. The Apple TV must be able to reach the link."),
    url,
    h("div", { class: "row two" },
      h("button", { class: "key accent", disabled: !connected || f.cast === false, onclick: () => cast(url.value) }, "Cast"),
      h("button", { class: "key flat", disabled: !state.cast, onclick: () => fire("cast_stop") }, "Stop"))));

  // Scenes
  const scenes = state.scenes || [];
  kids.push(sect("bolt", "Scenes",
    h("p", {}, "One tap runs several steps, for example: power on, open an app, set the volume."),
    h("div", { class: "list" }, ...scenes.map((sc, i) => h("div", { class: "item" },
      h("span", {}, sc.name, h("br"), h("small", {}, `${sc.steps.length} step${sc.steps.length === 1 ? "" : "s"}`)),
      h("button", { class: "key", onclick: () => { fire("scene_run", { index: i }); toast(`Running ${sc.name}…`); } }, "Run"),
      h("button", { class: "key flat", onclick: () => editScene(i) }, "Edit")))),
    h("button", { class: "key", onclick: () => editScene(-1) }, "New scene")));

  // Touchpad
  const range = h("input", { type: "range", min: "24", max: "90", step: "2", value: String(STEP) });
  range.addEventListener("input", () => {
    STEP = Number(range.value);
    try { localStorage.setItem("padstep", String(STEP)); } catch { /* ignore */ }
  });
  kids.push(sect("pad", "Touchpad", h("p", {}, "How far to swipe for each step."), range,
    h("div", { class: "rangelabels" }, h("span", {}, "short swipes"), h("span", {}, "long swipes"))));

  M.replaceChildren(...kids);
  if (opts.cast) url.focus();
}

async function setSleep(body) {
  try {
    await send("sleep", body);
    drawMore();
    toast(body.mode === "cancel" ? "Sleep timer off" : body.mode === "end" ? "TV turns off when this ends" : `TV turns off in ${body.minutes} min`);
  } catch (e) { toast(e.message); }
}

async function loadOutputs(box) {
  box.replaceChildren(h("p", {}, h("span", { class: "spin" }), "Looking for speakers…"));
  let res;
  try { res = await send("outputs"); } catch (e) { box.replaceChildren(h("p", { class: "err" }, e.message)); return; }
  const all = [...res.current.map((d) => ({ ...d, on: true })), ...res.candidates.map((d) => ({ ...d, on: false }))];
  const boxes = all.map((d) => {
    const cb = h("input", { type: "checkbox" });
    cb.checked = d.on;
    cb.dataset.id = d.id;
    return [d, cb];
  });
  const rows = boxes.map(([d, cb]) => h("label", { class: "item" }, cb, h("span", {}, d.name, d.model ? h("small", {}, ` · ${d.model}`) : null)));
  const apply = async () => {
    const ids = boxes.filter(([, cb]) => cb.checked).map(([, cb]) => cb.dataset.id);
    try {
      await send("outputs_set", { ids: ids.length ? ids : [res.own] });
      toast("Audio output updated");
    } catch (e) { toast(e.message); }
  };
  box.replaceChildren(...rows,
    res.candidates.length ? null : h("p", {}, "No other AirPlay speakers found on the network."),
    h("div", { class: "row two" },
      h("button", { class: "key accent", onclick: apply }, "Apply"),
      h("button", { class: "key flat", onclick: () => send("outputs_set", { ids: [res.own] }).then(() => { toast("Sound back on the TV"); loadOutputs(box); }, (e) => toast(e.message)) }, "TV only")));
}

async function loadAccounts(box) {
  box.replaceChildren(h("p", {}, h("span", { class: "spin" }), "Loading profiles…"));
  let res;
  try { res = await send("accounts"); } catch (e) { box.replaceChildren(h("p", { class: "err" }, e.message)); return; }
  if (res.accounts.length < 2) {
    box.replaceChildren(h("p", {}, res.accounts.length ? `Only one profile (${res.accounts[0].name}) on this Apple TV.` : "No profiles found."));
    return;
  }
  box.replaceChildren(...res.accounts.map((a) => h("div", { class: "item" },
    h("span", {}, a.name),
    h("button", { class: "key", onclick: async () => {
      try { await send("account_switch", { id: a.id }); toast(`Switched to ${a.name}`); closeSheet(); } catch (e) { toast(e.message); }
    } }, "Switch to"))));
}

async function cast(url) {
  try {
    await send("cast", { url });
    toast("Casting…");
    closeSheet();
  } catch (e) { toast(e.message); }
}

/* scene editor */

const STEP_TYPES = {
  power_on: "Power on", power_off: "Power off", launch: "Open app", key: "Press button",
  wait: "Wait (seconds)", volume: "Set volume (%)", text: "Type text",
};
const KEY_NAMES = {
  select: "Select", menu: "Back", home: "Home", play_pause: "Play/Pause", up: "Up", down: "Down",
  left: "Left", right: "Right", next: "Next", previous: "Previous", skip_forward: "Skip forward",
  skip_backward: "Skip back", volume_up: "Volume up", volume_down: "Volume down", screensaver: "Screensaver",
  top_menu: "Top menu", control_center: "Control Center",
};

async function editScene(index) {
  const scenes = JSON.parse(JSON.stringify(state.scenes || []));
  const scene = index >= 0 ? scenes[index] : { name: "", steps: [{ type: "power_on" }] };
  if (!apps && state.status === "connected") {
    try { const res = await send("apps"); apps = res.apps; appIcons = !!res.icons; } catch { /* app steps need the list */ }
  }
  $("moretitle").textContent = index >= 0 ? "Edit scene" : "New scene";
  const name = h("input", { type: "text", placeholder: "Scene name, e.g. Movie night", value: scene.name, maxlength: "40" });
  const stepsBox = h("div", { class: "list" });

  const valueFor = (st) => {
    if (st.type === "launch") {
      const sel = h("select", {}, h("option", { value: "" }, "Choose app…"),
        ...(apps || []).map((a) => { const o = h("option", { value: a.id }, a.name); if (a.id === st.id) o.selected = true; return o; }));
      if (st.id && !(apps || []).some((a) => a.id === st.id)) sel.append(h("option", { value: st.id, selected: true }, st.name || st.id));
      sel.addEventListener("change", () => { st.id = sel.value; st.name = sel.selectedOptions[0].textContent; });
      return sel;
    }
    if (st.type === "key") {
      st.key = st.key || "select";
      const sel = h("select", {}, ...Object.entries(KEY_NAMES).map(([k, v]) => { const o = h("option", { value: k }, v); if (k === st.key) o.selected = true; return o; }));
      sel.addEventListener("change", () => { st.key = sel.value; });
      return sel;
    }
    if (st.type === "wait" || st.type === "volume") {
      const def = st.type === "wait" ? (st.seconds ?? 2) : (st.level ?? 30);
      const inp = h("input", { type: "number", min: "0", max: st.type === "wait" ? "60" : "100", step: st.type === "wait" ? "0.5" : "1", value: String(def), inputmode: "decimal" });
      const set = () => { st[st.type === "wait" ? "seconds" : "level"] = Number(inp.value); };
      set();
      inp.addEventListener("input", set);
      return inp;
    }
    if (st.type === "text") {
      const inp = h("input", { type: "text", value: st.text || "", placeholder: "Text" });
      inp.addEventListener("input", () => { st.text = inp.value; });
      return inp;
    }
    return h("span", {});
  };

  const draw = () => {
    stepsBox.replaceChildren(...scene.steps.map((st, i) => {
      const type = h("select", {}, ...Object.entries(STEP_TYPES).map(([k, v]) => { const o = h("option", { value: k }, v); if (k === st.type) o.selected = true; return o; }));
      type.addEventListener("change", () => { scene.steps[i] = { type: type.value }; draw(); });
      return h("div", { class: "step" }, type, valueFor(st),
        h("button", { class: "x", "aria-label": "Remove step", onclick: () => { scene.steps.splice(i, 1); draw(); } }, icon("x")));
    }));
  };
  draw();

  const save = async () => {
    scene.name = name.value.trim();
    if (!scene.name) return toast("Give the scene a name");
    if (index >= 0) scenes[index] = scene; else scenes.push(scene);
    try { await send("scenes_save", { scenes }); toast(`Saved ${scene.name}`); drawMore(); $("moretitle").textContent = "More"; } catch (e) { toast(e.message); }
  };
  const del = async () => {
    if (!confirm(`Delete ${scene.name}?`)) return;
    scenes.splice(index, 1);
    try { await send("scenes_save", { scenes }); drawMore(); $("moretitle").textContent = "More"; } catch (e) { toast(e.message); }
  };

  M.replaceChildren(
    h("div", { class: "sect" }, name, stepsBox,
      h("button", { class: "key flat", onclick: () => { scene.steps.push({ type: "wait", seconds: 2 }); draw(); } }, "Add step")),
    h("div", { class: "row two" },
      h("button", { class: "key accent", onclick: save }, "Save"),
      h("button", { class: "key flat", onclick: () => { drawMore(); $("moretitle").textContent = "More"; } }, "Cancel")),
    index >= 0 ? h("button", { class: "linkish", onclick: del }, "Delete scene") : null);
}

/* ---------- shared links (?cast=) and service worker ---------- */

(() => {
  const params = new URLSearchParams(location.search);
  const shared = params.get("cast");
  if (shared) {
    history.replaceState(null, "", "/");
    setTimeout(() => openMore({ cast: shared }), 300);
  }
})();

if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("/sw.js").catch(() => { /* optional */ });
}

connect();
