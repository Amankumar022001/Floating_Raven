import assert from "node:assert/strict";
import test from "node:test";
import { drawerConversationFilter, drawerConversations, matchPreview } from "../services/raven.mjs";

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
