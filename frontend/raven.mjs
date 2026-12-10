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

export function bindChatTab(root, launcher, user, togglePanel) {
  const storageKey = "raven_chat:tab:" + user;
  let position = { side: "right", height: 0.5 };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (
      saved &&
      ["left", "right"].includes(saved.side) &&
      Number.isFinite(saved.height)
    ) {
      position = {
        side: saved.side,
        height: Math.max(0, Math.min(1, saved.height)),
      };
    }
  } catch {
    // The tab still works when browser storage is unavailable.
  }

  function positionBesideNavigation() {
    // Below the Desk breakpoint, navigation opens as a temporary drawer.
    let edge = 0;
    if (window.matchMedia("(min-width: 768px)").matches) {
      const sidebar = document.querySelector(".body-sidebar-container");
      const dock = document.querySelector("body.dock-pinned #desk-dock");
      edge = Math.max(
        0,
        sidebar?.getBoundingClientRect().right || 0,
        dock?.getBoundingClientRect().right || 0
      );
    }
    root.style.setProperty(
      "--rdc-left-offset",
      (edge ? Math.ceil(edge) + 12 : 0) + "px"
    );
  }

  function place({ side, height }) {
    if (side === "left" && root.dataset.side !== side)
      positionBesideNavigation();
    root.dataset.side = side;
    root.style.setProperty("--rdc-tab-height", height * 100 + "dvh");
  }

  function save(next) {
    position = next;
    place(position);
    try {
      localStorage.setItem(storageKey, JSON.stringify(position));
    } catch {
      /* Position is retained for the current page. */
    }
  }

  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let pointer;
  let dragged = false;
  launcher.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      dragged = false;
      pointer = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        offset:
          event.clientY -
          (launcher.getBoundingClientRect().top + launcher.offsetHeight / 2),
      };
      launcher.setPointerCapture(event.pointerId);
    },
    { signal }
  );

  function dropPosition(event) {
    return {
      side: event.clientX < window.innerWidth / 2 ? "left" : "right",
      height: Math.max(
        0,
        Math.min(1, (event.clientY - pointer.offset) / window.innerHeight)
      ),
    };
  }

  launcher.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId !== pointer?.id) return;
      if (
        !dragged &&
        Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 8
      )
        return;
      dragged = true;
      root.classList.add("rdc-dragging");
      place(dropPosition(event));
    },
    { signal }
  );
  launcher.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId !== pointer?.id) return;
      if (dragged) save(dropPosition(event));
      pointer = undefined;
      root.classList.remove("rdc-dragging");
    },
    { signal }
  );
  launcher.addEventListener(
    "lostpointercapture",
    (event) => {
      if (event.pointerId !== pointer?.id) return;
      pointer = undefined;
      root.classList.remove("rdc-dragging");
      place(position);
    },
    { signal }
  );
  launcher.addEventListener(
    "click",
    (event) => {
      if (!dragged || event.detail === 0) togglePanel();
      dragged = false;
    },
    { signal }
  );
  const navigationObserver = new ResizeObserver(positionBesideNavigation);
  for (const navigation of document.querySelectorAll(
    ".body-sidebar-container, #desk-dock"
  )) {
    navigationObserver.observe(navigation);
  }
  window.addEventListener("resize", positionBesideNavigation, { signal });
  const bodyObserver = new MutationObserver(positionBesideNavigation);
  bodyObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"],
  });
  place(position);
  return () => {
    lifecycle.abort();
    navigationObserver.disconnect();
    bodyObserver.disconnect();
  };
}
