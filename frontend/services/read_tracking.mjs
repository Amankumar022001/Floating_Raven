const delay = 1500;

// Raven compares creation timestamps at server precision. The ID only breaks
// ties in the display order; track_visit accepts a timestamp alone.
export function trackVisibleMessages(root, channel, lastVisit, post, onRecorded) {
  let acknowledged = lastVisit || "";
  let newest;
  let timer;
  let sending = false;
  let retried = false;
  let disposed = false;
  let observer;

  function reading() {
    return !disposed && !document.hidden && document.hasFocus() && root.isConnected;
  }

  function acknowledge(timestamp) {
    if (timestamp > acknowledged) acknowledged = timestamp;
  }

  function schedule() {
    clearTimeout(timer);
    if (reading() && !sending && newest?.creation > acknowledged) {
      timer = setTimeout(flush, delay);
    }
  }

  async function flush() {
    if (!reading() || sending || !newest || newest.creation <= acknowledged) return;
    sending = true;
    const last_visit = newest.creation;
    let recorded = false;
    try {
      recorded = await post("raven_channel_member.track_visit", { channel_id: channel, last_visit }, true);
    } catch {
      // A failed request and Raven's read-only false response both retain progress.
    } finally {
      sending = false;
    }
    if (disposed) return;
    if (recorded === true) {
      acknowledge(last_visit);
      onRecorded();
    } else if (newest.creation === last_visit) {
      if (retried) return;
      retried = true;
    }
    schedule();
  }

  function observe() {
    clearTimeout(timer);
    observer?.disconnect();
    if (!reading()) return;
    const current = new IntersectionObserver((entries) => {
      if (current !== observer || !reading()) return;
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.target.parentElement !== root) continue;
        const { messageId, creation, channelId } = entry.target.dataset;
        if (channelId !== channel || !messageId || !creation || creation <= acknowledged) continue;
        if (newest && creation < newest.creation) continue;
        if (creation === newest?.creation) {
          if (messageId > newest.messageId) newest.messageId = messageId;
          continue;
        }
        newest = { messageId, creation };
        retried = false;
        schedule();
      }
    }, { root, threshold: 0 });
    observer = current;
    for (const row of root.children) current.observe(row);
    schedule();
  }

  // Vue keys each row by Raven name. Edits and resizes are already handled
  // by IntersectionObserver, so only track nodes entering/leaving the stream.
  const changes = new MutationObserver((records) => {
    if (!reading()) return;
    for (const record of records) {
      for (const row of record.removedNodes) {
        if (row.nodeType === 1) observer?.unobserve(row);
      }
      for (const row of record.addedNodes) {
        if (row.nodeType === 1 && row.parentElement === root) observer?.observe(row);
      }
    }
  });
  changes.observe(root, { childList: true });
  document.addEventListener("visibilitychange", observe);
  window.addEventListener("focus", observe);
  window.addEventListener("blur", observe);
  window.addEventListener("online", observe);
  observe();

  return {
    acknowledge,
    resume(timestamp) {
      acknowledge(timestamp);
      observe();
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      observer?.disconnect();
      changes.disconnect();
      document.removeEventListener("visibilitychange", observe);
      window.removeEventListener("focus", observe);
      window.removeEventListener("blur", observe);
      window.removeEventListener("online", observe);
    },
  };
}
