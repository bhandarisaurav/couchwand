// Couchwand web remote: wires the modules together and connects to the server.

import { $ } from "./dom.js";
import { connect } from "./connection.js";
import { subscribe } from "./store.js";
import { initSheets } from "./sheets.js";
import { initTheme } from "./theme.js";
import { initKeys } from "./keys.js";
import { initTouchpad } from "./touchpad.js";
import { initKeyboard } from "./keyboard.js";
import { initApps } from "./apps.js";
import { initNowPlaying } from "./nowplaying.js";
import { initControls } from "./controls.js";
import { initSetup } from "./setup.js";
import { initMore, openMore } from "./more.js";

const STATUS = {
  connected: ["ok", "Connected"],
  searching: ["busy", "Looking for Apple TV…"],
  starting: ["busy", "Starting…"],
  error: ["bad", "Not connected"],
  server: ["bad", "Server unreachable"],
  setup: ["bad", "Not paired yet: tap the gear"],
};

// Header: connection dot and text, TV name, power state, version.
function renderHeader(s) {
  const [cls, label] = STATUS[s.status] || ["bad", s.status];
  $("dot").className = "dot " + cls;
  $("status").textContent = s.status === "error" && s.error ? s.error : label;
  $("status").title = s.error || "";
  $("name").textContent = s.name || "Apple TV";
  if (s.version) $("version").textContent = `Couchwand ${s.version}`;
  document.body.classList.toggle("offline", s.status !== "connected");
  document.querySelector(".power").classList.toggle("on", s.power === "On");
}

// Links shared to the installed app (Android share sheet) arrive as /?cast=<url>.
function openSharedLink() {
  const shared = new URLSearchParams(location.search).get("cast");
  if (!shared) return;
  history.replaceState(null, "", "/");
  setTimeout(() => openMore({ cast: shared }), 300);
}

initSheets();
initTheme();
initKeys();
initTouchpad();
initKeyboard();
initApps();
initNowPlaying();
initControls();
initSetup();
initMore();
subscribe(renderHeader);
openSharedLink();
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("/sw.js").catch(() => {
    /* optional */
  });
}
connect();
