// Theme: follow the system, or force light or dark; each browser remembers its choice.

import { $, local, toast } from "./dom.js";

const THEMES = ["system", "light", "dark"];
const THEME_ICON = { system: "auto", light: "sun", dark: "moon" };
const systemDark = matchMedia("(prefers-color-scheme: dark)");

const getTheme = () => (THEMES.includes(local.get("theme")) ? local.get("theme") : "system");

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

export function initTheme() {
  $("themebtn").addEventListener("click", () => {
    const next = THEMES[(THEMES.indexOf(getTheme()) + 1) % THEMES.length];
    local.set("theme", next);
    applyTheme(next);
    toast(`Theme: ${next}`);
  });
  systemDark.addEventListener("change", () => applyTheme(getTheme()));
  applyTheme(getTheme());
}
