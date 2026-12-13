/** Desktop notifications while the signed-in Desk page is running. */
export function desktopAlerts(user, browser = window, page = document) {
  const supported = browser.isSecureContext && typeof browser.Notification === "function";
  const key = "raven_chat:desktop_alerts:" + user;
  const notifications = new Map();
  let optedIn = false;
  if (supported) {
    try {
      optedIn = browser.localStorage.getItem(key) === "on";
    } catch {
      // Users can still opt in for this page.
    }
  }

  const enabled = () => supported && optedIn && browser.Notification.permission === "granted";

  function close(id) {
    const item = notifications.get(id);
    if (!item) return;
    notifications.delete(id);
    browser.clearTimeout(item.timer);
    item.notification.close();
  }

  function clear() {
    for (const id of notifications.keys()) close(id);
  }

  async function toggle() {
    if (!supported) return "unavailable";
    if (enabled()) {
      optedIn = false;
      clear();
    } else {
      const permission = await browser.Notification.requestPermission().catch(() => "default");
      if (permission !== "granted") return permission;
      optedIn = true;
    }
    try {
      browser.localStorage.setItem(key, optedIn ? "on" : "off");
    } catch {
      // The preference applies for the lifetime of this page.
    }
    return optedIn ? "enabled" : "disabled";
  }

  function show(id, title, body, open, duration = 10000) {
    if (!enabled() || (!page.hidden && page.hasFocus())) return;
    close(id);
    try {
      const notification = new browser.Notification(title, { body, tag: key + ":" + id });
      const item = { notification, timer: browser.setTimeout(() => close(id), duration) };
      notifications.set(id, item);
      notification.onclick = () => {
        browser.focus();
        close(id);
        open();
      };
      notification.onclose = () => {
        if (notifications.get(id) === item) {
          browser.clearTimeout(item.timer);
          notifications.delete(id);
        }
      };
    } catch {
      // The in-Desk alert remains available if the OS blocks this notification.
    }
  }

  return { supported, enabled, toggle, show, close, clear };
}
