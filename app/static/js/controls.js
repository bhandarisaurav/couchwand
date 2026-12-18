// Main screen extras: feature-gated buttons, volume, sleep/cast banners, pinned apps, scenes.

import { $, buzz, h, icon, toast } from "./dom.js";
import { fire } from "./connection.js";
import { state, subscribe } from "./store.js";
import { appTile } from "./apps.js";

const VOLUME_DELAY = 120; // ms between slider moves sent to the TV
let volDragging = false;

export const sleepMinutesLeft = (sleep) => Math.max(1, Math.round((sleep.at - Date.now() / 1000) / 60));

const banner = (ic, text, action, onclick) =>
  h("div", { class: "banner" }, icon(ic), h("span", {}, text), h("button", { onclick }, action));

function render(s) {
  const f = s.features || {};
  const connected = s.status === "connected";

  // Buttons the TV may not support right now are hidden, not broken.
  document.querySelectorAll("[data-feature]").forEach((b) => {
    b.hidden = connected
      ? f[b.dataset.feature] === false || (b.dataset.feature === "volume" && !f.volume)
      : b.dataset.feature === "volume";
  });

  // Volume: percentage between - and +, slider under it.
  const hasVol = connected && f.volume && s.volume != null;
  $("volslider").hidden = $("volpct").hidden = !hasVol;
  $("vollabel").hidden = !!hasVol;
  if (hasVol && !volDragging) {
    $("volslider").value = s.volume;
    $("volpct").textContent = `${s.volume}%`;
  }

  const banners = [];
  if (s.sleep) {
    const text =
      s.sleep.mode === "end" ? "TV turns off when this ends" : `TV turns off in ${sleepMinutesLeft(s.sleep)} min`;
    banners.push(banner("timer", text, "Cancel", () => fire("sleep", { mode: "cancel" })));
  }
  if (s.cast) banners.push(banner("cast", `Casting ${s.cast.url}`, "Stop", () => fire("cast_stop")));
  $("banners").replaceChildren(...banners);
  $("moretab").classList.toggle("alert-soft", !!(s.sleep || s.cast));

  const favs = (s.favorites || []).map((a) => {
    const t = appTile(a, () => {
      buzz();
      fire("launch", { id: a.id });
      toast(`Opening ${a.name}`);
    });
    t.className = "fav";
    return t;
  });
  $("favs").replaceChildren(...favs);
  const scenes = (s.scenes || []).map((sc, i) =>
    h(
      "button",
      {
        class: "scene",
        onclick: () => runScene(sc, i),
      },
      icon("bolt"),
      sc.name,
    ),
  );
  $("scenesrow").replaceChildren(...scenes);
  $("quick").hidden = !favs.length && !scenes.length;
}

export function runScene(scene, index) {
  buzz();
  fire("scene_run", { index });
  toast(`Running ${scene.name}…`);
}

export function initControls() {
  const slider = $("volslider");
  let timer;
  slider.addEventListener("pointerdown", () => {
    volDragging = true;
  });
  slider.addEventListener("pointerup", () => {
    volDragging = false;
  });
  slider.addEventListener("input", () => {
    $("volpct").textContent = `${slider.value}%`;
    clearTimeout(timer);
    timer = setTimeout(() => fire("set_volume", { level: Number(slider.value) }), VOLUME_DELAY);
  });
  slider.addEventListener("change", () => {
    volDragging = false;
    fire("set_volume", { level: Number(slider.value) });
  });
  // Keep the sleep countdown banner current.
  setInterval(() => state.sleep?.mode === "timer" && render(state), 30000);
  subscribe(render);
}
