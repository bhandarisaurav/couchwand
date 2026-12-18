// Apps sheet: filter, launch, pin to the main screen. Also the app tile used elsewhere.

import { $, buzz, h, icon, toast } from "./dom.js";
import { send } from "./connection.js";
import { state } from "./store.js";
import { closeSheet, showSheet } from "./sheets.js";

const RECENT_SHOWN = 4;
let apps = null; // [{ id, name }] once loaded
let appIcons = false;

export const appList = () => apps || [];

// Load the installed apps once; later calls reuse the list.
export async function loadApps() {
  if (apps) return apps;
  const res = await send("apps");
  apps = res.apps;
  appIcons = !!res.icons;
  return apps;
}

const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

// A tile with the App Store icon, or a coloured letter when there is none.
export function appTile(a, onclick) {
  const name = a.name || a.id;
  const ico = h(
    "div",
    { class: "ico" },
    name
      .replace(/[^\p{L}\p{N}]/gu, "")
      .charAt(0)
      .toUpperCase() || "•",
  );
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
  return h("button", { class: "appbtn", onclick }, ico, h("span", {}, name));
}

const isFav = (id) => (state.favorites || []).some((f) => f.id === id);

const launchTile = (a) =>
  appTile(a, async () => {
    buzz();
    try {
      await send("launch", { id: a.id });
      closeSheet();
      toast(`Opening ${a.name || a.id}`);
    } catch (e) {
      toast(e.message);
    }
  });

function starButton(a) {
  const star = h(
    "button",
    { class: "appstar" + (isFav(a.id) ? " on" : ""), "aria-label": `${isFav(a.id) ? "Unpin" : "Pin"} ${a.name}` },
    icon("star"),
  );
  star.addEventListener("click", async (e) => {
    e.stopPropagation();
    const on = !isFav(a.id);
    try {
      await send("favorite", { id: a.id, name: a.name, on });
      star.classList.toggle("on", on);
      toast(on ? `Pinned ${a.name} to the main screen` : `Unpinned ${a.name}`);
    } catch (err) {
      toast(err.message);
    }
  });
  return star;
}

function drawApps() {
  const q = $("appfilter").value.trim().toLowerCase();
  const kids = [];
  if (apps && !q) {
    const byId = new Map(apps.map((a) => [a.id, a]));
    const recent = (state.recents || [])
      .map((id) => byId.get(id))
      .filter(Boolean)
      .slice(0, RECENT_SHOWN);
    if (recent.length) {
      kids.push(
        h("div", { class: "apphead" }, "Recent"),
        ...recent.map(launchTile),
        h("div", { class: "apphead" }, "All apps"),
      );
    }
  }
  const list = appList().filter(
    (a) => !q || (a.name || "").toLowerCase().includes(q) || a.id.toLowerCase().includes(q),
  );
  if (!list.length) kids.push(h("p", { class: "muted" }, apps ? "No apps match." : "Loading…"));
  for (const a of list) kids.push(h("div", { class: "appwrap" }, launchTile(a), starButton(a)));
  $("apps").replaceChildren(...kids);
}

export function initApps() {
  $("appstab").addEventListener("click", async () => {
    showSheet($("appsheet"));
    drawApps();
    if (apps) return;
    try {
      await loadApps();
    } catch (e) {
      $("apps").replaceChildren(h("p", { class: "muted" }, `Could not load apps: ${e.message}`));
      return;
    }
    drawApps();
  });
  $("appfilter").addEventListener("input", drawApps);
}
