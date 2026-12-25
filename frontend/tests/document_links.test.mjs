import assert from "node:assert/strict";
import test from "node:test";
import { hasDocumentLink } from "../services/raven.mjs";

test("filtered history keeps the permission-checked card without any document identifier", () => {
  assert.equal(hasDocumentLink({ raven_chat_restricted: 1 }), true);
  assert.equal(hasDocumentLink({ raven_chat_restricted: 0 }), false);
});

test("history can mix native and encrypted references", () => {
  const encrypted = { raven_chat_document: "opaque" };
  const messages = [
    { link_doctype: "Task", link_document: "TASK-1" },
    { json: encrypted },
    { json: JSON.stringify(encrypted) },
    { json: "{invalid" },
    { link_doctype: "Task" },
    { link_document: "TASK-1" },
    { json: { type: "doc" } },
  ];
  assert.deepEqual(messages.map(hasDocumentLink), [true, true, true, false, false, false, false]);
});
