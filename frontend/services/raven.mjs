export const rpc = async (method, args = {}, write = false) => {
  const url = "/api/method/" + method;
  const response = await fetch(
    write ? url : url + "?" + new URLSearchParams(args),
    write
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Frappe-CSRF-Token": frappe.csrf_token,
          },
          body: JSON.stringify(args),
        }
      : {}
  );
  if (!response.ok) throw new Error(method);
  return (await response.json()).message;
};

export const api = (method, args, write) =>
  rpc("raven.api." + method, args, write);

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
  const response = await fetch("/api/method/upload_file", {
    method: "POST",
    headers: { "X-Frappe-CSRF-Token": frappe.csrf_token },
    body,
  });
  if (!response.ok) throw new Error("upload_file");
  const { message } = await response.json();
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
