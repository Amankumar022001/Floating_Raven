const id = (value) => typeof value === "string" && value.trim().length > 0;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);

// Frappe returns a field-filtered document. Only merge the fields changed by
// this text edit. Incomplete responses must use the normal batch recovery.
export function savedEditPatch(row, saved) {
  if (!record(saved) || saved.doctype !== "Raven Message" ||
      saved.name !== row.name || saved.channel_id !== row.channel_id ||
      !id(saved.text) || typeof saved.content !== "string" ||
      !id(saved.modified) || !Number.isFinite(Date.parse(saved.modified)) ||
      ![1, true].includes(saved.is_edited)) return null;
  const { text, content, modified, is_edited } = saved;
  return { text, content, modified, is_edited };
}

export function reactionEntries(raw) {
  try {
    const data = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!record(data)) return null;
    const entries = Object.entries(data);
    for (const [key, item] of entries) {
      if (!id(key) || !record(item) || !id(item.reaction) || !Array.isArray(item.users) ||
          !item.users.every(id) || item.count !== item.users.length || item.count < 1) return null;
    }
    return entries;
  } catch {
    return null;
  }
}

function validDetails(message, channel, name) {
  if (!record(message)) return false;
  if (message.modified != null && !Number.isFinite(Date.parse(message.modified))) return false;
  if ("name" in message && message.name !== name) return false;
  if ("channel_id" in message && message.channel_id !== channel) return false;
  for (const field of ["text", "content", "file", "poll_id", "message_type", "modified"]) {
    if (message[field] != null && typeof message[field] !== "string") return false;
  }
  return !message.message_reactions || Boolean(reactionEntries(message.message_reactions));
}

// The socket may echo a send before the HTTP response. Only the server row
// belongs in history. Never deduplicate real rows by batch or message text.
export function pendingText(draft, rows, channel, owner) {
  if (!draft?.pendingText || !draft.key) return "";
  return rows.some((row) => row.channel_id === channel && row.owner === owner &&
    row.message_batch_id === draft.key) ? "" : draft.pendingText;
}

// The reconnect banner temporarily reduces the height available to messages.
export function nearBottom(box, bannerHeight = 0) {
  return box.scrollHeight - box.clientHeight - box.scrollTop - bannerHeight <= 24;
}

// One instance per displayed conversation. A send response and its socket echo
// share a Raven name. Each attachment in the same client batch has its own name.
export function messageWindow(channel) {
  const deleted = new Set();
  let pending = null;

  function apply(rows, kind, event, detached = false) {
    const name = event?.message_id;
    if (!id(name) || event.channel_id !== channel) return "ignored";
    const index = rows.findIndex((row) => row.name === name);
    const row = rows[index];
    const details = event.message_details;
    if (kind === "message_deleted") {
      deleted.add(name);
      if (!row) return "ignored";
      rows.splice(index, 1);
      return "deleted";
    }
    if (deleted.has(name)) return "ignored";
    if (kind === "message_created") {
      if (detached || row) return "ignored";
      if (details?.channel_id && details.channel_id !== channel) return "ignored";
      if (details?.name && details.name !== name) return "ignored";
      if (!validDetails(details, channel, name) || details.name !== name ||
          details.channel_id !== channel || !id(details.owner) || !id(details.message_type) ||
          !id(details.creation) || !Number.isFinite(Date.parse(details.creation))) return "recover";
      let position = rows.length;
      while (position) {
        const previous = rows[position - 1];
        if (previous.creation < details.creation ||
            (previous.creation === details.creation && previous.name < name)) break;
        position--;
      }
      rows.splice(position, 0, { ...details });
      return "created";
    }
    if (!row) return "ignored";
    if (kind === "message_edited") {
      if (!validDetails(details, channel, name) || !Object.keys(details).length ||
          "creation" in details || "owner" in details || Object.hasOwn(details, "__proto__")) return "recover";
      if (details.modified && row.modified && details.modified <= row.modified) return "ignored";
      // Reaction snapshots have their own event stream and do not advance modified.
      const reactions = row.message_reactions;
      Object.assign(row, details);
      if (reactions != null) row.message_reactions = reactions;
    } else if (kind === "message_reacted") {
      if (!reactionEntries(event.reactions)) return "recover";
      row.message_reactions = event.reactions;
    } else if (kind === "poll_update" && id(event.poll_id) && event.poll_id === row.poll_id) {
      row.pollRevision = (row.pollRevision || 0) + 1;
    } else return "ignored";
    return "updated";
  }

  return {
    begin() {
      pending = [];
    },
    receive(rows, kind, event, detached) {
      if (pending && event?.channel_id === channel && id(event.message_id)) {
        pending.push([kind, event]);
      }
      return apply(rows, kind, event, detached);
    },
    finish(page, detached) {
      const rows = page.filter((row) => !deleted.has(row.name)).reverse();
      for (const [kind, event] of pending || []) apply(rows, kind, event, detached);
      pending = null;
      return rows;
    },
    async reconcile(rows, api, current, target, beforeMerge) {
      const original = rows.map((row) => row.name);
      const events = [];
      pending = events;
      const valid = () => current() && pending === events;
      try {
        const page = await recoverPage(channel, original, target, api, valid);
        if (!valid()) return;
        const server = new Map(page.messages.map((row) => [row.name, row]));
        beforeMerge();
        // Only the rows present at request time are covered by this snapshot.
        for (const name of original) {
          if (server.has(name)) continue;
          if (target) {
            // A shifted search window can exclude an existing row.
            const index = rows.findIndex((row) => row.name === name);
            if (index >= 0) rows.splice(index, 1);
          } else {
            apply(rows, "message_deleted", { channel_id: channel, message_id: name });
          }
        }
        const existing = new Map(rows.map((row) => [row.name, row]));
        for (const row of server.values()) {
          const local = existing.get(row.name);
          if (!local) {
            apply(rows, "message_created", {
              channel_id: channel, message_id: row.name, message_details: row,
            });
          } else if (!local.modified || !row.modified || row.modified >= local.modified) {
            // Reactions can change without a new modified timestamp.
            Object.assign(local, row);
          }
        }
        for (const [kind, event] of events) apply(rows, kind, event, Boolean(target));
        return page;
      } finally {
        if (pending === events) pending = null;
      }
    },
    cancel() {
      pending = null;
    },
  };
}

// Native chat_stream returns newest first, including any batch crossing the edge.
// Loading history must not move the read position. Only visible messages count.
export function loadMessagePage(api, channel, target) {
  return api("chat_stream.get_messages", {
    channel_id: channel, limit: 40, update_last_visit: false,
    ...(target ? { base_message: target } : {}),
  });
}

async function recoverPage(channel, names, target, api, current) {
  const args = { channel_id: channel, update_last_visit: false };
  const messages = [];
  const cursors = new Set();
  let index = 0;
  let anchor = names[0];
  while (anchor && current() && !target) {
    if (cursors.has(anchor)) throw new Error("Recovery cursor did not advance");
    cursors.add(anchor);
    const page = await api("chat_stream.get_newer_messages", {
      ...args, from_message: anchor, include_from_message: true, limit: 300,
    });
    if (!current()) return;
    validatePage(channel, page);
    if (!page.messages.length) {
      // An inclusive request with no rows means the anchor was deleted.
      if (messages.length) throw new Error("Recovery cursor disappeared");
      anchor = names[++index];
      continue;
    }
    if (page.messages.at(-1).name !== anchor) throw new Error("Unexpected recovery anchor");
    messages.push(...page.messages.slice().reverse());
    if (!page.has_new_messages) return { ...page, messages };
    const next = page.messages[0].name;
    messages.pop();
    anchor = next;
  }
  if (!current()) return;
  const page = await loadMessagePage(api, channel, target);
  validatePage(channel, page);
  return { ...page, messages: page.messages.slice().reverse() };
}

function validatePage(channel, page) {
  if (!Array.isArray(page?.messages) || typeof page.has_new_messages !== "boolean" || page.messages.some((row) =>
    !row || row.channel_id !== channel || !id(row.name) || !id(row.creation) ||
    !id(row.owner) || !id(row.message_type) || !validDetails(row, channel, row.name)
  )) throw new Error("Invalid recovery page");
}
