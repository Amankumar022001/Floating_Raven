import test from "node:test";
import assert from "node:assert/strict";
import { bindChatTab } from "../services/drag_tab.mjs";

function setup(t, saved) {
  const values = new Map();
  const observed = new Set();
  const captures = [];
  const toggled = t.mock.fn();
  const browser = Object.assign(new EventTarget(), {
    innerWidth: 1000, innerHeight: 800, matchMedia: () => ({ get matches() { return browser.innerWidth < 768; } }),
  });
  const sidebar = { getBoundingClientRect: () => ({ right: 150 }) };
  const dock = { getBoundingClientRect: () => ({ right: 200.1 }) };
  const document = {
    body: {},
    querySelector: (selector) => selector.includes("dock") ? dock : sidebar,
    querySelectorAll: () => [sidebar, dock],
  };
  const storage = {
    getItem: (key) => values.has(key) ? JSON.stringify(values.get(key)) : key.startsWith("raven_chat:tab:") ? saved : null,
    setItem: (key, value) => values.set(key, JSON.parse(value)),
  };
  class Observer {
    elements = [];
    observe(el) { this.elements.push(el); observed.add(el); }
    disconnect() { for (const el of this.elements) observed.delete(el); }
  }
  const globals = { window: browser, document, localStorage: storage,
    ResizeObserver: Observer, MutationObserver: Observer };
  for (const [key, value] of Object.entries(globals)) {
    globalThis[key] = value;
    t.after(() => { delete globalThis[key]; });
  }
  const launcher = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ top: 380 }), offsetHeight: 40,
    setPointerCapture: (id) => captures.push(id),
  });
  const root = {
    dataset: {}, style: { setProperty: (k, v) => values.set(k, v) },
    classList: { add: (k) => values.set(k, true), remove: (k) => values.delete(k) },
  };
  const fire = (type, extra = {}) => launcher.dispatchEvent(Object.assign(new Event(type),
    { button: 0, isPrimary: true, pointerId: 1, clientX: 900, clientY: 400, detail: 1 }, extra));
  const dispose = bindChatTab(root, launcher, "user", toggled);
  t.after(dispose);
  return { fire, dispose, root, values, captures, observed, toggled, browser, storage };
}

test("drag saves a bounded per-user position and suppresses the following pointer click", (t) => {
  const { fire, values, root, toggled, captures } = setup(t, "bad JSON");
  fire("pointerdown", { button: 1 });
  fire("pointerdown", { isPrimary: false });
  fire("pointerdown");
  assert.deepEqual(captures, [1]);
  fire("pointermove", { pointerId: 2, clientX: 0 });
  fire("pointermove", { clientX: 893 });
  assert.equal(values.has("rdc-dragging"), false);
  fire("pointermove", { clientX: 50, clientY: -100 });
  assert.equal(root.dataset.side, "left");
  assert.equal(values.get("--rdc-tab-height"), "0dvh");
  assert.equal(values.get("--rdc-left-offset"), "213px");
  fire("pointerup", { pointerId: 2 });
  assert.equal(values.get("rdc-dragging"), true);
  fire("pointerup", { clientX: 50, clientY: 900 });
  assert.deepEqual(values.get("raven_chat:tab:user"), { side: "left", height: 1 });
  fire("click");
  assert.equal(toggled.mock.callCount(), 0);
  fire("click", { detail: 0 });
  assert.equal(toggled.mock.callCount(), 1);
});

test("lost pointer capture restores the saved side and mobile resize clears the dock offset", (t) => {
  const { fire, root, values, browser } = setup(t, '{"side":"left","height":3}');
  assert.equal(values.get("--rdc-tab-height"), "100dvh");
  fire("pointerdown");
  fire("pointermove");
  fire("pointermove", { clientY: 100 });
  assert.equal(root.dataset.side, "right");
  fire("lostpointercapture");
  assert.equal(root.dataset.side, "left");
  assert.equal(values.get("--rdc-tab-height"), "100dvh");
  assert.equal(values.has("raven_chat:tab:user"), false);
  browser.innerWidth = 390;
  browser.dispatchEvent(new Event("resize"));
  assert.equal(values.get("--rdc-left-offset"), "0px");
});

test("storage failure leaves the tab usable and disposal detaches observers and listeners", (t) => {
  const { storage, fire, values, toggled, dispose, observed, browser } = setup(t);
  storage.setItem = () => { throw new Error("storage blocked"); };
  fire("pointerdown");
  fire("pointermove", { clientY: 200 });
  fire("pointerup", { clientY: 200 });
  assert.equal(values.get("--rdc-tab-height"), "25dvh");
  fire("click", { detail: 0 });
  assert.equal(toggled.mock.callCount(), 1);
  assert.equal(observed.size, 3);
  dispose();
  assert.equal(observed.size, 0);
  fire("click");
  browser.dispatchEvent(new Event("resize"));
  assert.equal(values.has("--rdc-left-offset"), false);
  assert.equal(toggled.mock.callCount(), 1);
});

test("phone bubble defaults above navigation and does not move the desktop tab", (t) => {
  const { browser, root, values, fire, toggled } = setup(t, '{"side":"left","height":0.25}');
  const resize = (width) => {
    browser.innerWidth = width;
    browser.dispatchEvent(new Event("resize"));
  };
  resize(390);
  assert.equal(root.dataset.side, "right");
  assert.equal(values.get("--rdc-tab-height"), "100dvh");
  fire("pointerdown", { clientX: 350 });
  fire("pointermove", { clientX: 105, clientY: 320 });
  assert.equal(values.get("--rdc-drag-x"), "105px");
  fire("pointerup", { clientX: 105, clientY: 320 });
  fire("click");
  assert.equal(toggled.mock.callCount(), 0);
  assert.deepEqual(values.get("raven_chat:bubble:user"), { side: "left", height: 0.4 });
  resize(768);
  assert.equal(values.get("--rdc-tab-height"), "25dvh");
  resize(375);
  assert.equal(root.dataset.side, "left");
  assert.equal(values.get("--rdc-tab-height"), "40dvh");
});
