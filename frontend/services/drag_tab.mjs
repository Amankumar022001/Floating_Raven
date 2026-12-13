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
