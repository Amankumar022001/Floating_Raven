import assert from "node:assert/strict";
import test from "node:test";
import { trackVisibleMessages } from "../services/read_tracking.mjs";

const first = "2026-12-14 09:00:00.000001";
const second = "2026-12-14 09:00:00.000002";

function fixture(t, { baseline, hidden = false, post = async () => true } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const root = { isConnected: true, children: [] };
  const row = (messageId, creation, channelId = "team") => ({
    nodeType: 1, parentElement: root, dataset: { messageId, creation, channelId },
  });
  const older = row("a", first);
  const latest = row("b", second);
  root.children.push(older, latest);
  const page = Object.assign(new EventTarget(), { hidden, hasFocus: () => true });
  let observer, mutate;
  const calls = [];
  let recorded = 0;
  const mocks = {
    document: page,
    window: new EventTarget(),
    IntersectionObserver: class {
      rows = new Set();
      constructor(callback, options) {
        assert.equal(options.root, root);
        assert.equal(options.threshold, 0);
        this.callback = callback;
        observer = this;
      }
      observe(target) { this.rows.add(target); }
      unobserve(target) { this.rows.delete(target); }
      disconnect() { this.rows.clear(); }
    },
    MutationObserver: class {
      constructor(callback) { mutate = callback; }
      observe() {}
      disconnect() { mutate = null; }
    },
  };
  Object.assign(globalThis, mocks);
  t.after(() => {
    tracker.dispose();
    for (const key of Object.keys(mocks)) delete globalThis[key];
  });
  const tracker = trackVisibleMessages(root, "team", baseline, (...args) => {
    calls.push(args);
    return post();
  }, () => recorded++);
  return {
    calls, tracker, older, latest, row, page, root,
    recorded: () => recorded,
    observer: () => observer,
    change: (addedNodes, removedNodes) => mutate([{ addedNodes, removedNodes }]),
    visible: (...rows) => observer.callback(rows.map((target) => ({ target, isIntersecting: true }))),
    tick: async (ms = 1500) => {
      t.mock.timers.tick(ms);
      await Promise.resolve();
    },
  };
}

test("initial load sends nothing until a visible row qualifies, then debounces", async (t) => {
  const f = fixture(t);
  await f.tick();
  f.visible(f.older);
  await f.tick(1499);
  assert.equal(f.calls.length, 0);
  await f.tick(1);
  assert.deepEqual(f.calls, [["raven_channel_member.track_visit", { channel_id: "team", last_visit: first }, true]]);
  assert.equal(f.recorded(), 1);
});

test("offscreen realtime insert stays unread until scrolled into view", async (t) => {
  const f = fixture(t, { baseline: first });
  f.change([f.latest], []);
  f.observer().callback([{ target: f.latest, isIntersecting: false }]);
  f.visible(f.older);
  await f.tick();
  assert.equal(f.calls.length, 0);
  f.visible(f.latest);
  await f.tick();
  assert.equal(f.calls[0][1].last_visit, second);
});

test("rapid scrolling coalesces to the newest visible timestamp and never retreats", async (t) => {
  const f = fixture(t);
  f.visible(f.older);
  await f.tick(900);
  f.visible(f.latest, f.older);
  await f.tick(1000);
  assert.equal(f.calls.length, 0);
  await f.tick(500);
  f.visible(f.latest, f.older);
  await f.tick();
  assert.deepEqual(f.calls.map((call) => call[1].last_visit), [second]);
});

test("equal timestamp rows share one Raven visit", async (t) => {
  const f = fixture(t);
  f.visible(f.row("z", first), f.older);
  await f.tick();
  f.visible(f.row("zz", first));
  await f.tick();
  assert.equal(f.calls.length, 1);
});

test("only visible rows with message IDs can advance the read position", async (t) => {
  const f = fixture(t);
  f.visible(f.row("", second), f.row("incomplete", ""), f.row("foreign", second, "other"));
  await f.tick(5000);
  assert.equal(f.calls.length, 0);
  f.visible(f.latest, f.older);
  await f.tick(1000);
  f.visible(f.row("same-time", second));
  await f.tick(500);
  assert.deepEqual(f.calls.map((call) => call[1].last_visit), [second]);
});

test("closing or switching cancels pending visits and rejects late callbacks", async (t) => {
  const f = fixture(t);
  f.visible(f.older);
  f.tracker.dispose();
  f.visible(f.latest);
  await f.tick();
  assert.equal(f.observer().rows.size, 0);
  assert.equal(f.calls.length, 0);
});

test("hidden rows require fresh intersections when the tab returns", async (t) => {
  const f = fixture(t);
  const previous = f.observer();
  f.page.hidden = true;
  f.page.dispatchEvent(new Event("visibilitychange"));
  f.visible(f.latest);
  await f.tick();
  f.page.hidden = false;
  f.page.dispatchEvent(new Event("visibilitychange"));
  previous.callback([{ target: f.latest, isIntersecting: true }]);
  await f.tick();
  assert.equal(f.calls.length, 0);
  f.visible(f.older);
  await f.tick();
  assert.equal(f.calls[0][1].last_visit, first);
});

test("removed rows and foreign channel rows cannot advance a visit", async (t) => {
  const f = fixture(t);
  f.latest.parentElement = null;
  f.change([], [f.latest]);
  assert.equal(f.observer().rows.has(f.latest), false);
  f.visible(f.latest, f.row("foreign", second, "thread"), f.older);
  await f.tick();
  assert.equal(f.calls[0][1].last_visit, first);
});

test("a rejected request retries once and acknowledges success", async (t) => {
  let failed = false;
  const f = fixture(t, { post: async () => {
    if (failed) return true;
    failed = true;
    throw new Error("offline");
  } });
  f.visible(f.latest);
  await f.tick();
  assert.equal(f.recorded(), 0);
  await f.tick();
  assert.equal(f.recorded(), 1);
  assert.deepEqual(f.calls[0], f.calls[1]);
});

test("read-only responses retain progress without a retry loop", async (t) => {
  const f = fixture(t, { post: async () => false });
  f.visible(f.latest);
  for (let i = 0; i < 6; i++) await f.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.recorded(), 0);
  f.tracker.resume(first);
  await f.tick();
  assert.equal(f.calls[2][1].last_visit, second);
});

test("a newer intersection waits for the current request", async (t) => {
  const request = Promise.withResolvers();
  const f = fixture(t, { post: () => request.promise });
  f.visible(f.older);
  await f.tick();
  f.visible(f.latest);
  await f.tick();
  assert.equal(f.calls.length, 1);
  request.resolve(true);
  await Promise.resolve();
  await f.tick();
  assert.deepEqual(f.calls.map((call) => call[1].last_visit), [first, second]);
});

test("another session's read position supersedes a pending visit", async (t) => {
  const f = fixture(t);
  f.visible(f.older);
  f.tracker.acknowledge(second);
  await f.tick();
  assert.equal(f.calls.length, 0);
});

test("recovery while hidden or scrolled up advances only upon a fresh visible intersection", async (t) => {
  const f = fixture(t, { baseline: first });
  f.page.hidden = true;
  f.page.dispatchEvent(new Event("visibilitychange"));
  f.change([f.latest], []);
  f.tracker.resume(first);
  await f.tick();
  assert.equal(f.calls.length, 0);
  f.page.hidden = false;
  f.page.dispatchEvent(new Event("visibilitychange"));
  f.visible(f.older);
  await f.tick();
  assert.equal(f.calls.length, 0);
  f.visible(f.latest);
  await f.tick();
  assert.deepEqual(f.calls.map((call) => call[1].last_visit), [second]);
});

test("continuous visible traffic advances every five seconds, then flushes the tail", async (t) => {
  const f = fixture(t);
  const timestamp = (i) => first.slice(0, -6) + String(i).padStart(6, "0");
  for (let i = 1; i <= 21; i++) {
    f.visible(f.row(String(i), timestamp(i)));
    if (i === 8) f.tracker.resume("");
    await f.tick(500);
    assert.equal(f.calls.length, Math.floor(i / 10));
  }
  await f.tick(1000);
  await f.tick(5000);
  assert.deepEqual(f.calls.map((call) => call[1].last_visit), [10, 20, 21].map(timestamp));
});

test("a hidden tab or disposed tracker cannot fire a pending maximum-wait visit", async (t) => {
  const f = fixture(t);
  for (let i = 1; i <= 4; i++) {
    f.visible(f.row(String(i), first.slice(0, -1) + i));
    await f.tick(1000);
  }
  f.page.hidden = true;
  f.page.dispatchEvent(new Event("visibilitychange"));
  await f.tick(600);
  f.page.hidden = false;
  f.page.dispatchEvent(new Event("visibilitychange"));
  f.visible(f.row("5", first.slice(0, -1) + "5"));
  await f.tick(500);
  assert.equal(f.calls.length, 0);
  f.tracker.dispose();
  await f.tick(6000);
  assert.equal(f.calls.length, 0);
});

test("a remote acknowledgement clears the deadline for the next visible batch", async (t) => {
  const f = fixture(t);
  for (let i = 1; i <= 4; i++) {
    f.visible(f.row(String(i), first.slice(0, -1) + i));
    await f.tick(1000);
  }
  f.tracker.acknowledge(first.slice(0, -1) + "4");
  f.visible(f.row("5", first.slice(0, -1) + "5"));
  await f.tick(1000);
  assert.equal(f.calls.length, 0);
  await f.tick(500);
  assert.equal(f.calls.length, 1);
});
