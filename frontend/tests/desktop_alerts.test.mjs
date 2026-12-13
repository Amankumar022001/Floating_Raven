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
