// WebSocket to the server (commands and state) and the JSON setup API.

import { toast } from "./dom.js";
import { setState, state } from "./store.js";

let ws = null;
let nextId = 1;
const pending = new Map(); // rid -> { resolve, reject }
const handlers = { toast: (msg) => toast(msg.text), state: (msg) => setState(msg) };

export function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "result") return settle(msg);
    handlers[msg.type]?.(msg);
  };
  ws.onclose = (ev) => {
    for (const p of pending.values()) p.reject(new Error("Disconnected"));
    pending.clear();
    setState({ ...state, status: "server" });
    setTimeout(connect, ev.code === 1006 && !navigator.onLine ? 3000 : 1500);
  };
}

function settle(msg) {
  const p = pending.get(msg.rid);
  if (!p) return;
  pending.delete(msg.rid);
  msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error));
}

// Send a command and wait for its result.
export function send(cmd, extra = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    toast("Not connected to the server");
    return Promise.reject(new Error("offline"));
  }
  const rid = nextId++;
  ws.send(JSON.stringify({ ...extra, cmd, rid }));
  return new Promise((resolve, reject) => pending.set(rid, { resolve, reject }));
}

// Send a command and only report failures.
export function fire(cmd, extra) {
  send(cmd, extra).catch((e) => e.message !== "offline" && toast(e.message));
}

// POST /api/setup/<path>.
export async function api(path, body = {}) {
  const r = await fetch(`/api/setup/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  let data = {};
  try {
    data = await r.json();
  } catch {
    /* empty body */
  }
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
