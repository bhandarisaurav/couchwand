// More sheet: sleep timer, audio output, profiles, cast a link, scenes, touchpad step.

import { $, fill, h, icon, spinner, toast } from "./dom.js";
import { fire, send } from "./connection.js";
import { connected, state } from "./store.js";
import { closeSheet, showSheet } from "./sheets.js";
import { runScene, sleepMinutesLeft } from "./controls.js";
import { editScene } from "./scenes.js";
import { getStep, setStep } from "./touchpad.js";

const SLEEP_OPTIONS = [15, 30, 60, 90];
const box = () => $("more");

const section = (ic, title, ...kids) => h("div", { class: "sect" }, h("h3", {}, icon(ic), title), ...kids);
const failed = (where, e) => where.replaceChildren(h("p", { class: "err" }, e.message));

export function openMore(opts = {}) {
  showSheet($("moresheet"));
  drawMore(opts);
}

function drawMore(opts = {}) {
  $("moretitle").textContent = "More";
  const url = h("input", {
    type: "url",
    placeholder: "https://…/video.mp4",
    value: opts.cast || "",
    autocomplete: "off",
  });
  box().replaceChildren(
    sleepSection(),
    outputSection(),
    profileSection(),
    castSection(url),
    scenesSection(),
    touchpadSection(),
  );
  if (opts.cast) url.focus();
}

function sleepSection() {
  const sleep = state.sleep;
  const text = !sleep
    ? "Turn the Apple TV off after a while."
    : sleep.mode === "end"
      ? "On: turns off when the current show or movie ends."
      : `On: turns off in ${sleepMinutesLeft(sleep)} min.`;
  return section(
    "timer",
    "Sleep timer",
    h("p", {}, text),
    h(
      "div",
      { class: "chips" },
      ...SLEEP_OPTIONS.map((m) => h("button", { class: "chip", onclick: () => setSleep({ minutes: m }) }, `${m} min`)),
      h(
        "button",
        { class: "chip" + (sleep?.mode === "end" ? " on" : ""), onclick: () => setSleep({ mode: "end" }) },
        "End of show",
      ),
      sleep ? h("button", { class: "chip", onclick: () => setSleep({ mode: "cancel" }) }, "Off") : null,
    ),
  );
}

async function setSleep(body) {
  try {
    await send("sleep", body);
    drawMore();
    toast(
      body.mode === "cancel"
        ? "Sleep timer off"
        : body.mode === "end"
          ? "TV turns off when this ends"
          : `TV turns off in ${body.minutes} min`,
    );
  } catch (e) {
    toast(e.message);
  }
}

const unavailable = (feature) => !connected() || (state.features || {})[feature] === false;

function outputSection() {
  const list = h("div", { class: "list" });
  return section(
    "speaker",
    "Audio output",
    h("p", {}, "Send the TV's sound to AirPlay speakers or HomePods."),
    list,
    h(
      "button",
      { class: "key", disabled: unavailable("outputs"), onclick: () => loadOutputs(list) },
      "Choose speakers…",
    ),
  );
}

async function loadOutputs(list) {
  list.replaceChildren(spinner("Looking for speakers…"));
  let res;
  try {
    res = await send("outputs");
  } catch (e) {
    return failed(list, e);
  }
  const devices = [
    ...res.current.map((d) => ({ ...d, on: true })),
    ...res.candidates.map((d) => ({ ...d, on: false })),
  ];
  const boxes = devices.map((d) => {
    const cb = h("input", { type: "checkbox" });
    cb.checked = d.on;
    return [d, cb];
  });
  const apply = async () => {
    const ids = boxes.filter(([, cb]) => cb.checked).map(([d]) => d.id);
    try {
      await send("outputs_set", { ids: ids.length ? ids : [res.own] });
      toast("Audio output updated");
    } catch (e) {
      toast(e.message);
    }
  };
  const tvOnly = async () => {
    try {
      await send("outputs_set", { ids: [res.own] });
      toast("Sound back on the TV");
      loadOutputs(list);
    } catch (e) {
      toast(e.message);
    }
  };
  fill(
    list,
    ...boxes.map(([d, cb]) =>
      h("label", { class: "item" }, cb, h("span", {}, d.name, d.model ? h("small", {}, ` · ${d.model}`) : null)),
    ),
    res.candidates.length ? null : h("p", {}, "No other AirPlay speakers found on the network."),
    h(
      "div",
      { class: "row two" },
      h("button", { class: "key accent", onclick: apply }, "Apply"),
      h("button", { class: "key flat", onclick: tvOnly }, "TV only"),
    ),
  );
}

function profileSection() {
  const list = h("div", { class: "list" });
  return section(
    "user",
    "Profiles",
    list,
    h(
      "button",
      { class: "key", disabled: unavailable("accounts"), onclick: () => loadProfiles(list) },
      "Show profiles",
    ),
  );
}

async function loadProfiles(list) {
  list.replaceChildren(spinner("Loading profiles…"));
  let res;
  try {
    res = await send("accounts");
  } catch (e) {
    return failed(list, e);
  }
  const accounts = res.accounts;
  if (accounts.length < 2) {
    list.replaceChildren(
      h("p", {}, accounts.length ? `Only one profile (${accounts[0].name}) on this Apple TV.` : "No profiles found."),
    );
    return;
  }
  list.replaceChildren(
    ...accounts.map((a) =>
      h(
        "div",
        { class: "item" },
        h("span", {}, a.name),
        h(
          "button",
          {
            class: "key",
            onclick: async () => {
              try {
                await send("account_switch", { id: a.id });
                toast(`Switched to ${a.name}`);
                closeSheet();
              } catch (e) {
                toast(e.message);
              }
            },
          },
          "Switch to",
        ),
      ),
    ),
  );
}

function castSection(url) {
  const cast = async () => {
    try {
      await send("cast", { url: url.value });
      toast("Casting…");
      closeSheet();
    } catch (e) {
      toast(e.message);
    }
  };
  return section(
    "cast",
    "Cast a link",
    h(
      "p",
      {},
      "Play a video or audio file or stream on the TV over AirPlay. The Apple TV must be able to reach the link.",
    ),
    url,
    h(
      "div",
      { class: "row two" },
      h("button", { class: "key accent", disabled: unavailable("cast"), onclick: cast }, "Cast"),
      h("button", { class: "key flat", disabled: !state.cast, onclick: () => fire("cast_stop") }, "Stop"),
    ),
  );
}

function scenesSection() {
  const edit = (i) => editScene(box(), i, () => drawMore());
  return section(
    "bolt",
    "Scenes",
    h("p", {}, "One tap runs several steps, for example: power on, open an app, set the volume."),
    h(
      "div",
      { class: "list" },
      ...(state.scenes || []).map((sc, i) =>
        h(
          "div",
          { class: "item" },
          h("span", {}, sc.name, h("br"), h("small", {}, `${sc.steps.length} step${sc.steps.length === 1 ? "" : "s"}`)),
          h("button", { class: "key", onclick: () => runScene(sc, i) }, "Run"),
          h("button", { class: "key flat", onclick: () => edit(i) }, "Edit"),
        ),
      ),
    ),
    h("button", { class: "key", onclick: () => edit(-1) }, "New scene"),
  );
}

function touchpadSection() {
  const range = h("input", { type: "range", min: "24", max: "90", step: "2", value: String(getStep()) });
  range.addEventListener("input", () => setStep(Number(range.value)));
  return section(
    "pad",
    "Touchpad",
    h("p", {}, "How far to swipe for each step."),
    range,
    h("div", { class: "rangelabels" }, h("span", {}, "short swipes"), h("span", {}, "long swipes")),
  );
}

export function initMore() {
  $("moretab").addEventListener("click", () => openMore());
}
