// Bottom sheets: one open at a time, closed by the scrim or a [data-close] button.

import { $ } from "./dom.js";

let openSheet = null;
const onClose = {};   // sheet id -> callback

export function showSheet(el) {
  openSheet = el;
  $("scrim").hidden = false;
  el.hidden = false;
}

export function closeSheet() {
  if (!openSheet) return;
  onClose[openSheet.id]?.();
  openSheet.hidden = true;
  $("scrim").hidden = true;
  openSheet = null;
  document.activeElement?.blur();
}

export function whenClosed(id, fn) {
  onClose[id] = fn;
}

export function initSheets() {
  $("scrim").addEventListener("click", closeSheet);
  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeSheet));
}
