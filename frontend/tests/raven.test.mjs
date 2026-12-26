import assert from "node:assert/strict";
import test from "node:test";
import { conversationPins, drawerConversationFilter, drawerConversations, isAccessDenied, matchPreview, rpc } from "../services/raven.mjs";

test("history RPC distinguishes permission denial from transient errors", async (t) => {
  for (const status of [401, 403, 500]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status }));
    await assert.rejects(rpc("raven.api.chat_stream.get_messages"), (error) => {
      assert.equal(error.status, status);
      assert.equal(isAccessDenied(error), status !== 500);
      return true;
    });
    fetch.mock.restore();
  }
  assert.equal(isAccessDenied(new Error("offline")), false);
});

test("lists joined channels and direct messages with their own unread counts", () => {
  const dm = { name: "dm", is_direct_message: 1, member_id: "dm-membership" };
  const team = { name: "team", is_direct_message: 0, member_id: "team-membership" };
  const archived = { name: "old", member_id: "old-membership", is_archived: 1 };
  const unjoined = { name: "unjoined", type: "Public", member_id: null };
  const counts = [
    { name: "dm", unread_count: "2" },
    { name: "team", unread_count: 4 },
    { name: "old", unread_count: 5 },
    { name: "unjoined", unread_count: 6 },
  ];

  assert.deepEqual(drawerConversations([dm, team, archived, unjoined], counts), {
    channels: [dm, team],
    unread: { dm: 2, team: 4 },
  });
});

test("unread filter scopes conversations and the count to the active tab", () => {
  const dm = { name: "dm", is_direct_message: 1 };
  const readDm = { name: "read-dm", is_direct_message: 1 };
  const team = { name: "team", is_direct_message: 0 };
  const readTeam = { name: "read-team", is_direct_message: 0 };
  const channels = [dm, readDm, team, readTeam];

  assert.deepEqual(drawerConversationFilter(channels, { dm: 3, team: 2 }, "messages", true), {
    channels: [dm],
    unreadCount: 1,
  });
  assert.deepEqual(drawerConversationFilter(channels, { dm: 3, team: 2 }, "channels", false), {
    channels: [team, readTeam],
    unreadCount: 1,
  });
  assert.deepEqual(drawerConversationFilter(channels, { dm: 3 }, "channels", true), {
    channels: [],
    unreadCount: 0,
  });
});

test("message previews include the literal match and nearby text", () => {
  const preview = matchPreview("  Earlier\nHe said HY in the chat.  ", "hy");
  assert.deepEqual(preview, { before: "Earlier He said ", match: "HY", after: " in the chat." });
  assert.equal(matchPreview("Hello [a.b] world", "[a.b]").match, "[a.b]");
  assert.equal(matchPreview("a".repeat(170) + "hy", "hy").before, "…" + "a".repeat(38));
});

const sendRoute = "raven.api.raven_message.send_message_with_attachments";
const deadlock = (status = 500) => Response.json({ exc_type: "QueryDeadlockError" }, { status });

function sendFixture(t, responses) {
  const attempts = [];
  const delays = [];
  globalThis.frappe = { csrf_token: "test" };
  t.after(() => { delete globalThis.frappe; });
  t.mock.method(globalThis, "setTimeout", (fn, delay) => {
    if (delay >= 15_000) return;
    delays.push(delay);
    queueMicrotask(fn);
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { signal, ...request } = options;
    assert.equal(signal.aborted, false);
    attempts.push([url, structuredClone(request)]);
    return responses.shift()();
  });
  return { attempts, delays };
}

for (const method of [sendRoute, "raven_chat.access.send_checked", "raven_chat.access.send_protected"]) {
  test(method + " retries a rolled-back deadlock with the original batch", async (t) => {
    const args = { client_id: "batch", channel_id: "room", content: "Hi" };
    const { attempts, delays } = sendFixture(t, [
      () => { args.content = "changed"; args.client_id = ""; return deadlock(); },
      () => deadlock(508),
      () => Response.json({ message: [{ name: "sent" }] }),
    ]);
    assert.deepEqual(await rpc(method, args, true), [{ name: "sent" }]);
    assert.equal(attempts.length, 3);
    assert.equal(JSON.parse(attempts[0][1].body).content, "Hi");
    assert.deepEqual(attempts[1], attempts[0]);
    assert.deepEqual(attempts[2], attempts[0]);
    assert.equal(delays.length, 2);
    assert.ok(delays.every((delay) => delay > 0));
  });
}

test("a retry respects a fresh access denial or audience warning", async (t) => {
  const warning = { warning: { blocked: ["other"] } };
  const { attempts } = sendFixture(t, [
    () => deadlock(), () => Response.json({}, { status: 403 }),
    () => deadlock(), () => Response.json({ message: warning }),
  ]);
  await assert.rejects(rpc(sendRoute, { client_id: "one" }, true), { status: 403 });
  assert.deepEqual(await rpc("raven_chat.access.send_checked", { client_id: "two" }, true), warning);
  assert.equal(attempts.length, 4);
});

test("other writes, missing IDs, non-deadlock failures and ambiguous results are never retried", async (t) => {
  const cases = [
    ["raven.api.raven_poll.create_poll", "id", () => deadlock()],
    ["raven.api.raven_message.delete_messages", "id", () => deadlock()],
    [sendRoute, "", () => deadlock()],
    [sendRoute, "id", () => Response.json({ exc_type: "PermissionError" }, { status: 500 })],
    [sendRoute, "id", () => new Response("Unavailable", { status: 500 })],
    [sendRoute, "id", () => deadlock(403)],
    [sendRoute, "id", () => { throw new TypeError("Response lost"); }],
  ];
  const { attempts, delays } = sendFixture(t, cases.map(([, , response]) => response));
  for (const [method, client_id] of cases) await assert.rejects(rpc(method, { client_id }, true));
  assert.equal(attempts.length, cases.length);
  assert.equal(delays.length, 0);
});

test("persistent send contention stops after five bounded waits and surfaces the failure", async (t) => {
  const { attempts, delays } = sendFixture(t, Array.from({ length: 6 }, () => () => deadlock()));
  await assert.rejects(rpc(sendRoute, { client_id: "batch" }, true), { status: 500 });
  assert.equal(attempts.length, 6);
  assert.equal(delays.length, 5);
  assert.ok(delays.reduce((a, b) => a + b) <= 8000);
});

test("pin order preserves recency within groups and respects unread and tab filters", () => {
  const channels = ["a", "b", "c", "d", "team"].map(name => ({ name, is_direct_message: name !== "team" }));
  const pins = new Set(["team", "d", "b", "removed"]);
  const list = (mode, unread) => drawerConversationFilter(channels, { a: 2, d: 1 }, mode, unread, pins);
  assert.deepEqual(list("messages", false).channels.map(row => row.name), ["b", "d", "a", "c"]);
  assert.deepEqual(list("messages", true), { channels: [channels[3], channels[0]], unreadCount: 2 });
  assert.deepEqual(list("channels", false).channels, [channels[4]]);
  assert.equal(channels[0].name, "a");
});

test("Raven favorites use only the current user and skip stale toggles", async t => {
  globalThis.frappe = { csrf_token: "test" };
  t.after(() => { delete globalThis.frappe; });
  let pinned = false;
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") {
      assert.equal(url, "/api/method/raven.api.raven_channel.toggle_pinned_channel");
      assert.deepEqual(JSON.parse(options.body), { channel_id: "dm" });
      pinned = !pinned;
    } else assert.equal(url.split("?")[0], "/api/method/raven.api.raven_users.get_current_raven_user");
    return Response.json({ message: { pinned_channels: pinned ? [{ channel_id: "dm" }] : [] } });
  });
  assert.equal((await conversationPins("dm", true)).has("dm"), true);
  assert.equal((await conversationPins("dm", true)).has("dm"), true);
  assert.equal((await conversationPins("dm", false)).size, 0);
  assert.equal(fetch.mock.callCount(), 5);
});

test("unavailable favorites never trigger a toggle", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ message: {} }));
  await assert.rejects(conversationPins("dm", true));
  assert.equal(fetch.mock.callCount(), 1);
});
