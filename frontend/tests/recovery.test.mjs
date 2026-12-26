import test from "node:test";
import assert from "node:assert/strict";
import { messageWindow, nearBottom } from "../services/message_window.mjs";

const channel = "qa-general";
const creation = "2026-12-14 09:00:00.000001";
const owner = "alex@example.test";
const message = (name, extra = {}) => ({
  name, channel_id: channel, creation, modified: creation, owner,
  message_type: "Text", text: "<p>Original</p>", ...extra,
});
const page = (...messages) => ({
  messages, has_new_messages: false, last_visit: creation, previews: {},
});
const current = () => true;
const beforeMerge = () => {};

test("a reconnect banner keeps the latest message in view without moving older readers", () => {
  const box = { scrollHeight: 2399, clientHeight: 315, scrollTop: 2054 };
  assert.equal(nearBottom(box), false);
  assert.equal(nearBottom(box, 30), true);
  box.scrollTop -= 25;
  assert.equal(nearBottom(box, 30), false);
});

test("inclusive recovery reconciles the oldest span in place and preserves attachment batches", async () => {
  const state = messageWindow(channel);
  const first = message("a");
  const rows = [first, message("b")];
  const reaction = JSON.stringify({ x: { count: 1, users: [owner], reaction: "x", is_custom: 0 } });
  const get = async (method, args) => {
    assert.equal(method, "chat_stream.get_newer_messages");
    assert.deepEqual(args, {
      channel_id: channel, from_message: "a", include_from_message: true,
      update_last_visit: false, limit: 300,
    });
    return page(message("d", { message_batch_id: "batch" }),
      message("c", { message_type: "File", file: "/private/files/a", message_batch_id: "batch" }),
      message("a", { modified: "2026-12-14 09:01:00", text: "Edited", message_reactions: reaction }));
  };
  await state.reconcile(rows, get, current, null, beforeMerge);
  await state.reconcile(rows, get, current, null, beforeMerge);
  assert.deepEqual(rows.map((row) => row.name), ["a", "c", "d"]);
  assert.equal(rows[0], first);
  assert.equal(first.text, "Edited");
  assert.equal(first.message_reactions, reaction);
  assert.equal(rows[1].file, "/private/files/a");
});

test("deleted anchor retries the next known server ID", async () => {
  const rows = [message("a"), message("b")];
  const calls = [];
  await messageWindow(channel).reconcile(rows, async (_, args) => {
    calls.push(args.from_message);
    return args.from_message === "a" ? page() : page(message("b"));
  }, current, null, beforeMerge);
  assert.deepEqual(calls, ["a", "b"]);
  assert.deepEqual(rows, [message("b")]);
});

test("empty windows and detached searches use a scoped snapshot without tracking visits", async () => {
  for (const target of [null, "a"]) {
    const rows = [];
    await messageWindow(channel).reconcile(rows, async (method, args) => {
      assert.equal(method, "chat_stream.get_messages");
      assert.equal(args.base_message, target || undefined);
      assert.equal(args.update_last_visit, false);
      return page(message("a"));
    }, current, target, beforeMerge);
    assert.equal(rows.length, 1);
  }
});

test("switching during a request discards the old snapshot and stops further requests", async () => {
  const rows = [message("a")];
  let active = true;
  let requests = 0;
  await messageWindow(channel).reconcile(rows, async () => {
    requests++;
    active = false;
    return page();
  }, () => active, null, beforeMerge);
  assert.equal(requests, 1);
  assert.deepEqual(rows, [message("a")]);
});

test("newer pages use an inclusive cursor without duplicating the boundary", async () => {
  const rows = [message("a")];
  const get = async (_, args) => args.from_message === "a"
    ? { ...page(message("b"), message("a")), has_new_messages: true }
    : page(message("c"), message("b"));
  await messageWindow(channel).reconcile(rows, get, current, null, beforeMerge);
  assert.deepEqual(rows.map((row) => row.name), ["a", "b", "c"]);
});

test("concurrent reaction removal, delete and create win over the older response", async () => {
  const state = messageWindow(channel);
  const rows = [message("a"), message("b")];
  const get = async () => {
    state.receive(rows, "message_reacted", { channel_id: channel, message_id: "a", reactions: "{}" });
    state.receive(rows, "message_deleted", { channel_id: channel, message_id: "b" });
    state.receive(rows, "message_created", {
      channel_id: channel, message_id: "c", message_details: message("c"),
    });
    return page(message("b"), message("a", { message_reactions: null }));
  };
  await state.reconcile(rows, get, current, null, beforeMerge);
  assert.deepEqual(rows.map((row) => row.name), ["a", "c"]);
  assert.equal(rows[0].message_reactions, "{}");
});

test("invalid snapshots cannot remove loaded rows", async () => {
  const rows = [message("a")];
  const get = async () => page(message("a", { channel_id: "other" }));
  await assert.rejects(messageWindow(channel).reconcile(rows, get, current, null, beforeMerge));
  assert.deepEqual(rows, [message("a")]);
});

test("poll updates during reconciliation preserve the mounted poll and invalidate results", async () => {
  const state = messageWindow(channel);
  const poll = message("a", { message_type: "Poll", poll_id: "vote" });
  const rows = [poll];
  const get = async () => {
    state.receive(rows, "poll_update", {
      channel_id: channel, message_id: "a", poll_id: "vote",
    });
    return page(message("a", { message_type: "Poll", poll_id: "vote" }));
  };
  await state.reconcile(rows, get, current, null, beforeMerge);
  assert.equal(rows[0], poll);
  assert.ok(poll.pollRevision > 0);
  assert.equal(rows[0].poll_id, "vote");
});

test("a superseding load keeps its own event journal when an old recovery completes", async () => {
  const state = messageWindow(channel);
  const rows = [message("a")];
  const response = Promise.withResolvers();
  const pending = state.reconcile(rows, () => response.promise, current, null, beforeMerge);
  state.begin();
  state.receive(rows, "message_created", {
    channel_id: channel, message_id: "c", message_details: message("c"),
  });
  response.resolve(page(message("b"), message("a")));
  assert.equal(await pending, undefined);
  assert.deepEqual(state.finish([message("a")], false).map((row) => row.name), ["a", "c"]);
});

test("moving the search window does not mark displaced messages as deleted", async () => {
  const state = messageWindow(channel);
  const rows = [message("a"), message("b")];
  await state.reconcile(rows, async () => page(message("b")), current, "b", beforeMerge);
  assert.deepEqual(rows.map((row) => row.name), ["b"]);
  state.begin();
  state.cancel();
  assert.deepEqual(state.finish([message("b"), message("a")]).map((row) => row.name), ["a", "b"]);
});
