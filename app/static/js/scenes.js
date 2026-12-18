// Scene editor, shown inside the More sheet.

import { $, fill, h, icon, toast } from "./dom.js";
import { send } from "./connection.js";
import { connected, state } from "./store.js";
import { appList, loadApps } from "./apps.js";

const STEP_TYPES = {
  power_on: "Power on",
  power_off: "Power off",
  launch: "Open app",
  key: "Press button",
  wait: "Wait (seconds)",
  volume: "Set volume (%)",
  text: "Type text",
};
const KEY_NAMES = {
  select: "Select",
  menu: "Back",
  home: "Home",
  play_pause: "Play/Pause",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  next: "Next",
  previous: "Previous",
  skip_forward: "Skip forward",
  skip_backward: "Skip back",
  volume_up: "Volume up",
  volume_down: "Volume down",
  screensaver: "Screensaver",
  top_menu: "Top menu",
  control_center: "Control Center",
};

function select(options, current, onchange) {
  const sel = h(
    "select",
    {},
    ...options.map(([value, label]) => {
      const o = h("option", { value }, label);
      o.selected = value === current;
      return o;
    }),
  );
  sel.addEventListener("change", () => onchange(sel));
  return sel;
}

function numberInput(st, field, max, step, fallback) {
  st[field] = st[field] ?? fallback;
  const inp = h("input", { type: "number", min: "0", max, step, value: String(st[field]), inputmode: "decimal" });
  inp.addEventListener("input", () => {
    st[field] = Number(inp.value);
  });
  return inp;
}

// The input next to a step's type, which edits the step in place.
const STEP_INPUTS = {
  launch(st) {
    const apps = appList();
    const options = [["", "Choose app…"], ...apps.map((a) => [a.id, a.name])];
    if (st.id && !apps.some((a) => a.id === st.id)) options.push([st.id, st.name || st.id]);
    return select(options, st.id || "", (sel) => {
      st.id = sel.value;
      st.name = sel.selectedOptions[0].textContent;
    });
  },
  key(st) {
    st.key = st.key || "select";
    return select(Object.entries(KEY_NAMES), st.key, (sel) => {
      st.key = sel.value;
    });
  },
  wait: (st) => numberInput(st, "seconds", "60", "0.5", 2),
  volume: (st) => numberInput(st, "level", "100", "1", 30),
  text(st) {
    const inp = h("input", { type: "text", value: st.text || "", placeholder: "Text" });
    inp.addEventListener("input", () => {
      st.text = inp.value;
    });
    return inp;
  },
};

// Edit scene `index` (-1 for a new one) in `box`; calls done() after save, delete or cancel.
export async function editScene(box, index, done) {
  const scenes = structuredClone(state.scenes || []);
  const scene = index >= 0 ? scenes[index] : { name: "", steps: [{ type: "power_on" }] };
  if (connected())
    await loadApps().catch(() => {
      /* app steps then offer saved apps only */
    });
  $("moretitle").textContent = index >= 0 ? "Edit scene" : "New scene";

  const name = h("input", {
    type: "text",
    placeholder: "Scene name, e.g. Movie night",
    value: scene.name,
    maxlength: "40",
  });
  const stepsBox = h("div", { class: "list" });
  const draw = () =>
    stepsBox.replaceChildren(
      ...scene.steps.map((st, i) =>
        h(
          "div",
          { class: "step" },
          select(Object.entries(STEP_TYPES), st.type, (sel) => {
            scene.steps[i] = { type: sel.value };
            draw();
          }),
          STEP_INPUTS[st.type]?.(st) || h("span", {}),
          h(
            "button",
            {
              class: "x",
              "aria-label": "Remove step",
              onclick: () => {
                scene.steps.splice(i, 1);
                draw();
              },
            },
            icon("x"),
          ),
        ),
      ),
    );
  draw();

  const saveAll = async (message) => {
    try {
      await send("scenes_save", { scenes });
      if (message) toast(message);
      done();
    } catch (e) {
      toast(e.message);
    }
  };
  const save = () => {
    scene.name = name.value.trim();
    if (!scene.name) return toast("Give the scene a name");
    if (index >= 0) scenes[index] = scene;
    else scenes.push(scene);
    saveAll(`Saved ${scene.name}`);
  };
  const del = () => {
    if (!confirm(`Delete ${scene.name}?`)) return;
    scenes.splice(index, 1);
    saveAll();
  };

  fill(
    box,
    h(
      "div",
      { class: "sect" },
      name,
      stepsBox,
      h(
        "button",
        {
          class: "key flat",
          onclick: () => {
            scene.steps.push({ type: "wait", seconds: 2 });
            draw();
          },
        },
        "Add step",
      ),
    ),
    h(
      "div",
      { class: "row two" },
      h("button", { class: "key accent", onclick: save }, "Save"),
      h("button", { class: "key flat", onclick: done }, "Cancel"),
    ),
    index >= 0 ? h("button", { class: "linkish", onclick: del }, "Delete scene") : null,
  );
}
