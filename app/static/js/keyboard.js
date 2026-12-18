// Type sheet: send text to the text field open on the TV, with recent searches and Paste.

import { $, h, local, toast } from "./dom.js";
import { fire, send } from "./connection.js";
import { state, subscribe } from "./store.js";
import { closeSheet, showSheet } from "./sheets.js";

const RECENT_KEY = "recentText";
const MAX_RECENT = 8;
const TYPE_DELAY = 220; // ms after the last keystroke before sending
const MAX_TEXT = 500;
let typeTimer;

function recentTexts() {
  try {
    return JSON.parse(local.get(RECENT_KEY)) || [];
  } catch {
    return [];
  }
}

function rememberText(t) {
  t = t.trim();
  if (t) local.set(RECENT_KEY, JSON.stringify([t, ...recentTexts().filter((x) => x !== t)].slice(0, MAX_RECENT)));
}

function setText(text) {
  clearTimeout(typeTimer); // a pending send would overwrite this text
  $("kbdinput").value = text;
  fire("text_set", { text });
}

function drawRecent() {
  $("kbdrecent").replaceChildren(
    ...recentTexts().map((t) =>
      h(
        "button",
        {
          class: "chip btn",
          onclick: () => {
            setText(t);
            $("kbdinput").focus();
          },
        },
        t,
      ),
    ),
  );
}

async function submit() {
  const input = $("kbdinput");
  clearTimeout(typeTimer);
  rememberText(input.value);
  try {
    await send("text_set", { text: input.value });
    closeSheet();
    fire("select");
  } catch (e) {
    toast(e.message);
  }
}

function render(s) {
  $("kbdtab").classList.toggle("alert", !!s.keyboard);
  $("kstate").textContent = s.keyboard ? "TV is waiting for text" : "No text field is selected on the TV.";
  $("kstate").classList.toggle("on", !!s.keyboard);
}

export function initKeyboard() {
  const input = $("kbdinput");
  $("kbdtab").addEventListener("click", async () => {
    showSheet($("kbdsheet"));
    drawRecent();
    input.value = "";
    input.focus();
    if (state.keyboard) {
      try {
        input.value = (await send("text_get")).text || "";
      } catch {
        /* not focused */
      }
    }
  });
  input.addEventListener("input", () => {
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => fire("text_set", { text: input.value }), TYPE_DELAY);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    submit();
  });
  $("kbdsend").addEventListener("click", submit);
  $("kbdclear").addEventListener("click", () => {
    clearTimeout(typeTimer);
    input.value = "";
    fire("text_clear");
    input.focus();
  });
  if (navigator.clipboard?.readText && window.isSecureContext) {
    $("kbdpaste").hidden = false;
    $("kbdpaste").addEventListener("click", async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (t) setText(t.slice(0, MAX_TEXT));
      } catch {
        toast("Clipboard not available");
      }
    });
  }
  subscribe(render);
}
