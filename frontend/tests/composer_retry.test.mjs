import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { compileScript, parse } from "vue/compiler-sfc";

// Exercise the actual setup code and RPC. Node has no DOM for the visual controls.
const file = new URL("../components/Composer.vue", import.meta.url);
const { descriptor } = parse(readFileSync(file, "utf8"), { filename: file.pathname });
const setup = compileScript(descriptor, { id: "composer-retry" });
const loader = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL === file.href && ["frappe-ui", "@framework/ui"].includes(name)) {
      const controls = "export const Button={}, Checkbox={}, ErrorMessage={}, Textarea={}, TextInput={}, Link={};";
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
