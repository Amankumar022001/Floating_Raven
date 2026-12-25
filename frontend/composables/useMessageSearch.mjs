import { onScopeDispose, ref, watch } from "vue";
import { rpc } from "../services/raven.mjs";

export function useMessageSearch(query, unreadOnly, accessRevision) {
  const searchHits = ref([]);
  const searchCursor = ref(null);
  const searchState = ref("");
  let revision = 0;
  let timer;

  async function load(request, cursor = null) {
    searchState.value = "loading";
    try {
      const result = await rpc("raven_chat.search.messages", {
        query: query.value,
        unread_only: unreadOnly.value ? 1 : 0,
        ...cursor,
      });
      if (request !== revision) return;
      searchHits.value = cursor ? [...searchHits.value, ...result.messages] : result.messages;
      searchCursor.value = result.next;
      searchState.value = "done";
    } catch {
      if (request === revision) searchState.value = "error";
    }
  }

  watch([query, unreadOnly, accessRevision], ([term]) => {
    clearTimeout(timer);
    const request = ++revision;
    searchHits.value = [];
    searchCursor.value = null;
    searchState.value = term ? "loading" : "";
    if (term) timer = setTimeout(() => load(request), 300);
  });
  onScopeDispose(() => {
    clearTimeout(timer);
    revision++;
  });

  function nextPage() {
    if (query.value && searchState.value !== "loading") load(revision, searchCursor.value);
  }

  return { searchHits, searchCursor, searchState, nextPage };
}
