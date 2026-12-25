const delay = 1500;
const maxWait = 5000;

// Keep Raven's full timestamp precision. Equal timestamps share one read position.
export function trackVisibleMessages(root, channel, lastVisit, post, onRecorded) {
  let acknowledged = lastVisit || "";
  let newest = "";
  let timer;
  let deadline;
  let sending = false;
  let retried = false;
  let disposed = false;
  let observer;

  function reading() {
    return !disposed && !document.hidden && document.hasFocus() && root.isConnected;
  }

  function cancel() {
    clearTimeout(timer);
    clearTimeout(deadline);
    deadline = undefined;
  }

  function acknowledge(timestamp) {
    if (timestamp > acknowledged) acknowledged = timestamp;
    if (newest <= acknowledged) cancel();
  }

  function canSend() {
    return reading() && !sending && newest > acknowledged;
  }

  function schedule() {
    if (!canSend()) return;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
    // A busy conversation may never go quiet. Bound the wait from the first visible row.
    deadline ??= setTimeout(flush, maxWait);
  }

  async function flush() {
    cancel();
    if (!canSend()) return;
    sending = true;
    const last_visit = newest;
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
    } else if (newest === last_visit) {
      if (retried) return;
      retried = true;
    }
    schedule();
  }

  function observe() {
    observer?.disconnect();
    if (!reading()) return cancel();
    const current = new IntersectionObserver((entries) => {
      if (current !== observer || !reading()) return;
      const previous = newest;
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.target.parentElement !== root) continue;
        const { messageId, creation, channelId } = entry.target.dataset;
        if (channelId !== channel || !messageId || !creation || creation <= acknowledged) continue;
        if (creation > newest) newest = creation;
      }
      if (newest > previous) {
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
      cancel();
      observer?.disconnect();
      changes.disconnect();
      document.removeEventListener("visibilitychange", observe);
      window.removeEventListener("focus", observe);
      window.removeEventListener("blur", observe);
      window.removeEventListener("online", observe);
    },
  };
}
