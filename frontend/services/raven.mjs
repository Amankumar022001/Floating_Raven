const batchSends = new Set([
  "raven.api.raven_message.send_message_with_attachments",
  "raven_chat.access.send_checked",
  "raven_chat.access.send_protected",
]);

const readTimeout = 15_000;
const writeTimeout = 30_000;
const uploadTimeout = 120_000;

async function request(method, options, timeout, { signal, retryBatch = false, query } = {}) {
  const url = "/api/method/" + method + (query ? "?" + new URLSearchParams(query) : "");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) throw signal.reason;
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Request timed out", "TimeoutError"));
  }, timeout);

  try {
    const init = { ...options, signal: controller.signal };
    let response = await fetch(url, init);
    // Only a confirmed deadlock guarantees rollback. Never replay a timeout.
    if (retryBatch && !response.ok) {
      for (const base of [100, 200, 400, 800, 1000]) {
        if (response.status !== 500 && response.status !== 508) break;
        const failure = await response.json().catch(() => null);
        if (failure?.exc_type !== "QueryDeadlockError") break;
        await new Promise((resolve) => setTimeout(resolve, base * (1 + 2 * Math.random())));
        controller.signal.throwIfAborted();
        response = await fetch(url, init);
      }
    }
    if (!response.ok) throw Object.assign(new Error(method), { status: response.status });
    return (await response.json()).message;
  } catch (error) {
    // Aborting a partially read response can surface a generic AbortError.
    throw controller.signal.reason ?? error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

export const rpc = async (method, args = {}, write = false, signal) => {
  if (!write) return request(method, {}, readTimeout, { signal, query: args });
  return request(method, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Frappe-CSRF-Token": frappe.csrf_token,
    },
    body: JSON.stringify(args),
  }, writeTimeout, {
    signal,
    retryBatch: batchSends.has(method) && typeof args?.client_id === "string" && args.client_id.trim(),
  });
};

export const api = (method, args, write) =>
  rpc("raven.api." + method, args, write);

export function isAccessDenied(error) {
  return error?.status === 401 || error?.status === 403;
}

export function hasDocumentLink(message) {
  if (message.raven_chat_restricted === 1) return true;
  if (message.link_doctype && message.link_document) return true;
  const data = message.json;
  try {
    return Boolean((typeof data === "string" ? JSON.parse(data) : data)?.raven_chat_document);
  } catch {
    return false;
  }
}

export function drawerConversations(results, counts) {
  const channels = results.filter((channel) => channel.member_id && !channel.is_archived);
  const joined = new Set(channels.map((channel) => channel.name));
  const unread = Object.fromEntries(
    counts.filter((row) => joined.has(row.name)).map((row) => [row.name, Number(row.unread_count)])
  );
  return { channels, unread };
}

export function drawerConversationFilter(channels, unread, mode, unreadOnly) {
  const matching = channels.filter(
    (channel) => Boolean(channel.is_direct_message) === (mode === "messages"),
  );
  const unreadChannels = matching.filter((channel) => unread[channel.name] > 0);
  return { channels: unreadOnly ? unreadChannels : matching, unreadCount: unreadChannels.length };
}

export function matchPreview(content, term) {
  const text = (content || "").replace(/\s+/g, " ").trim();
  const index = text.toLowerCase().indexOf(term.toLowerCase());
  if (index < 0) return { before: text.slice(0, 140), match: "", after: "" };
  const start = Math.max(0, index - 38);
  const end = Math.min(text.length, index + term.length + 90);
  return {
    before: (start ? "…" : "") + text.slice(start, index),
    match: text.slice(index, index + term.length),
    after: text.slice(index + term.length, end) + (end < text.length ? "…" : ""),
  };
}

export function details(value) {
  if (typeof value !== "string") return value || {};
  try {
    return JSON.parse(value) || {};
  } catch {
    return {};
  }
}

export function excerpt(message) {
  return (
    (message.content || "").trim() ||
    (message.message_type === "Text" ? "" : message.message_type) ||
    ""
  );
}

function escapeHTML(text) {
  return text.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[character])
  );
}

export function messageHTML(text, people) {
  const tokens =
    /(@[^\s]+)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|`([^`\n]+)`|(\n)/g;
  let html = "<p>";
  let cursor = 0;
  for (const token of text.matchAll(tokens)) {
    html += escapeHTML(text.slice(cursor, token.index));
    const [raw, mention, bold, italic, strike, code, newline] = token;
    const person = mention && people.get(mention.slice(1));
    if (person) {
      const label = escapeHTML(person.full_name || person.name);
      html +=
        '<span class="mention" data-type="userMention" data-id="' +
        escapeHTML(person.name) +
        '" data-label="' +
        label +
        '">@' +
        label +
        "</span>";
    } else if (bold) html += "<strong>" + escapeHTML(bold) + "</strong>";
    else if (italic) html += "<em>" + escapeHTML(italic) + "</em>";
    else if (strike) html += "<s>" + escapeHTML(strike) + "</s>";
    else if (code) html += "<code>" + escapeHTML(code) + "</code>";
    else html += newline ? "<br>" : escapeHTML(raw);
    cursor = token.index + raw.length;
  }
  return html + escapeHTML(text.slice(cursor)) + "</p>";
}

export async function uploadAttachment(file) {
  const body = new FormData();
  body.append("file", file);
  body.append("is_private", "1");
  const message = await request("upload_file", {
    method: "POST",
    headers: { "X-Frappe-CSRF-Token": frappe.csrf_token },
    body,
  }, uploadTimeout);
  return { file_url: message.file_url, file_size: message.file_size };
}

export function messageBody(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = document.createDocumentFragment();
  const allowed = new Set([
    "BR",
    "P",
    "STRONG",
    "B",
    "EM",
    "I",
    "S",
    "DEL",
    "CODE",
    "PRE",
    "UL",
    "OL",
    "LI",
    "BLOCKQUOTE",
  ]);
  function copy(node, parent) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(node.textContent));
      return;
    }
    if (
      node.nodeType !== Node.ELEMENT_NODE ||
      ["SCRIPT", "STYLE", "IFRAME", "OBJECT", "SVG", "MATH"].includes(
        node.tagName
      )
    )
      return;
    const mention =
      node.tagName === "SPAN" && node.dataset.type === "userMention";
    if (allowed.has(node.tagName) || mention) {
      const child = document.createElement(
        mention ? "span" : node.tagName.toLowerCase()
      );
      if (mention) child.className = "rdc-mention";
      parent.append(child);
      parent = child;
    }
    for (const child of node.childNodes) copy(child, parent);
  }
  for (const child of template.content.childNodes) copy(child, fragment);
  return fragment;
}

export const emoji = [
	0x1f604, 0x1f602, 0x1f642, 0x1f914, 0x1f44d, 0x1f44f, 0x1f389, 0x1f64f, 0x2764, 0x2705,
].map((code) => String.fromCodePoint(code));

// Only offer inline editing when the composer can round-trip the existing markup.
export function editableDraft(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const marks = { STRONG: "**", EM: "*", S: "~~", CODE: String.fromCodePoint(96) };
  let text = "";
  for (const child of template.content.firstChild?.childNodes || []) {
    if (child.nodeType === 3) text += child.textContent;
    else if (child.nodeName === "BR") text += "\n";
    else if (marks[child.nodeName]) {
      const mark = marks[child.nodeName];
      text += mark + child.textContent + mark;
    } else return null;
  }
  const check = document.createElement("template");
  check.innerHTML = messageHTML(text, new Map());
  return text.trim() && check.innerHTML === template.innerHTML ? text : null;
}

export function editMessage(name, draft) {
  if (!draft.trim()) throw new Error("Empty message");
  return rpc("frappe.client.set_value", {
    doctype: "Raven Message", name, fieldname: "text", value: messageHTML(draft, new Map()),
  }, true);
}

export function removeMessage(name) {
  return api("raven_message.delete_messages", { message_ids: [name] }, true);
}

export function toggleReaction(message_id, key, item) {
  const args = { message_id, reaction: item?.reaction || key, is_custom: Boolean(item?.is_custom) };
  if (args.is_custom) args.emoji_name = key;
  return api("reactions.react", args, true);
}
