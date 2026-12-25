const unreadEvent = "raven:unread_channel_count_updated";
const userType = "Raven User";
const channelType = "Raven Channel";

const bindings = new WeakMap();

// Without a safe observer, receive events but leave Desk's rooms alone.
function observeOutgoing(socket, observe) {
  if (typeof socket.onAnyOutgoing !== "function" || typeof socket.offAnyOutgoing !== "function" ||
      typeof socket.listenersAnyOutgoing !== "function") return null;

  const off = socket.offAnyOutgoing.bind(socket);
  const listeners = socket.listenersAnyOutgoing.bind(socket);
  let outgoing;
  function detach() {
    try {
      off(observe);
    } catch {
      // Socket.IO documents this live list for removing individual listeners.
      outgoing ??= listeners();
      const index = outgoing.indexOf(observe);
      if (index !== -1) outgoing.splice(index, 1);
    }
  }

  try {
    if (!Array.isArray(listeners())) return null;
    socket.onAnyOutgoing(observe);
    outgoing = listeners();
    return detach;
  } catch {
    // Registration may have thrown after adding our callback.
    detach();
    return null;
  }
}

export function bindRealtime(realtime, onUnread, onReconnect, list = globalThis.cur_list, onMessage, setState = () => {}, onAccessChange, onMembershipRemoved) {
  const socket = realtime.socket;
  if (!socket) {
    setState("offline");
    return { select() {}, dispose() {} };
  }
  const previous = bindings.get(socket);
  previous?.dispose();
  setState(socket.connected ? "connected" : "reconnecting");

  let active = null;
  let connected = false;
  let disposed = false;
  let sending = false;
  let ownedChannel = null;
  let ownsUsers = false;
  let sharedUsers = previous?.sharedUsers || (list?.doctype === userType && list.realtime_events_setup);
  const sharedChannels = previous?.sharedChannels ?? new Set();

  // Desk's doc_subscribe throttles rapid switches and tracks open forms.
  // Use the same permission-checked events as Raven without changing that registry.
  function send(event, channel) {
    if (!detach) return;
    if (event === "doc_unsubscribe" && ownedChannel !== channel) return;
    if (event === "doctype_unsubscribe" && !ownsUsers) return;
    sending = true;
    try {
      if (channel) realtime.emit(event, channelType, channel);
      else if (event === "doctype_subscribe") realtime.doctype_subscribe(userType);
      else realtime.doctype_unsubscribe(userType);
      if (channel) ownedChannel = event === "doc_subscribe" ? channel : null;
      else ownsUsers = event === "doctype_subscribe";
    } finally {
      sending = false;
    }
  }

  // Desk shares this socket. A list or form can join or leave while we're mounted.
  function observe(event, type, name) {
    if (disposed || sending) return;
    if (type === userType && event === "doctype_subscribe") {
      sharedUsers = true;
      ownsUsers = false;
    }
    if (type === channelType && event === "doc_subscribe") {
      sharedChannels.add(name);
      if (name === ownedChannel) ownedChannel = null;
    }
    if (type === userType && event === "doctype_unsubscribe") {
      ownsUsers = false;
      sharedUsers = false;
      queueMicrotask(() => {
        if (connected && !sharedUsers) send("doctype_subscribe");
      });
    }
    if (type === channelType && event === "doc_unsubscribe") {
      if (name === ownedChannel) ownedChannel = null;
      sharedChannels.delete(name);
      queueMicrotask(() => {
        if (connected && active === name && !sharedChannels.has(name)) send("doc_subscribe", name);
      });
    }
  }

  function shared(name) {
    return sharedChannels.has(name) || realtime.open_docs?.has(channelType + ":" + name);
  }

  function select(channel) {
    const next = channel?.member_id && !channel.is_archived ? channel.name : null;
    if (disposed || next === active) return;
    if (connected && active && !shared(active)) send("doc_unsubscribe", active);
    active = next;
    if (connected && active && !shared(active)) send("doc_subscribe", active);
  }

  let generation = 0;
  let running = false;
  let dirty = false;
  let retries = 0;
  let retryTimer;
  let exhausted = false;
  const delays = [1000, 3000];

  function retry(action) {
    if (retries === delays.length) {
      setState("offline");
      return;
    }
    retryTimer = setTimeout(action, delays[retries++]);
  }

  async function recover() {
    if (disposed || !connected || running || !dirty) return;
    const attempt = generation;
    const current = () => !disposed && connected && generation === attempt;
    running = true;
    setState("recovering");
    try {
      await onReconnect(current);
      if (current()) {
        dirty = false;
        retries = 0;
        setState("connected");
      }
    } catch {
      if (current()) retry(recover);
    } finally {
      running = false;
      if (attempt !== generation) recover();
    }
  }

  function connect() {
    if (connected || disposed) return;
    clearTimeout(retryTimer);
    connected = true;
    exhausted = false;
    retries = 0;
    send("doctype_subscribe");
    if (active) send("doc_subscribe", active);
    dirty = true;
    recover();
  }

  function disconnect(reason) {
    generation++;
    ownedChannel = null;
    ownsUsers = false;
    connected = false;
    dirty = true;
    clearTimeout(retryTimer);
    if (reason === "io server disconnect") {
      failed();
      return;
    }
    setState(globalThis.navigator?.onLine === false ? "offline" : "reconnecting");
  }

  function restart() {
    if (disposed || connected || !exhausted || globalThis.navigator?.onLine === false) return;
    exhausted = false;
    setState("reconnecting");
    socket.connect();
  }

  // Frappe's manager handles the first three attempts. After exhaustion
  // restart the same socket with bounded backoff, or wait for online.
  function failed() {
    if (connected || disposed || exhausted) return;
    exhausted = true;
    setState("offline");
    if (globalThis.navigator?.onLine !== false) retry(restart);
  }

  function wake() {
    if (disposed || running || globalThis.document?.hidden) return;
    if (!connected && !exhausted) return;
    clearTimeout(retryTimer);
    retries = 0;
    if (connected) recover();
    else restart();
  }

  const detach = observeOutgoing(socket, observe);
  socket.io?.on("reconnect_failed", failed);
  globalThis.window?.addEventListener("online", wake);
  globalThis.document?.addEventListener("visibilitychange", wake);
  const handlers = new Map();
  if (onAccessChange) {
    for (const event of ["raven_chat:access_changed", "update_user_permissions"]) {
      handlers.set(event, onAccessChange);
      realtime.on(event, onAccessChange);
    }
  }
  if (onMembershipRemoved) {
    const event = "raven_chat:membership_removed";
    const remove = (payload) => {
      const id = payload?.channel_id;
      if (typeof id !== "string" || !id) return;
      // Stop accepting room events before the Vue selection watcher runs.
      if (active === id) select(null);
      onMembershipRemoved(id);
    };
    handlers.set(event, remove);
    realtime.on(event, remove);
  }
  if (onMessage) {
    for (const kind of ["message_created", "message_edited", "message_deleted", "message_reacted", "poll_update"]) {
      const handler = (event) => {
        if (active && event?.channel_id === active) onMessage(kind, event);
      };
      handlers.set(kind, handler);
      realtime.on(kind, handler);
    }
  }

  realtime.on(unreadEvent, onUnread);
  realtime.on("disconnect", disconnect);
  realtime.on("connect", connect);
  if (socket.connected) {
    connected = true;
    if (!sharedUsers) send("doctype_subscribe");
  }

  function dispose() {
    if (disposed) return;
    select(null);
    disposed = true;
    clearTimeout(retryTimer);
    socket.io?.off("reconnect_failed", failed);
    globalThis.window?.removeEventListener("online", wake);
    globalThis.document?.removeEventListener("visibilitychange", wake);
    for (const [kind, handler] of handlers) realtime.off(kind, handler);
    realtime.off(unreadEvent, onUnread);
    realtime.off("disconnect", disconnect);
    realtime.off("connect", connect);
    if (connected && !sharedUsers) send("doctype_unsubscribe");
    connected = false;
    bindings.delete(socket);
    detach?.();
  }

  bindings.set(socket, { dispose, sharedChannels, get sharedUsers() { return sharedUsers; } });
  return { select, dispose };
}
