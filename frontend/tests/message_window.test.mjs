import assert from "node:assert/strict";
import test from "node:test";
import { messageWindow, reactionEntries, savedEditPatch } from "../services/message_window.mjs";

const channel = "qa-general";
const sender = "alex@example.test";
const reference = { channel_id: channel, message_id: "m1", sender };
const creation = "2026-12-14 10:00:00.000001";
const message = {
  name: "m1", channel_id: channel, owner: sender, creation, modified: creation,
  message_type: "Text", content: "Hello", text: "<p>Hello</p>", message_batch_id: "batch",
};
const created = { ...reference, message_details: message };
const edit = {
  ...reference,
  message_details: {
    channel_id: channel, text: "<p>Edited</p>", content: "Edited",
    is_edited: 1, modified: "2026-12-14 10:00:01.000001",
  },
};
const reaction = String.fromCodePoint(128077);
const snapshot = JSON.stringify({
  [reaction]: { count: 1, users: [sender], reaction, is_custom: 0 },
});

test("insert in creation/name order and keep separate files in the same batch", () => {
  const rows = [];
  const state = messageWindow(channel);
  const file = { ...message, name: "m2", message_type: "File", file: "/private/files/test.pdf" };
  state.receive(rows, "message_created", { ...reference, message_id: file.name, message_details: file });
  state.receive(rows, "message_created", created);
  state.receive(rows, "message_created", created);
  assert.deepEqual(rows.map((row) => row.name), ["m1", "m2"]);
});

test("edits preserve unrelated fields and ignore stale revisions", () => {
  const rows = [{ ...message, message_reactions: snapshot, linked_message: "root" }];
  const state = messageWindow(channel);
  state.receive(rows, "message_edited", edit);
  state.receive(rows, "message_edited", { ...reference, message_details: { modified: creation, text: "old" } });
  assert.equal(rows[0].text, "<p>Edited</p>");
  assert.equal(rows[0].message_reactions, snapshot);
  assert.equal(rows[0].linked_message, "root");
});

test("deletion wins over a late send acknowledgement", () => {
  const rows = [{ ...message }];
  const state = messageWindow(channel);
  state.receive(rows, "message_deleted", reference);
  state.receive(rows, "message_created", created);
  assert.deepEqual(rows, []);
});

test("reaction snapshots replace counts, users and removals", () => {
  const rows = [{ ...message }];
  const state = messageWindow(channel);
  for (const reactions of [snapshot, snapshot, "{}"]) {
    state.receive(rows, "message_reacted", { ...reference, reactions });
    assert.deepEqual(reactionEntries(rows[0].message_reactions), Object.entries(JSON.parse(reactions)));
  }
  assert.equal(rows[0].text, message.text);
});

test("only the matching poll is invalidated for a results fetch", () => {
  const rows = [{ ...message, poll_id: "poll", message_type: "Poll" }];
  const state = messageWindow(channel);
  for (const poll_id of ["other", "poll"]) {
    state.receive(rows, "poll_update", { channel_id: channel, message_id: "m1", poll_id });
  }
  assert.equal(rows[0].pollRevision, 1);
});

test("invalid, cross-channel, detached and missing-ID creates are safe", () => {
  const rows = [];
  const state = messageWindow(channel);
  for (const event of [null, {}, reference, { ...created, message_id: null },
    { ...created, channel_id: "thread" }, { ...created, message_details: { ...message, name: "wrong" } },
    { ...created, message_details: { ...message, content: {} } }]) {
    state.receive(rows, "message_created", event);
  }
  state.receive(rows, "message_created", created, true);
  state.receive(rows, "message_edited", edit);
  assert.deepEqual(rows, []);
});

test("invalid reaction data cannot overwrite valid state", () => {
  const rows = [{ ...message, message_reactions: snapshot }];
  const result = messageWindow(channel).receive(rows, "message_reacted", { ...reference, reactions: "{bad" });
  assert.equal(result, "recover");
  assert.equal(rows[0].message_reactions, snapshot);
});

test("page in flight replays edits and reactions without duplicating the send", () => {
  const state = messageWindow(channel);
  const rows = [];
  state.begin();
  state.receive(rows, "message_created", created);
  state.receive(rows, "message_edited", edit);
  state.receive(rows, "message_reacted", { ...reference, reactions: snapshot });
  const loaded = state.finish([{ ...message }], false);
  state.receive(loaded, "message_created", created);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].content, "Edited");
  assert.equal(loaded[0].message_reactions, snapshot);
});

test("thread parent patch stays in its parent channel", () => {
  const rows = [{ ...message, is_thread: 1 }];
  const state = messageWindow(channel);
  state.receive(rows, "message_edited", { ...edit, channel_id: "m1" });
  state.receive(rows, "message_edited", { ...reference, message_details: { is_thread: 0 } });
  assert.equal(rows[0].is_thread, 0);
  assert.equal(rows[0].text, message.text);
});

test("send acknowledgement and socket echo converge in either order", () => {
  const ack = { ...created, message_details: { ...message, doctype: "Raven Message" } };
  for (const [first, last] of [[ack, created], [created, ack]]) {
    const state = messageWindow(channel);
    const rows = [];
    state.receive(rows, "message_created", first);
    state.receive(rows, "message_edited", edit);
    state.receive(rows, "message_created", last);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, "Edited");
  }
});

const saved = { ...message, ...edit.message_details, doctype: "Raven Message" };

test("edit acknowledgement only updates text fields and preserves independent reactions", () => {
  const rows = [{ ...message, message_reactions: snapshot }];
  const window = messageWindow(channel);
  const details = savedEditPatch(message, { ...saved, owner: "other", message_reactions: "{}" });
  assert.deepEqual(Object.keys(details).sort(), ["content", "is_edited", "modified", "text"]);
  const event = { ...reference, message_details: details };
  assert.equal(window.receive(rows, "message_edited", event), "updated");
  assert.equal(rows[0].text, saved.text);
  assert.equal(rows[0].owner, sender);
  assert.equal(rows[0].message_reactions, snapshot);
  assert.equal(window.receive(rows, "message_edited", edit), "ignored");
});

test("missing, mismatched or partial edit acknowledgements require recovery", () => {
  assert.equal(savedEditPatch(message, null), null);
  for (const bad of [{ name: "other" }, { channel_id: "other" }, { doctype: "Other" },
    { modified: "invalid" }, { text: null }, { content: undefined }, { is_edited: 0 }]) {
    assert.equal(savedEditPatch(message, { ...saved, ...bad }), null);
  }
});

test("late edit acknowledgement cannot replace a newer edit or resurrect a delete", () => {
  const rows = [{ ...message, modified: "2026-12-14 10:00:02.000001" }];
  const window = messageWindow(channel);
  const event = { ...reference, message_details: savedEditPatch(message, saved) };
  assert.equal(window.receive(rows, "message_edited", event), "ignored");
  assert.equal(rows[0].text, message.text);
  window.receive(rows, "message_deleted", reference);
  assert.equal(window.receive(rows, "message_edited", event), "ignored");
  assert.equal(rows.length, 0);
});
