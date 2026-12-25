import assert from "node:assert/strict";
import test from "node:test";
import { effectScope, nextTick, ref } from "vue";
import { useMessageSearch } from "../composables/useMessageSearch.mjs";
import { rpc, uploadAttachment } from "../services/raven.mjs";

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

for (const [kind, budget, request] of [
  ["read", 15_000, () => rpc("raven_chat.search.messages", { query: "test" })],
  ["send", 30_000, () => rpc("raven_chat.access.send_checked", { client_id: "batch" }, true)],
  ["upload", 120_000, () => uploadAttachment(new File(["hello"], "hello.txt"))],
]) {
  test(kind + " times out without replay, including during body reads", async (t) => {
    globalThis.frappe = { csrf_token: "test" };
    t.after(() => { delete globalThis.frappe; });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const fetch = t.mock.method(globalThis, "fetch", async (_, { signal }) => {
      if (kind === "read") return waitForAbort(signal);
      return { ok: true, json: () => waitForAbort(signal) };
    });
    const pending = request();
    await Promise.resolve();
    const signal = fetch.mock.calls[0].arguments[1].signal;
    t.mock.timers.tick(budget - 1);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    await assert.rejects(pending, { name: "TimeoutError" });
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test("completed requests release their deadline and abort listener", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cancel = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ message: "done" }));
  assert.equal(await rpc("read", {}, false, cancel.signal), "done");
  cancel.abort();
  t.mock.timers.tick(120_000);
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, false);
});

test("search cancels on replacement, access change and disposal without surfacing stale errors", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  t.after(() => scope.stop());
  const query = ref("");
  const revision = ref(0);
  const search = scope.run(() => useMessageSearch(query, ref(false), revision));
  const signals = [];
  t.mock.method(globalThis, "fetch", (_, { signal }) => {
    signals.push(signal);
    return waitForAbort(signal);
  });
  query.value = "first";
  await nextTick();
  t.mock.timers.tick(300);
  query.value = "second";
  await nextTick();
  assert.equal(signals[0].aborted, true);
  t.mock.timers.tick(300);
  revision.value++;
  await nextTick();
  assert.equal(signals[1].aborted, true);
  t.mock.timers.tick(300);
  scope.stop();
  assert.equal(signals[2].aborted, true);
  await new Promise(setImmediate);
  assert.deepEqual(search.searchHits.value, []);
  assert.notEqual(search.searchState.value, "error");
});

test("a cancelled search never starts a request", async (t) => {
  const controller = new AbortController();
  controller.abort();
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
  await assert.rejects(rpc("search", {}, false, controller.signal), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 0);
});
