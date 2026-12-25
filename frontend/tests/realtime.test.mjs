import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { bindRealtime } from "../services/realtime.mjs";

const unread = "raven:unread_channel_count_updated";
const team = { name: "team", member_id: "membership" };
const dm = { name: "dm", member_id: "peer", is_direct_message: 1 };

function fixture(connected = true, onMessage, recover = () => {}, setState, onAccessChange, configure, onMembershipRemoved) {
  const socket = new EventEmitter();
  socket.connected = connected;
  socket.io = new EventEmitter();
  const outgoing = [];
  socket.onAnyOutgoing = (fn) => outgoing.push(fn);
  socket.offAnyOutgoing = (fn) => {
    const index = outgoing.indexOf(fn);
    if (index !== -1) outgoing.splice(index, 1);
  };
  socket.listenersAnyOutgoing = () => outgoing;
  configure?.(socket);
  const requests = [];
  const rooms = new Set();
  const received = [];
  const realtime = {
    socket,
    on: socket.on.bind(socket),
    off: socket.off.bind(socket),
    emit(event, type, name) {
      for (const observe of outgoing) observe(event, type, name);
      const room = name ? "doc:" + type + "/" + name : "doctype:" + type;
      requests.push([event, room]);
      if (event.endsWith("_subscribe")) rooms.add(room);
      else rooms.delete(room);
    },
    doctype_subscribe(type) { this.emit("doctype_subscribe", type); },
    doctype_unsubscribe(type) { this.emit("doctype_unsubscribe", type); },
  };
  const binding = bindRealtime(realtime, (event) => received.push(event), recover, undefined, onMessage, setState, onAccessChange, onMembershipRemoved);
  return { socket, outgoing, requests, rooms, received, realtime, ...binding };
}

test("membership removal detaches only the affected room and ignores late events", () => {
  const removed = [];
  const received = [];
  const f = fixture(true, (kind) => received.push(kind), undefined, undefined, undefined, undefined,
    (id) => removed.push(id));
  const event = "raven_chat:membership_removed";
  f.select(team);
  f.socket.emit(event, {});
  f.socket.emit(event, { channel_id: dm.name });
  f.socket.emit("message_created", { channel_id: team.name });
  f.socket.emit(event, { channel_id: team.name });
  f.socket.emit("message_edited", { channel_id: team.name });
  f.socket.emit("disconnect");
  f.socket.emit("connect");
  assert.deepEqual(received, ["message_created"]);
  assert.deepEqual(removed, [dm.name, team.name]);
  assert.deepEqual([...f.rooms], ["doctype:Raven User"]);
  f.dispose();
  assert.equal(f.socket.listenerCount(event), 0);
});

test("membership removal cannot unsubscribe a room shared with Desk", () => {
  const f = fixture(true, undefined, undefined, undefined, undefined, undefined, () => {});
  f.select(team);
  f.realtime.emit("doc_subscribe", "Raven Channel", team.name);
  f.socket.emit("raven_chat:membership_removed", { channel_id: team.name });
  f.dispose();
  assert.deepEqual([...f.rooms], ["doc:Raven Channel/team"]);
});

test("channel updates reach the drawer while open and closed", () => {
  const { select, rooms, socket, received } = fixture();
  const event = { channel_id: team.name, is_dm_channel: false };
  for (const channel of [team, null]) {
    select(channel);
    if (rooms.has("doctype:Raven User")) socket.emit(unread, event);
  }
  assert.deepEqual(received, [event, event]);
  assert.deepEqual([...rooms], ["doctype:Raven User"]);
});

test("DMs arrive on the automatic user room without a manual user join", () => {
  const { socket, received, requests } = fixture();
  const event = { channel_id: dm.name, is_dm_channel: true };
  socket.emit(unread, event);
  assert.deepEqual(received, [event]);
  assert.deepEqual(requests, [["doctype_subscribe", "doctype:Raven User"]]);
});

test("unjoined and archived channels never request a document room", () => {
  const { select, requests } = fixture();
  select({ name: "private" });
  select({ ...team, is_archived: 1 });
  assert.equal(requests.length, 1);
});

test("switching releases the previous room and ignores duplicate selections", () => {
  const { select, requests, rooms, socket } = fixture();
  select(team);
  select({ ...team });
  socket.emit("connect");
  select(dm);
  assert.equal(requests.length, 4);
  assert.deepEqual([...rooms], ["doctype:Raven User", "doc:Raven Channel/dm"]);
});

test("dispose releases owned subscriptions and only our listeners", () => {
  const { select, dispose, socket, rooms, outgoing, received } = fixture();
  const other = () => {};
  socket.on(unread, other);
  select(team);
  dispose();
  dispose();
  socket.emit(unread, {});
  assert.deepEqual(received, []);
  assert.deepEqual(socket.listeners(unread), [other]);
  assert.equal(socket.listenerCount("connect") + socket.listenerCount("disconnect"), 0);
  assert.equal(outgoing.length + rooms.size, 0);
});

test("connect restores only the current rooms once, including offline switches", () => {
  const { select, requests, socket, rooms } = fixture(false);
  select(team);
  assert.equal(requests.length, 0);
  socket.emit("connect");
  socket.emit("disconnect");
  rooms.clear();
  select(dm);
  socket.emit("connect");
  socket.emit("connect");
  assert.equal(requests.length, 4);
  assert.deepEqual([...rooms], ["doctype:Raven User", "doc:Raven Channel/dm"]);
});

test("Desk leaving a shared room restores the drawer subscription", async () => {
  const { realtime, select, dispose, rooms } = fixture();
  select(team);
  realtime.doctype_unsubscribe("Raven User");
  realtime.emit("doc_unsubscribe", "Raven Channel", "team");
  await Promise.resolve();
  assert.equal(rooms.size, 2);
  realtime.doctype_subscribe("Raven User");
  realtime.emit("doc_subscribe", "Raven Channel", "team");
  dispose();
  assert.equal(rooms.size, 2);
});

test("message handlers follow selection and survive reconnect without duplication", () => {
  const events = [];
  const { socket, select, dispose } = fixture(true, (kind, event) => events.push([kind, event.channel_id]));
  const other = () => {};
  socket.on("message_deleted", other);
  select(team);
  select(team);
  const deletion = { channel_id: team.name, sender: "alex@example.test", message_id: "m1" };
  socket.emit("message_deleted", deletion);
  select(dm);
  socket.emit("message_deleted", deletion);
  socket.emit("disconnect");
  socket.emit("connect");
  socket.emit("message_deleted", { ...deletion, channel_id: dm.name });
  assert.deepEqual(events, [["message_deleted", team.name], ["message_deleted", dm.name]]);
  socket.off("message_deleted", other);
  const kinds = ["message_created", "message_edited", "message_deleted", "message_reacted", "poll_update"];
  for (const kind of kinds) assert.equal(socket.listenerCount(kind), 1);
  socket.on("message_deleted", other);
  dispose();
  assert.deepEqual(socket.listeners("message_deleted"), [other]);
  socket.off("message_deleted", other);
  for (const kind of kinds) assert.equal(socket.listenerCount(kind), 0);
});

test("connect waits for one recovery and restores the selected room first", async () => {
  const states = [];
  const request = Promise.withResolvers();
  let runs = 0;
  const f = fixture(true, undefined, () => {
    runs++;
    assert.ok(f.rooms.has("doc:Raven Channel/team"));
    return request.promise;
  }, (state) => states.push(state));
  f.select(team);
  f.socket.emit("disconnect");
  f.rooms.clear();
  f.socket.emit("connect");
  f.socket.emit("connect");
  assert.equal(runs, 1);
  assert.deepEqual(states, ["connected", "reconnecting", "recovering"]);
  request.resolve();
  await Promise.resolve();
  assert.equal(states.at(-1), "connected");
  f.dispose();
  assert.equal(f.socket.io.listenerCount("reconnect_failed"), 0);
});

test("repeated interruptions invalidate the first request and serialize recovery", async () => {
  const requests = [];
  const f = fixture(true, undefined, (current) => {
    const request = Promise.withResolvers();
    requests.push({ current, ...request });
    return request.promise;
  });
  for (let i = 0; i < 2; i++) {
    f.socket.emit("disconnect");
    f.socket.emit("connect");
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].current(), false);
  requests[0].resolve();
  await Promise.resolve();
  assert.equal(requests.length, 2);
  assert.ok(requests[1].current());
  f.dispose();
  assert.equal(requests[1].current(), false);
  requests[1].resolve();
});

test("failed recovery backs off twice then stays offline until a new trigger", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const states = [];
  const f = fixture(true, undefined, async () => {
    calls++;
    if (calls <= 3) throw new Error("unavailable");
  }, (state) => states.push(state));
  f.socket.emit("disconnect");
  f.socket.emit("connect");
  await Promise.resolve();
  for (const delay of [1000, 3000, 60000]) {
    t.mock.timers.tick(delay);
    await Promise.resolve();
  }
  assert.equal(calls, 3);
  assert.equal(states.at(-1), "offline");
  f.socket.emit("disconnect");
  f.socket.emit("connect");
  await Promise.resolve();
  assert.equal(states.at(-1), "connected");
  f.dispose();
});

test("socket exhaustion reports offline and cleanup cancels restart", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const states = [];
  const f = fixture(true, undefined, () => {}, (state) => states.push(state));
  f.socket.emit("disconnect");
  f.socket.io.emit("reconnect_failed");
  assert.equal(states.at(-1), "offline");
  f.dispose();
  t.mock.timers.tick(5000);
});

test("exhaustion restarts the same socket once after backoff and reconnects", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const states = [];
  let restarts = 0;
  const f = fixture(true, undefined, async () => {}, (state) => states.push(state));
  f.socket.connect = () => {
    restarts++;
    f.socket.emit("connect");
  };
  f.socket.emit("disconnect");
  f.socket.io.emit("reconnect_failed");
  f.socket.io.emit("reconnect_failed");
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.equal(restarts, 1);
  assert.equal(states.at(-1), "connected");
  f.dispose();
});

test("document access changes reuse the Desk socket and stop on dispose", () => {
  let changes = 0;
  const { socket, dispose } = fixture(true, undefined, undefined, undefined, () => changes++);
  socket.emit("raven_chat:access_changed");
  socket.emit("update_user_permissions");
  dispose();
  socket.emit("raven_chat:access_changed");
  socket.emit("update_user_permissions");
  assert.equal(changes, 2);
});

for (const missing of [["onAnyOutgoing"], ["offAnyOutgoing"], ["onAnyOutgoing", "offAnyOutgoing"], ["listenersAnyOutgoing"]]) {
  test(`missing ${missing.join(" and ")} leaves manual rooms untouched`, async () => {
    let recoveries = 0;
    const messages = [];
    const f = fixture(true, (kind) => messages.push(kind), () => recoveries++, undefined, undefined,
      (socket) => { for (const method of missing) delete socket[method]; });
    f.select(team);
    f.socket.emit("message_created", { channel_id: team.name });
    f.socket.emit("disconnect");
    f.socket.emit("connect");
    f.socket.emit("connect");
    await Promise.resolve();
    f.select(null);
    f.socket.emit(unread, {});
    f.dispose();
    assert.equal(recoveries, 1);
    assert.deepEqual(messages, ["message_created"]);
    assert.equal(f.received.length, 1);
    assert.deepEqual(f.requests, []);
    assertDetached(f);
  });
}

function assertDetached(f) {
  assert.deepEqual(f.socket.eventNames(), []);
  assert.deepEqual(f.socket.io.eventNames(), []);
  assert.equal(f.outgoing.length, 0);
}

test("failed observer registration unwinds a partial registration", () => {
  const f = fixture(true, () => {}, undefined, undefined, () => {}, (socket) => {
    const add = socket.onAnyOutgoing;
    socket.onAnyOutgoing = (fn) => { add(fn); throw new Error("unsupported"); };
  });
  f.select(team);
  f.dispose();
  assertDetached(f);
  assert.deepEqual(f.requests, []);
});

test("failed observer removal detaches only our callback and preserves Desk rooms", () => {
  const other = () => {};
  const f = fixture(true, () => {}, undefined, undefined, () => {}, (socket) => {
    socket.onAnyOutgoing(other);
    socket.offAnyOutgoing = () => { throw new Error("unavailable"); };
  });
  f.select(team);
  f.realtime.emit("doc_subscribe", "Raven Channel", team.name);
  f.realtime.doctype_subscribe("Raven User");
  f.dispose();
  f.dispose();
  assert.deepEqual(f.socket.listenersAnyOutgoing(), [other]);
  assert.equal(f.rooms.size, 2);
  assert.deepEqual(f.socket.eventNames(), []);
  assert.deepEqual(f.socket.io.eventNames(), []);
});

test("reinitialization on one socket replaces the old binding without losing shared ownership", () => {
  const f = fixture();
  f.select(team);
  f.realtime.emit("doc_subscribe", "Raven Channel", team.name);
  f.realtime.doctype_subscribe("Raven User");
  let current = f;
  for (let i = 0; i < 25; i++) {
    const next = bindRealtime(f.realtime, () => {}, () => {}, undefined, () => {});
    current.dispose();
    current = next;
    current.select(team);
    assert.equal(f.socket.listenerCount("message_created"), 1);
    assert.equal(f.socket.listenerCount(unread), 1);
    assert.equal(f.outgoing.length, 1);
    assert.equal(f.socket.io.listenerCount("reconnect_failed"), 1);
  }
  current.dispose();
  assertDetached(f);
  assert.equal(f.rooms.size, 2);
  assert.ok(!f.requests.some(([event]) => event.endsWith("_unsubscribe")));
});

test("repeated close and reconnect leave no owned subscriptions or pending resubscribe", async () => {
  const f = fixture();
  for (let i = 0; i < 50; i++) {
    f.select(team);
    f.select(null);
  }
  f.socket.emit("disconnect");
  f.rooms.clear();
  f.socket.emit("connect");
  f.select(dm);
  f.realtime.doctype_unsubscribe("Raven User");
  f.dispose();
  await Promise.resolve();
  assertDetached(f);
  assert.equal(f.rooms.size, 0);
});

test("a disappearing Desk registry entry is not proof of room ownership", () => {
  const f = fixture();
  f.realtime.open_docs = new Set(["Raven Channel:team"]);
  f.select(team);
  f.realtime.open_docs.clear();
  f.select(null);
  f.dispose();
  assert.deepEqual(f.requests.map(([event]) => event), ["doctype_subscribe", "doctype_unsubscribe"]);
  assertDetached(f);
});

test("observer methods disappearing after setup do not strand listeners", () => {
  const f = fixture(true, () => {});
  f.select(team);
  delete f.socket.onAnyOutgoing;
  delete f.socket.offAnyOutgoing;
  f.dispose();
  assertDetached(f);
  assert.equal(f.rooms.size, 0);
});

test("a missing socket reports offline and leaves harmless cleanup handlers", () => {
  const states = [];
  const binding = bindRealtime({}, () => {}, () => {}, null, null, (s) => states.push(s));
  binding.select(team);
  binding.dispose();
  assert.deepEqual(states, ["offline"]);
});

test("server disconnect recovers once on visible wake and never after disposal", async (t) => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), { hidden: true });
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const reconnect = t.mock.fn();
  const recover = t.mock.fn();
  const f = fixture(true, undefined, recover);
  t.after(() => f.dispose());
  f.socket.connect = reconnect;
  f.socket.emit("disconnect", "io server disconnect");
  window.dispatchEvent(new Event("online"));
  assert.equal(reconnect.mock.callCount(), 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  assert.equal(reconnect.mock.callCount(), 1);
  f.socket.emit("connect");
  await Promise.resolve();
  assert.equal(recover.mock.callCount(), 1);
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(recover.mock.callCount(), 1);
  f.dispose();
  window.dispatchEvent(new Event("online"));
  assert.equal(reconnect.mock.callCount(), 1);
});
