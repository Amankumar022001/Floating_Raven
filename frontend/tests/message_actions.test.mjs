import assert from "node:assert/strict";
import test from "node:test";
import { messageLabel, editMessage, removeMessage, toggleReaction } from "../services/raven.mjs";

test("drawer actions use native permission-checked POST contracts", async (t) => {
  const requests = [];
  globalThis.frappe = { csrf_token: "test" };
  t.after(() => { delete globalThis.frappe; });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.headers["X-Frappe-CSRF-Token"], "test");
    requests.push([url, JSON.parse(options.body)]);
    return { ok: true, json: async () => ({ message: "Ok" }) };
  });
  assert.throws(() => editMessage("m", "  "));
  await editMessage("m", "**Hi** <script>");
  await removeMessage("m");
  await toggleReaction("m", "x");
  await toggleReaction("m", "x", { reaction: "x", users: ["me"] });
  await toggleReaction("m", "wave", { reaction: "/files/wave.png", is_custom: true });
  const react = "/api/method/raven.api.reactions.react";
  assert.deepEqual(requests, [
    ["/api/method/frappe.client.set_value", { doctype: "Raven Message", name: "m",
      fieldname: "text", value: "<p><strong>Hi</strong> &lt;script&gt;</p>" }],
    ["/api/method/raven.api.raven_message.delete_messages", { message_ids: ["m"] }],
    [react, { message_id: "m", reaction: "x", is_custom: false }],
    [react, { message_id: "m", reaction: "x", is_custom: false }],
    [react, { message_id: "m", reaction: "/files/wave.png", is_custom: true, emoji_name: "wave" }],
  ]);
});

test("permission denial propagates without retrying a destructive action", async (t) => {
  globalThis.frappe = { csrf_token: "test" };
  t.after(() => { delete globalThis.frappe; });
  const fetch = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 403 }));
  await assert.rejects(removeMessage("m"));
  assert.equal(fetch.mock.callCount(), 1);
});

test("reply and pin labels never preview protected references or stored quotes", () => {
  assert.equal(messageLabel(undefined), "Original message");
  assert.equal(messageLabel({ content: "Hello", replied_message_details: "private" }), "Hello");
  for (const row of [
    { raven_chat_restricted: 1 },
    { link_doctype: "Note", link_document: "private" },
    { json: JSON.stringify({ raven_chat_document: "token" }) },
  ]) assert.equal(messageLabel({ ...row, content: "private" }), "Document");
});
