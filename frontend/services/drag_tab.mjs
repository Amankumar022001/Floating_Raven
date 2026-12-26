export function bindChatTab(root, launcher, user, togglePanel) {
  const phone = window.matchMedia("(width < 768px)");
  let mobile, storageKey, position;

  function restore() {
    mobile = phone.matches;
    storageKey = (mobile ? "raven_chat:bubble:" : "raven_chat:tab:") + user;
    position = { side: "right", height: mobile ? 1 : 0.5 };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved && ["left", "right"].includes(saved.side) && Number.isFinite(saved.height)) {
        position = { side: saved.side, height: Math.max(0, Math.min(1, saved.height)) };
      }
    } catch {
      // Keep the default when storage is unavailable.
    }
    place(position);
  }

  function positionBesideNavigation() {
    // Below the Desk breakpoint, navigation opens as a temporary drawer.
    let edge = 0;
    if (!mobile) {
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
  function listen(type, handler) {
    launcher.addEventListener(type, handler, { signal });
  }

  listen("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    dragged = false;
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      offset: event.clientY - (launcher.getBoundingClientRect().top + launcher.offsetHeight / 2),
    };
    launcher.setPointerCapture(event.pointerId);
  });

  function dropPosition(event) {
    return {
      side: event.clientX < window.innerWidth / 2 ? "left" : "right",
      height: Math.max(
        0,
        Math.min(1, (event.clientY - pointer.offset) / window.innerHeight)
      ),
    };
  }

  listen("pointermove", (event) => {
    if (event.pointerId !== pointer?.id) return;
    if (!dragged && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 8) return;
    dragged = true;
    root.classList.add("rdc-dragging");
    if (mobile) root.style.setProperty("--rdc-drag-x", event.clientX + "px");
    place(dropPosition(event));
  });

  function finishDrag(event) {
    if (event.pointerId !== pointer?.id) return;
    const cancelled = event.type === "lostpointercapture";
    if (dragged && !cancelled) save(dropPosition(event));
    pointer = undefined;
    root.classList.remove("rdc-dragging");
    if (cancelled) place(position);
  }
  listen("pointerup", finishDrag);
  listen("lostpointercapture", finishDrag);
  listen("click", (event) => {
    if (!dragged || event.detail === 0) togglePanel();
    dragged = false;
  });
  const navigationObserver = new ResizeObserver(positionBesideNavigation);
  for (const navigation of document.querySelectorAll(
    ".body-sidebar-container, #desk-dock"
  )) {
    navigationObserver.observe(navigation);
  }
  window.addEventListener("resize", () => {
    if (mobile !== phone.matches) {
      pointer = undefined;
      root.classList.remove("rdc-dragging");
      restore();
    }
    positionBesideNavigation();
  }, { signal });
  const bodyObserver = new MutationObserver(positionBesideNavigation);
  bodyObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"],
  });
  restore();
  return () => {
    lifecycle.abort();
    navigationObserver.disconnect();
    bodyObserver.disconnect();
  };
}
