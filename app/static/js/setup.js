// Setup sheet (find, pair with a PIN, choose, forget) and the TV switcher in the header.

import { $, fill, h, icon, spinner, toast } from "./dom.js";
import { api } from "./connection.js";
import { subscribe } from "./store.js";
import { closeSheet, showSheet, whenClosed } from "./sheets.js";

const PROTO = { companion: "Remote", airplay: "Now playing" };
const PIN_LENGTH = 4;
let pairing = null; // { session, d, protocol, busy }
let scanHost = ""; // address typed under "Not listed?"
let autoOpened = false;

const view = () => $("setup");
const show = (...kids) => fill(view(), ...kids);
const title = (text) => {
  $("setuptitle").textContent = text;
};
const button = (cls, label, onclick, attrs = {}) => h("button", { class: cls, onclick, ...attrs }, label);

export function openSetup() {
  showSheet($("setupsheet"));
  if (!pairing) scanView();
}

function cancelPairing() {
  const p = pairing;
  pairing = null;
  if (p?.session) api("cancel", { session: p.session }).catch(() => {});
}

async function scanView(host = scanHost) {
  scanHost = host;
  title("Setup");
  show(spinner(host ? `Looking for ${host}…` : "Looking for Apple TVs on your network…"));
  try {
    drawDevices(await api("scan", host ? { host } : {}));
  } catch (e) {
    show(
      h("p", { class: "err" }, `Search failed: ${e.message}`),
      hostForm(),
      button("linkish", "Search the network again", () => scanView("")),
    );
  }
}

function hostForm() {
  const inp = h("input", {
    type: "text",
    inputmode: "decimal",
    placeholder: "IP address, e.g. 192.168.1.20",
    value: scanHost,
    autocomplete: "off",
  });
  const go = () => scanView(inp.value.trim());
  inp.addEventListener("keydown", (e) => e.key === "Enter" && go());
  return h(
    "div",
    {},
    h("p", {}, "Not listed? Search one address directly:"),
    h("div", { class: "inline", style: "margin-top:8px" }, inp, button("key", "Search", go)),
  );
}

function deviceCard(d, locked) {
  const s = d.services;
  const chips = h(
    "div",
    { class: "chips" },
    ...Object.keys(PROTO)
      .filter((k) => s[k].available)
      .map((k) =>
        h(
          "span",
          { class: "chip" + (s[k].paired ? " yes" : "") },
          s[k].paired ? icon("check") : null,
          PROTO[k] + (s[k].paired ? "" : ": not paired"),
        ),
      ),
    d.connected ? h("span", { class: "chip on" }, "in use") : null,
  );
  const btns = s.companion.paired
    ? [
        s.airplay.available && !s.airplay.paired
          ? button("key accent", "Pair now playing", () => startPair(d, "airplay"))
          : null,
        !d.connected && !locked ? button("key", "Use this TV", () => useDevice(d)) : null,
        button("key flat", "Re-pair", () => startPair(d, "companion")),
        button("key flat", "Forget", () => forget(d)),
      ]
    : [button("key accent", "Pair", () => startPair(d, "companion"))];
  return h(
    "div",
    { class: "dev" + (d.connected ? " current" : "") },
    h("div", {}, h("div", { class: "dname" }, d.name), h("div", { class: "dmeta" }, `${d.model} · ${d.address}`)),
    chips,
    h("div", { class: "btns" }, ...btns),
  );
}

function drawDevices({ devices, locked }) {
  show(
    ...(devices.length
      ? [
          h(
            "p",
            {},
            "Pair Remote to control the TV. Also pair Now playing to see what is on, with progress and artwork.",
          ),
        ]
      : [
          h("p", { class: "lead" }, "No Apple TV found."),
          h(
            "p",
            {},
            "Check that it is switched on and on the same network as this server, and that the container uses host networking.",
          ),
        ]),
    ...devices.map((d) => deviceCard(d, locked)),
    locked ? h("p", {}, "TV_ID is set on the server, so the TV in use is chosen there.") : null,
    hostForm(),
    button("linkish", "Search again", () => scanView(scanHost)),
  );
}

// Progress dots: step 1 remote, step 2 now playing.
const steps = (protocol) =>
  h("div", { class: "steps" }, h("i", { class: "done" }), h("i", { class: protocol === "airplay" ? "done" : "" }));
const cancelBtn = () =>
  button("key flat", "Cancel", () => {
    cancelPairing();
    scanView();
  });

async function startPair(d, protocol) {
  cancelPairing();
  title(`Pair ${d.name}`);
  show(steps(protocol), spinner("Asking the TV for a PIN…"));
  let res;
  try {
    res = await api("pair", { id: d.id, protocol, host: scanHost || undefined });
  } catch (e) {
    return pairError(d, protocol, e);
  }
  if (res.mode === "not_needed") return afterPair(d, protocol);
  pairing = { session: res.session, d, protocol, busy: false };

  if (res.mode === "show_pin") {
    show(
      steps(protocol),
      h("p", { class: "lead" }, `Enter this PIN on ${d.name}:`),
      h("div", { class: "bigpin" }, res.pin),
      button("key accent", "I've entered it", () => submitPin(null)),
      cancelBtn(),
    );
    return;
  }
  const inp = h("input", {
    class: "pinbox",
    type: "text",
    inputmode: "numeric",
    pattern: "[0-9]*",
    maxlength: "8",
    autocomplete: "one-time-code",
    placeholder: "····",
  });
  const go = () => submitPin(inp.value);
  inp.addEventListener("keydown", (e) => e.key === "Enter" && go());
  inp.addEventListener("input", () => {
    inp.value = inp.value.replace(/\D/g, "");
    if (inp.value.length === PIN_LENGTH) go();
  });
  show(
    steps(protocol),
    h("p", { class: "lead" }, `Pairing ${protocol === "companion" ? "the remote" : "now playing"} with ${d.name}.`),
    h("p", {}, "Type the PIN shown on the TV."),
    inp,
    button("key accent", "Pair", go),
    cancelBtn(),
  );
  inp.focus();
}

async function submitPin(pin) {
  if (!pairing || pairing.busy) return;
  pairing.busy = true;
  const { d, protocol, session } = pairing;
  view()
    .querySelectorAll("button, input")
    .forEach((el) => (el.disabled = true));
  try {
    await api("pin", { session, pin });
  } catch (e) {
    return pairError(d, protocol, e);
  } finally {
    pairing = null; // the server ends the session either way
  }
  afterPair(d, protocol);
}

function pairError(d, protocol, e) {
  show(
    steps(protocol),
    h("p", { class: "err" }, e.message),
    h("p", {}, "Retrying shows a new PIN on the TV."),
    button("key accent", "Try again", () => startPair(d, protocol)),
    button("key flat", "Back", () => scanView()),
  );
}

function afterPair(d, protocol) {
  if (protocol === "companion" && d.services.airplay.available && !d.services.airplay.paired) {
    show(
      steps("airplay"),
      h("p", { class: "lead" }, "Remote paired."),
      h(
        "p",
        {},
        "Next, pair Now playing so the remote can show titles, progress and artwork. The TV shows a second PIN.",
      ),
      button("key accent", "Pair now playing", () => startPair(d, "airplay")),
      button("key flat", "Skip for now", finishSetup),
    );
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
  } catch (e) {
    toast(e.message);
  }
}

async function forget(d) {
  if (!confirm(`Forget ${d.name}? You will need to pair it again.`)) return;
  try {
    await api("forget", { id: d.id });
    toast(`Forgot ${d.name}`);
    scanView();
  } catch (e) {
    toast(e.message);
  }
}

// Tap the TV's name in the header: switch between paired TVs.
async function openSwitcher() {
  const box = $("devs");
  showSheet($("devsheet"));
  box.replaceChildren(spinner("Looking for Apple TVs…"));
  let res;
  try {
    res = await api("scan");
  } catch (e) {
    box.replaceChildren(h("p", { class: "err" }, e.message));
    return;
  }
  const rows = res.devices
    .filter((d) => d.services.companion.paired)
    .map((d) =>
      h(
        "div",
        { class: "item" },
        h("span", {}, d.name, h("br"), h("small", {}, `${d.model} · ${d.address}`)),
        d.connected
          ? h("span", { class: "chip on" }, "in use")
          : res.locked
            ? h("small", {}, "fixed by TV_ID")
            : button("key", "Switch", () => useDevice(d)),
      ),
    );
  box.replaceChildren(
    ...(rows.length ? rows : [h("p", {}, "No paired Apple TV found on the network.")]),
    button("linkish", "Pair another Apple TV", () => {
      closeSheet();
      openSetup();
    }),
  );
}

export function initSetup() {
  $("setupbtn").addEventListener("click", openSetup);
  $("devbtn").addEventListener("click", openSwitcher);
  whenClosed("setupsheet", cancelPairing);
  // First run: open setup by itself.
  subscribe((s) => {
    if (s.status === "setup" && !autoOpened) {
      autoOpened = true;
      openSetup();
    }
  });
}
