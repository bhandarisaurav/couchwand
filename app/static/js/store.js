// The latest state pushed by the server, and who wants to hear about changes.

export let state = { status: "starting" };
const listeners = [];

export function subscribe(fn) {
  listeners.push(fn);
}

export function setState(next) {
  state = next;
  for (const fn of listeners) fn(state);
}

export const connected = () => state.status === "connected";
