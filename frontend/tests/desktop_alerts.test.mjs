import assert from "node:assert/strict";
import test from "node:test";
import { desktopAlerts } from "../services/desktop_alerts.mjs";

test("background alerts require opt-in and open the matching conversation", async () => {
  const opened = [];
  const storage = new Map();
  const created = [];
  class Notification {
    static permission = "granted";
    static requestPermission = async () => "granted";
    constructor(title, options) {
      this.title = title;
      this.tag = options.tag;
      created.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  const page = { hidden: false, hasFocus: () => true };
  const browser = {
    isSecureContext: true,
    Notification,
    localStorage: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    },
    setTimeout,
    clearTimeout,
    focus: () => opened.push("Desk"),
  };
  const alerts = desktopAlerts("hr@example.org", browser, page);
  alerts.show("message:one", "Sender", "Message", () => opened.push("conversation"));
  assert.equal(created.length, 0);
  assert.equal(await alerts.toggle(), "enabled");
  alerts.show("message:one", "Sender", "Message", () => opened.push("conversation"));
  assert.equal(created.length, 0);
  page.hasFocus = () => false;
  alerts.show("message:one", "Sender", "Message", () => opened.push("conversation"));
  alerts.show("message:one", "Sender", "Message", () => opened.push("conversation"));
  assert.equal(created.length, 2);
  assert.equal(created[0].tag, created[1].tag);
  assert.equal(created[0].closed, true);
  created[1].onclick();
  assert.deepEqual(opened, ["Desk", "conversation"]);
  assert.equal(created[1].closed, true);
  assert.equal(await alerts.toggle(), "disabled");
});

test("unsupported and denied notifications never opt in", async () => {
  const unavailable = desktopAlerts("u", { isSecureContext: false }, {});
  assert.equal(await unavailable.toggle(), "unavailable");
  class Notification {
    static requestPermission = async () => "denied";
  }
  const alerts = desktopAlerts("u", { isSecureContext: true, Notification }, { hidden: true });
  assert.equal(await alerts.toggle(), "denied");
  Notification.requestPermission = async () => { throw new Error("blocked"); };
  assert.equal(await alerts.toggle(), "default");
  assert.equal(alerts.enabled(), false);
});

test("session-only opt-in survives blocked storage and stale notification close events", async () => {
  const created = [];
  const timers = new Set();
  class Notification {
    static permission = "granted";
    static requestPermission = async () => "granted";
    constructor(title) {
      if (title === "blocked") throw new Error("OS denied notification");
      created.push(this);
    }
    close() { this.closed = true; }
  }
  const blocked = () => { throw new Error("no storage"); };
  const browser = {
    isSecureContext: true, Notification,
    localStorage: { getItem: blocked, setItem: blocked },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  const alerts = desktopAlerts("u", browser, { hidden: true });
  assert.equal(await alerts.toggle(), "enabled");
  alerts.show("id", "blocked");
  assert.equal(timers.size, 0);
  alerts.show("id", "first");
  alerts.show("id", "second");
  created[0].onclose();
  assert.equal(timers.size, 1);
  created[1].onclose();
  assert.equal(timers.size, 0);
  alerts.show("id", "third");
  [...timers][0]();
  assert.equal(created[2].closed, true);
  alerts.show("id", "fourth");
  assert.equal(await alerts.toggle(), "disabled");
  assert.equal(created[3].closed, true);
  assert.equal(timers.size, 0);
});
