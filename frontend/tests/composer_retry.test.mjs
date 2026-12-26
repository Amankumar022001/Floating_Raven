import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { compileScript, parse } from "vue/compiler-sfc";
import { pendingText } from "../services/message_window.mjs";

// Exercise the actual setup code and RPC. Node has no DOM for the visual controls.
const file = new URL("../components/Composer.vue", import.meta.url);
const { descriptor } = parse(readFileSync(file, "utf8"), { filename: file.pathname });
const setup = compileScript(descriptor, { id: "composer-retry" });
const loader = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL === file.href && name === "frappe-ui") {
      const controls = "export const Button={}, Checkbox={}, ErrorMessage={}, Textarea={}, TextInput={};";
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(controls) };
    }
    return next(name, context);
  },
  load(url, context, next) {
    if (url !== file.href) return next(url, context);
    return { shortCircuit: true, format: "module", source: setup.content };
  },
});
const Composer = await import(file.href).then((module) => module.default).finally(() => loader.deregister());

for (const edited of [false, true]) {
  test(edited ? "editing a failed draft starts a new send" : "blur after Enter preserves the retry ID", async (t) => {
    const draft = { text: "", busy: false, files: [], record: null };
    const { edit, send } = Composer.setup({ draft, people: [], channelId: "room" }, {
      emit() {}, expose() {},
    });
    const requests = [];
    globalThis.frappe = { csrf_token: "test" };
    t.after(() => { delete globalThis.frappe; });
    t.mock.method(globalThis, "fetch", async (url, options) => {
      requests.push(JSON.parse(options.body));
      if (requests.length === 1) throw new TypeError("Lost response");
      return { ok: true, json: async () => ({ message: [{ name: "sent" }] }) };
    });

    edit("Hello");
    const pending = send();
    // The Textarea emits the same value on input and on change when disabled.
    edit("Hello");
    await pending;
    assert.equal(draft.text, "Hello");
    if (edited) edit("Updated");
    await send();
    assert.equal(requests.length, 2);
    assert.ok(requests.every((r) => /^[a-f0-9]{32}$/.test(r.client_id)));
    assert.equal(requests[0].client_id === requests[1].client_id, !edited);
    assert.equal(draft.text, "");
    assert.equal(draft.key, undefined);
  });
}

function setupSend(t, changes = {}) {
  globalThis.frappe = { csrf_token: "test" };
  t.after(() => { delete globalThis.frappe; });
  const draft = { text: "Hello", busy: false, files: [], record: null, ...changes };
  const emit = t.mock.fn();
  const composer = Composer.setup({ draft, people: [], channelId: "room" }, { emit, expose() {} });
  const reply = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => reply.promise);
  return { draft, emit, composer, reply, fetch };
}

test("attachment and document changes invalidate the retry ID", (t) => {
  const { draft, composer } = setupSend(t, { key: "first", record: { link_document: "note" } });
  const file = { name: "report.pdf" };
  composer.addFiles({ target: { files: [file] } });
  assert.equal(draft.key, undefined);
  assert.equal(draft.files[0].file, file);
  draft.key = "second";
  composer.removeFile(0);
  assert.equal(draft.key, undefined);
  assert.equal(draft.files.length, 0);
  draft.key = "third";
  composer.removeRecord();
  assert.equal(draft.key, undefined);
  assert.equal(draft.record, null);
});

test("pending text stays out of history and a socket echo supersedes it only for the sender's batch", async (t) => {
  const { draft, emit, composer, reply, fetch } = setupSend(t);
  const sending = composer.send();
  const rows = [];
  const preview = () => pendingText(draft, rows, "room", "me");
  assert.equal(preview(), "Hello");
  assert.equal(rows.length, 0);
  await composer.send();
  assert.equal(fetch.mock.callCount(), 1);
  const sent = { name: "server-id", message_batch_id: draft.key, owner: "me", channel_id: "room" };
  rows.push({ ...sent, channel_id: "elsewhere" }, { ...sent, owner: "someone" },
    { ...sent, message_batch_id: "other" });
  assert.equal(preview(), "Hello");
  rows.push(sent);
  assert.equal(preview(), "");
  assert.equal(draft.text, "Hello");
  assert.equal(emit.mock.callCount(), 0);
  reply.resolve(Response.json({ message: [sent] }));
  await sending;
  assert.deepEqual(emit.mock.calls[0].arguments, ["sent", "room", [sent]]);
  assert.equal(draft.text, "");
  assert.equal(draft.pendingText, "");
});

test("timeout keeps the retry key and draft even if the disabled field emits a blank change", async (t) => {
  const { draft, emit, composer, reply, fetch } = setupSend(t);
  const sending = composer.send();
  const key = draft.key;
  composer.edit("");
  reply.reject(new DOMException("Timed out", "TimeoutError"));
  await sending;
  assert.equal(draft.text, "Hello");
  assert.equal(draft.key, key);
  assert.equal(draft.pendingText, "");
  assert.equal(draft.busy, false);
  assert.match(composer.error.value, /unconfirmed/);
  assert.equal(emit.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 1);
});

for (const [kind, changes] of [
  ["linked document", { record: { link_doctype: "Note", link_document: "private" } }],
  ["attachment", { files: [{ uploaded: { file_url: "/private/files/one.txt" } }] }],
]) {
  test(kind + " waits for authorization and never appears as optimistic text", async (t) => {
    const { draft, emit, composer, reply } = setupSend(t, changes);
    const sending = composer.send();
    assert.ok(!draft.pendingText);
    reply.resolve(new Response(null, { status: 403 }));
    await sending;
    assert.equal(draft.text, "Hello");
    assert.equal(draft.pendingText, "");
    assert.equal(emit.mock.callCount(), 0);
  });
}

for (const withFile of [false, true]) {
  const step = withFile ? "before upload" : "at send time";
  test(`a document access warning ${step} keeps the draft and stops the send`, async (t) => {
    const record = { link_doctype: "Note", link_document: "private" };
    const files = withFile ? [{ file: { name: "notes.txt" } }] : [];
    const { draft, emit, composer, reply, fetch } = setupSend(t, { record, files });
    const showModal = t.mock.fn();
    composer.dialog.value = { showModal };
    const warning = withFile
      ? { total: 101, unknown: true }
      : { total: 1, blocked: ["reader"], can_share: true };

    const sending = composer.send();
    reply.resolve(Response.json({ message: withFile ? warning : { warning } }));
    await sending;

    assert.equal(fetch.mock.callCount(), 1);
    const method = withFile ? "audience" : "send_checked";
    assert.equal(fetch.mock.calls[0].arguments[0], "/api/method/raven_chat.access." + method);
    assert.equal(showModal.mock.callCount(), 1);
    assert.deepEqual(composer.warning.value, warning);
    assert.equal(emit.mock.callCount(), 0);
    assert.equal(draft.text, "Hello");
    assert.equal(draft.record, record);
    assert.equal(draft.files, files);
    assert.equal(draft.busy, false);
  });
}

test("an incomplete acknowledgement restores the draft and never emits a sent event", async (t) => {
  const { draft, emit, composer, reply } = setupSend(t);
  const sending = composer.send();
  reply.resolve(Response.json({ message: [{}] }));
  await sending;
  assert.equal(draft.text, "Hello");
  assert.equal(draft.pendingText, "");
  assert.match(composer.error.value, /unconfirmed/);
  assert.equal(emit.mock.callCount(), 0);
});

test("only the document tool loads Link and a failed load preserves the draft", async (t) => {
  const { composer, draft } = setupSend(t);
  const picker = registerHooks({
    resolve(name, context, next) {
      if (name === "@framework/ui") throw new Error("Offline");
      return next(name, context);
    },
  });
  t.after(() => picker.deregister());

  await composer.chooseTool("emoji");
  assert.equal(composer.error.value, "");
  await composer.chooseTool("record");
  assert.match(composer.error.value, /document picker/);
  assert.equal(draft.text, "Hello");
  await composer.chooseTool("format");
  assert.equal(composer.tool.value, "format");
});

for (const record of [null, { link_doctype: "Note", link_document: "doc" }]) {
  test("reply keeps the parent through send and clears on success" + (record ? " with a document" : ""), async t => {
    const { composer, draft, fetch, reply } = setupSend(t, { record, key: "previous" });
    composer.replyTo("parent");
    assert.equal(draft.key, undefined);
    const sent = composer.send();
    const [url, options] = fetch.mock.calls[0].arguments;
    const payload = JSON.parse(options.body);
    assert.equal(payload.linked_message, "parent");
    if (record) assert.ok(url.endsWith("raven_chat.access.send_checked"));
    else assert.equal(payload.is_reply, true);
    composer.replyTo("other");
    assert.equal(draft.replyTo, "parent");
    reply.resolve(Response.json({ message: [{ name: "saved" }] }));
    await sent;
    assert.equal(draft.replyTo, undefined);
  });
}

test("cancel reply preserves text and invalidates the retry key", t => {
  const { composer, draft } = setupSend(t, { replyTo: "parent", key: "retry" });
  composer.replyTo();
  assert.equal(draft.text, "Hello");
  assert.equal(draft.key, undefined);
  assert.equal(draft.replyTo, undefined);
});
