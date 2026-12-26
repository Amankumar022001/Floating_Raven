<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { Alert, Avatar, Badge, Button, ItemListRow, TextInput } from "frappe-ui";
import AccessRequests from "./AccessRequests.vue";
import Composer from "./Composer.vue";
import ConversationTools from "./ConversationTools.vue";
import ChatMessage from "./Message.vue";
import VoiceCall from "./VoiceCall.vue";
import { trackVisibleMessages } from "../services/read_tracking.mjs";
import { loadMessagePage, messageWindow, nearBottom, pendingText, savedEditPatch } from "../services/message_window.mjs";
import { bindRealtime } from "../services/realtime.mjs";
import { desktopAlerts } from "../services/desktop_alerts.mjs";
import { bindChatTab } from "../services/drag_tab.mjs";
import { useMessageSearch } from "../composables/useMessageSearch.mjs";
import {
	api,
	details,
	conversationPins,
	drawerConversationFilter,
	drawerConversations,
	excerpt,
	isAccessDenied,
	matchPreview,
} from "../services/raven.mjs";

const shortcut = "Alt+R";
const user = frappe.session.user;
const desktop = desktopAlerts(user);
const desktopEnabled = ref(desktop.enabled());
const root = ref();
const launcher = ref();
const search = ref();
const composer = ref();
const tools = ref();
const list = ref();
const stream = ref();
const messageViews = ref([]);
const accessRevision = ref(0);
function refreshAccess() {
	accessRevision.value++;
}

const connection = ref("connected");
const connectionBanner = ref();
const callOverlay = ref();
const inlineCall = ref();
const open = ref(false);
const active = ref(null);
const choosing = ref(false);
const listLabels = { messages: "Messages", channels: "Channels" };
const listMode = ref("messages");
const unreadOnly = ref(false);
const query = ref("");
const notice = ref(null);
const status = ref("");
const channels = ref([]);
const directory = ref([]);
const unread = ref({});
const messages = ref([]);
const byMessage = computed(() => new Map(messages.value.map(row => [row.name, row])));
function onAction(action, row) {
	if (action === "reply") composer.value?.replyTo(row.name);
	else if (action === "jump") openChannel(active.value, row.linked_message);
	else tools.value?.act(action, row);
}
const emptyHistory = "No messages yet.";
const historyReady = ref(false);
const listReady = ref(false);
const removedChannels = new Set();
const jumpTarget = ref(null);
const drafts = reactive(new Map());
const openingConversation = ref(false);
let refreshTimer, loadTimer, noticeTimer;
let latestRefresh = 0;
let latestLoad = 0;
let currentWindow;
let readTracker;
let countsRequest = 0;
const recoveringEvents = new Map();
let viewRevision = 0;
let disposeTab, subscriptions;

const title = (channel) =>
	channel?.is_direct_message
		? channel.full_name || channel.peer_user_id || "Direct message"
		: channel?.channel_name || "Channel";
const channelsById = computed(() => new Map(channels.value.map((row) => [row.name, row])));
const peopleById = computed(() => new Map(directory.value.map((row) => [row.name, row])));
const byId = (id) => channelsById.value.get(id);
const personName = (id) => peopleById.value.get(id)?.full_name || id;
const visible = () => open.value && !document.hidden;
const searchLabel = computed(() =>
	choosing.value ? "Search by name or email" : "Search conversations and messages"
);
const badge = computed(() => Object.values(unread.value).reduce((sum, value) => sum + value, 0));
const draft = computed(() => drafts.get(active.value?.name));
const sending = computed(() =>
	historyReady.value && !jumpTarget.value
		? pendingText(draft.value, messages.value, active.value?.name, user)
		: ""
);
watch(sending, (text) => {
	if (text && stream.value) stream.value.scrollTop = stream.value.scrollHeight;
}, { flush: "post" });
const header = computed(() =>
	active.value && historyReady.value ? title(active.value) : choosing.value ? "New chat" : "Raven"
);
const channelCount = computed(() =>
	channels.value.reduce(
		(count, channel) =>
			count + (channel.is_direct_message ? 0 : unread.value[channel.name] || 0),
		0
	)
);
const favorites = ref(new Set());
const pinning = ref("");
const pinError = "Could not verify pinned chats. Reopen the drawer to check.";
let pinRequest = 0;

async function syncPins(row) {
	if (pinning.value) return;
	if (status.value === pinError) status.value = "";
	const request = ++pinRequest;
	pinning.value = row?.id || "";
	try {
		const ids = await conversationPins(row?.id, !row?.pinned);
		if (request === pinRequest) favorites.value = ids;
	} catch {
		if (request === pinRequest && open.value && !active.value)
			status.value = pinError;
	} finally {
		if (request === pinRequest) pinning.value = "";
	}
}

const conversationFilter = computed(() =>
	drawerConversationFilter(channels.value, unread.value, listMode.value, unreadOnly.value, favorites.value)
);
const rows = computed(() => {
	const text = query.value.trim().toLowerCase();
	const matches = (...values) => values.some((value) => value?.toLowerCase().includes(text));
	const result = [];
	if (!choosing.value && listReady.value) {
		for (const channel of conversationFilter.value.channels) {
			const name = title(channel);
			if (!matches(name, channel.peer_user_id, channel.workspace)) continue;
			const { workspace, is_direct_message, last_message_details, last_message_timestamp } = channel;
			const subtitle = [
				!is_direct_message && workspace,
				excerpt(details(last_message_details)),
				last_message_timestamp && frappe.datetime.str_to_user(last_message_timestamp),
			];
			result.push({
				key: "channel:" + channel.name,
				id: channel.name,
				pinned: favorites.value.has(channel.name),
				name,
				isChannel: !is_direct_message,
				subtitle: subtitle.filter(Boolean).join(" · "),
				count: unread.value[channel.name],
				select: () => openChannel(channel),
			});
		}
	}

	if (!choosing.value && (unreadOnly.value || listMode.value !== "messages" || !text)) return result;
	const peers = choosing.value ? null : new Set(channels.value.map((row) => row.peer_user_id));
	for (const person of directory.value) {
		const { name, full_name } = person;
		if (!person.enabled || person.type !== "User" || name === user) continue;
		if (peers?.has(name) || !matches(full_name, name)) continue;
		result.push({
			key: "person:" + name,
			name: full_name || name,
			subtitle: choosing.value ? name : "Start a conversation",
			select: () => startChat(person),
		});
	}
	return result;
});
const emptyList = computed(() => {
	if (choosing.value)
		return query.value ? "No matching coworkers." : "No coworkers available in Raven.";
	if (unreadOnly.value)
		return query.value ? "No matching unread conversations." : "No unread conversations.";
	if (listMode.value === "channels")
		return query.value ? "No matching channels." : "You haven't joined any channels.";
	return query.value
		? "No matching people or conversations."
		: "Select New chat to start a conversation.";
});

const messageQuery = computed(() => {
	const term = query.value.trim().slice(0, 120);
	return open.value && !active.value && !choosing.value && term.length >= 2 ? term : "";
});
const { searchHits, searchCursor, searchState, nextPage } = useMessageSearch(
	messageQuery,
	unreadOnly,
	accessRevision
);
const searchRows = computed(() => {
	if (!listReady.value) return [];
	return searchHits.value.flatMap((hit) => {
		const channel = byId(hit.channel_id);
		if (!channel) return [];
		return {
			hit,
			channel,
			author: hit.owner === user ? "You" : personName(hit.owner),
			preview: matchPreview(hit.content, messageQuery.value),
			time: frappe.datetime.str_to_user(hit.creation),
		};
	});
});

async function refresh() {
	const request = ++latestRefresh;
	const countVersion = ++countsRequest;
	const [results, counts] = await Promise.all([
		api("raven_channel.get_channels", { hide_archived: 1 }),
		api("raven_message.get_unread_count_for_channels"),
	]);
	if (request !== latestRefresh) return;
	const focused = root.value?.getRootNode().activeElement;
	const key = list.value?.contains(focused) ? focused.dataset.rowKey : undefined;
	const next = drawerConversations(results, counts);
	const previous = channels.value;
	channels.value = next.channels;
	const joined = channelsById.value;
	listReady.value = open.value;
	if (countVersion === countsRequest) unread.value = next.unread;
	for (const id of joined.keys()) removedChannels.delete(id);
	// A disconnect can hide the membership event. An empty unread count
	// alone is not evidence of removal, only the full channel list is.
	for (const channel of previous) {
		if (!joined.has(channel.name)) removeMembership(channel.name, true);
	}
	if (key) {
		await nextTick();
		if (!open.value || active.value) return;
		const replacement = [...(list.value?.querySelectorAll("[data-row-key]") || [])].find(
			(row) => row.dataset.rowKey === key
		);
		(replacement || search.value)?.focus({ preventScroll: true });
	}
}

async function refreshCounts() {
	const request = ++countsRequest;
	const counts = await api("raven_message.get_unread_count_for_channels");
	if (request !== countsRequest) return;
	if (counts.some((row) => !byId(row.name))) return refresh();
	unread.value = drawerConversations(channels.value, counts).unread;
}

function queueRefresh() {
	clearTimeout(refreshTimer);
	refreshTimer = setTimeout(() => {
		const needList = active.value ? !byId(active.value.name) : open.value;
		const update = needList ? refresh() : refreshCounts();
		update.catch(() => {});
	}, 200);
}

async function fetchPeople() {
	directory.value = await api("raven_users.get_list");
}

async function show() {
	open.value = true;
	await nextTick();
	if (active.value) {
		loadMessages(active.value.name);
		if (!directory.value.length) fetchPeople().catch(() => {});
		return;
	}
	search.value?.focus();
	status.value = "";
	try {
		if (!choosing.value) syncPins();
		await Promise.all([refresh(), fetchPeople()]);
	} catch {
		status.value = "Could not load chats. Reopen the drawer to try again.";
	}
}

function resumeReadTracking(box, id, lastVisit) {
	if (readTracker) readTracker.resume(lastVisit);
	else readTracker = trackVisibleMessages(box, id, lastVisit, api, queueRefresh);
}

function stopTracking() {
	readTracker?.dispose();
	readTracker = undefined;
}

function clearHistory() {
	latestLoad++;
	viewRevision++;
	clearTimeout(loadTimer);
	recoveringEvents.clear();
	currentWindow?.cancel();
	stopTracking();
	messages.value = [];
	historyReady.value = false;
}

function dismissNotice(id) {
	desktop.close("message:" + id);
	if (notice.value?.channel_id === id) notice.value = null;
}

function removeMembership(id, fromList = false) {
	// Ignore list and unread responses launched before the revocation.
	if (!fromList) {
		latestRefresh++;
		countsRequest++;
		channels.value = channels.value.filter((channel) => channel.name !== id);
		if (open.value && !listReady.value) queueRefresh();
	}
	removedChannels.add(id);
	delete unread.value[id];
	drafts.delete(id);
	dismissNotice(id);
	refreshAccess();
	if (active.value?.name !== id) return;
	clearHistory();
	currentWindow = undefined;
	active.value = null;
	jumpTarget.value = null;
	status.value = "You no longer have access to this conversation.";
}

function close(restoreFocus = true) {
	open.value = false;
	latestRefresh++;
	listReady.value = false;
	// Keep the authorized user's draft and location, never render a previous
	// conversation snapshot on reopen while the new request is pending.
	clearHistory();
	if (restoreFocus) launcher.value?.$el.focus();
}

function toggle() {
	return open.value ? close() : show();
}

function pickCoworker(value = false) {
	clearHistory();
	active.value = null;
	choosing.value = value;
	query.value = "";
	show();
}

function chooseList(mode) {
	listMode.value = mode;
	query.value = "";
}

function openChannel(channel, messageId = null) {
	if (removedChannels.has(channel.name)) return;
	dismissNotice(channel.name);
	jumpTarget.value = messageId;
	if (!drafts.has(channel.name)) {
		drafts.set(channel.name, { text: "", files: [], record: null, key: undefined, busy: false });
	}
	if (active.value?.name !== channel.name) {
		clearHistory();
		currentWindow = messageWindow(channel.name);
	} else viewRevision++;
	active.value = channel;
	listMode.value = channel.is_direct_message ? "messages" : "channels";
	choosing.value = false;
	status.value = "Loading messages...";
	show();
}

async function startChat(person) {
	if (openingConversation.value) return;
	const existing = channels.value.find((channel) => channel.peer_user_id === person.name);
	if (existing) return openChannel(existing);
	const revision = viewRevision;
	openingConversation.value = true;
	status.value = "Opening conversation...";
	try {
		const id = await api(
			"raven_channel.create_direct_message_channel",
			{ user_id: person.name },
			true
		);
		if (revision === viewRevision)
			openChannel({
				name: id,
				is_direct_message: 1,
				full_name: person.full_name,
				peer_user_id: person.name,
			});
		queueRefresh();
	} catch {
		if (revision === viewRevision)
			status.value = "Could not start the conversation. Try again.";
	} finally {
		openingConversation.value = false;
	}
}

// A page replacement may drop older rows. Anchor to a message that will survive it.
function rememberScroll(box, follow, page) {
	if (follow) return () => { box.scrollTop = box.scrollHeight; };
	const scroll = box.scrollTop;
	const top = box.getBoundingClientRect().top;
	const ids = page && new Set(page.map((row) => row.name));
	const anchor = [...box.children].find((row) =>
		(!ids || ids.has(row.dataset.messageId)) && row.getBoundingClientRect().bottom > top
	);
	const offset = anchor?.getBoundingClientRect().top;
	return () => {
		if (page) box.scrollTop = scroll;
		if (anchor?.parentElement === box) box.scrollTop += anchor.getBoundingClientRect().top - offset;
	};
}

async function loadMessages(id, scrollToLatest = false) {
	const request = ++latestLoad;
	const current = () => request === latestLoad && active.value?.name === id;
	const target = jumpTarget.value;
	const windowState = currentWindow;
	windowState.begin();
	try {
		const page = await loadMessagePage(api, id, target);
		if (!current()) return;
		if (!visible()) {
			windowState.cancel();
			return;
		}
		const box = stream.value;
		if (!box) return;
		const items = page.messages || [];
		const restore = !target && rememberScroll(box, scrollToLatest || nearBottom(box), items);
		const entering = !historyReady.value;
		messages.value = windowState.finish(items, Boolean(target));
		historyReady.value = true;
		await nextTick();
		if (!current() || !visible()) return;
		if (entering && !target) composer.value?.focus();
		if (target) {
			const item = [...box.children].find((child) => child.dataset.messageId === target);
			if (item) {
				box.scrollTop +=
					item.getBoundingClientRect().top -
					box.getBoundingClientRect().top -
					(box.clientHeight - item.offsetHeight) / 2;
			}
			status.value = item ? "" : "This message is no longer available.";
		} else {
			restore();
			status.value = messages.value.length ? "" : emptyHistory;
		}
		resumeReadTracking(box, id, page.last_visit);
	} catch (error) {
		if (!current()) return;
		if (isAccessDenied(error)) return removeMembership(id);
		windowState.cancel();
		status.value = "Could not update the conversation. Reopen it to retry.";
	}
}

function showLatest() {
	jumpTarget.value = null;
	loadMessages(active.value.name, true);
}

function queueLoad(id) {
	clearTimeout(loadTimer);
	loadTimer = setTimeout(() => {
		if (visible() && active.value?.name === id && !jumpTarget.value) loadMessages(id);
	}, 200);
}

function receiveMessage(kind, event, recovering = false) {
	const id = active.value?.name;
	if (!open.value || !id || event?.channel_id !== id) return;
	const box = stream.value;
	const follow = box && nearBottom(box);
	if (!recovering) recoveringEvents.delete(eventKey(kind, event));
	const result = currentWindow.receive(messages.value, kind, event, Boolean(jumpTarget.value));
	if (result === "recover" && !recovering) {
		if (frappe.boot.developer_mode) console.warn("Incomplete Raven event", kind);
		recoverMessage(kind, event);
		return;
	}
	if (result === "deleted" && !messages.value.length) status.value = emptyHistory;
	if (result !== "created") return;
	if (status.value === emptyHistory) status.value = "";
	if (follow) nextTick(() => {
		if (box === stream.value) box.scrollTop = box.scrollHeight;
	});
}

function onMessageChanged(kind, row, saved) {
	if (!open.value || active.value?.name !== row.channel_id) return;
	const event = { channel_id: row.channel_id, message_id: row.name };
	const patch = kind === "message_edited" && savedEditPatch(row, saved);
	if (patch) event.message_details = patch;
	if (kind === "message_deleted") {
		receiveMessage(kind, event);
		if (jumpTarget.value) loadMessages(row.channel_id);
		else if (saved?.name) receiveMessage("message_created", {
			channel_id: row.channel_id, message_id: saved.name, message_details: saved,
		});
	} else if (patch) receiveMessage(kind, event);
	else recoverMessage(kind, event);
	// Reactions only change the message. Keep the post-commit read above
	// because Raven can publish the reaction before its transaction commits.
	if (kind !== "message_reacted") refresh().catch(() => {});
}

const eventKey = (kind, event) => kind + ":" + event.message_id;

async function recoverMessage(kind, source) {
	const { channel_id: id, message_id: name } = source;
	const key = eventKey(kind, source);
	const revision = viewRevision;
	const token = Symbol();
	recoveringEvents.set(key, token);
	try {
		const batch = await api("raven_message.get_message_batch", { message_id: name });
		if (revision !== viewRevision || recoveringEvents.get(key) !== token) return;
		const row = batch.find((item) => item.name === name && item.channel_id === id);
		if (!row) return;
		const event = { channel_id: id, message_id: name };
		if (kind === "message_reacted") event.reactions = row.message_reactions || {};
		else if (kind === "message_edited") {
			const { creation, owner, ...patch } = row;
			event.message_details = patch;
		} else event.message_details = row;
		receiveMessage(kind, event, true);
	} catch (error) {
		if (revision === viewRevision && recoveringEvents.get(key) === token) {
			if (isAccessDenied(error)) return removeMembership(id);
			status.value = "Could not update this message.";
		}
	} finally {
		if (recoveringEvents.get(key) === token) recoveringEvents.delete(key);
	}
}

function onSent(id, sent) {
	if (!open.value || active.value?.name !== id) return;
	if (jumpTarget.value) return showLatest();
	if (Array.isArray(sent)) {
		for (const row of sent) {
			receiveMessage("message_created", {
				channel_id: id,
				message_id: row.name,
				message_details: row,
			});
		}
	}
	nextTick(() => {
		if (active.value?.name === id && stream.value) stream.value.scrollTop = stream.value.scrollHeight;
	});
}

async function toggleDesktop() {
	const result = await desktop.toggle();
	desktopEnabled.value = desktop.enabled();
	if (result === "denied")
		status.value = "Allow notifications for this site in your browser settings.";
	else if (result === "default") status.value = "Desktop notifications were not enabled.";
	else if (result === "enabled") status.value = "Desktop notifications enabled.";
	else if (result === "disabled") status.value = "Desktop notifications disabled.";
}

function openMessageNotice(id, sender) {
	openChannel(byId(id) || { name: id, is_direct_message: 1, full_name: sender });
}

function openNotice() {
	const { channel_id: id, sender } = notice.value;
	openMessageNotice(id, sender);
}

function onRealtime(event) {
	queueRefresh();
	const id = event?.channel_id;
	if (!id || removedChannels.has(id)) return;
	const activeRoom = active.value?.name === id;
	if (activeRoom && event.event_type === "track_visit") readTracker?.acknowledge(event.last_visit);
	if (event.event_type !== "new_message") return;
	const viewing = visible() && activeRoom;
	// A new DM can arrive before its membership list.
	if (viewing && !activeMembership.value) queueLoad(id);
	if (!event.is_dm_channel || event.sent_by === user) return;
	const channel = byId(id);
	if (channel?.muted) return;
	const sender = channel ? title(channel) : personName(event.sent_by) || "Raven";
	desktop.show("message:" + id, sender, "New Raven message", () => openMessageNotice(id, sender));
	if (viewing) return;
	notice.value = {
		channel_id: id,
		sender,
		preview: (excerpt(details(event.last_message_details)) || "New message").slice(0, 120),
	};
	clearTimeout(noticeTimer);
	noticeTimer = setTimeout(() => (notice.value = null), 9000);
}

async function recoverConversation(connected) {
	const revision = viewRevision;
	const id = open.value && active.value?.name;
	const box = stream.value;
	const target = jumpTarget.value;
	const windowState = currentWindow;
	clearTimeout(refreshTimer);
	clearTimeout(loadTimer);
	if (!id || !box) {
		await refresh();
		return;
	}

	// Supersede any load started before the interruption.
	const request = ++latestLoad;
	const current = () =>
		connected() && revision === viewRevision && request === latestLoad && box === stream.value;
	let page, restore;
	try {
		page = await windowState.reconcile(messages.value, api, current, target, () => {
			const follow = !target && nearBottom(box, connectionBanner.value?.offsetHeight);
			restore = rememberScroll(box, follow);
		});
	} catch (error) {
		if (current() && isAccessDenied(error)) return removeMembership(id);
		if (current()) throw error;
		return;
	}
	if (!current() || !page) return;
	historyReady.value = true;
	if (status.value === "Loading messages..." || status.value.startsWith("Could not update the conversation")
		|| status.value === emptyHistory) {
		status.value = messages.value.length ? "" : emptyHistory;
	}
	await nextTick();
	if (!current()) return;
	restore();
	resumeReadTracking(box, id, page.last_visit);

	const results = await Promise.allSettled([
		refresh(),
		...messageViews.value.map((view) => view.refreshPoll()),
	]);
	if (current() && results.some((result) => result.status === "rejected"))
		throw new Error("Conversation recovery incomplete");
}

function onVisible() {
	refreshAccess();
	if (visible() && active.value && !readTracker && connection.value === "connected")
		loadMessages(active.value.name);
}

function outside(event) {
	if (open.value && !event.composedPath().includes(root.value.getRootNode().host)) close(false);
}

function onEscape(event) {
	if (event.defaultPrevented) return;
	event.stopPropagation();
	close();
}

function shortcutAction(event) {
	const key = event.originalEvent || event;
	if (event.isDefaultPrevented() || key.repeat || key.isComposing) return false;
	toggle();
}

const activeMembership = computed(() => (open.value && active.value ? byId(active.value.name) : null));
const pins = computed(() => new Set((activeMembership.value?.pinned_messages_string || "").split("\n")));
watch(activeMembership, (channel) => subscriptions?.select(channel));

onMounted(() => {
	disposeTab = bindChatTab(root.value, launcher.value.$el, user, toggle);
	document.addEventListener("click", outside, true);
	document.addEventListener("visibilitychange", onVisible);
	window.addEventListener("focus", refreshAccess);
	subscriptions = bindRealtime(
		frappe.realtime, onRealtime, recoverConversation, undefined, receiveMessage,
		(state) => {
			connection.value = state;
			if (state === "connected") refreshAccess();
		},
		refreshAccess,
		removeMembership
	);
	frappe.ui.keys.add_shortcut({
		shortcut: shortcut.toLowerCase(),
		description: "Open or close Floating Raven",
		ignore_inputs: true,
		action: shortcutAction,
	});
	refresh().catch(() => {});
});

onBeforeUnmount(() => {
	desktop.clear();
	disposeTab?.();
	for (const timer of [refreshTimer, loadTimer, noticeTimer]) clearTimeout(timer);
	document.removeEventListener("click", outside, true);
	document.removeEventListener("visibilitychange", onVisible);
	window.removeEventListener("focus", refreshAccess);
	latestLoad++;
	stopTracking();
	subscriptions?.dispose();
	const shortcuts = frappe.ui.keys.standard_shortcuts;
	const index = shortcuts.findIndex((item) => item.action === shortcutAction);
	if (index !== -1) {
		shortcuts.splice(index, 1);
		frappe.ui.keys.off(shortcut.toLowerCase());
	}
});
</script>

<template>
	<aside ref="root" class="raven-desk-chat" aria-label="Raven chat">
		<Alert
			v-if="notice"
			class="rdc-toast"
			:title="notice.sender"
			:description="notice.preview"
			icon="lucide-message-circle"
			theme="blue"
			dismissible
			:primary-action="{ label: 'Open chat', onClick: openNotice }"
			@dismiss="notice = null"
		/>
		<Transition name="rdc-panel">
			<section
				v-show="open"
				id="raven-desk-chat-panel"
				class="rdc-panel"
				:inert="!open"
				aria-labelledby="raven-desk-chat-title"
				@keydown.esc="onEscape"
			>
				<header class="rdc-header">
					<Button
						v-if="active || choosing"
						icon="lucide-chevron-left"
						variant="ghost"
						aria-label="Back to conversations"
						@click="pickCoworker()"
					/>
					<h2 id="raven-desk-chat-title">{{ header }}</h2>
					<ConversationTools v-if="open && historyReady && active" ref="tools" :key="active.name"
						:channel-id="active.name" :channels="channels" :title-for="title" :revision="accessRevision"
						@pins="ids => { if (activeMembership) activeMembership.pinned_messages_string = ids.join('\n') }"
						@refresh="queueRefresh" @jump="openChannel(active, $event)" />
					<VoiceCall
						:channel="historyReady ? active : null"
						:people="directory"
						:overlay="open ? inlineCall : callOverlay"
						:audio-target="callOverlay"
						:docked="!open"
						:desktop="desktop"
						@open-drawer="show"
					/>
					<Button
						v-if="!active && !choosing && listMode === 'messages'"
						theme="blue"
						variant="subtle"
						icon-left="lucide-plus"
						@click="pickCoworker(true)"
						>New chat</Button
					>
					<Button
						v-if="desktop.supported && !active && !choosing"
						:icon="desktopEnabled ? 'lucide-bell' : 'lucide-bell-off'"
						variant="ghost"
						:aria-pressed="desktopEnabled"
						aria-label="Desktop notifications"
						:title="
							desktopEnabled
								? 'Turn off desktop notifications'
								: 'Enable desktop notifications'
						"
						@click="toggleDesktop"
					/>
					<Button
						icon="lucide-x"
						variant="ghost"
						aria-label="Close chat"
						@click="close()"
					/>
				</header>
				<AccessRequests :open="open" :revision="accessRevision" />
				<div ref="inlineCall"></div>
				<p v-if="connection !== 'connected'" ref="connectionBanner" class="rdc-status" role="status">
					{{ connection === "offline" ? "Offline" : connection === "recovering" ? "Recovering..." : "Reconnecting..." }}
				</p>
				<template v-if="!active">
					<div
						v-if="!choosing"
						class="rdc-conversation-switch"
						role="group"
						aria-label="Conversation type"
					>
						<Button
							v-for="(label, mode) in listLabels"
							:key="mode"
							:variant="listMode === mode ? 'subtle' : 'ghost'"
							:aria-pressed="listMode === mode"
							@click="chooseList(mode)"
						>
							{{ label }}
							<Badge v-if="mode === 'channels' && channelCount" :label="channelCount" theme="blue" />
						</Button>
					</div>
					<TextInput
						ref="search"
						v-model="query"
						type="search"
						class="rdc-search"
						:aria-label="searchLabel"
						:placeholder="searchLabel"
					/>
					<div
						v-if="!choosing"
						class="rdc-read-filter"
						role="group"
						aria-label="Filter by unread status"
					>
						<Button
							v-for="filter in [false, true]"
							:key="String(filter)"
							type="button"
							variant="ghost"
							:aria-pressed="unreadOnly === filter"
							@click="unreadOnly = filter"
						>
							{{ filter ? "Unread" : "All" }}
							<span v-if="filter && conversationFilter.unreadCount">{{ conversationFilter.unreadCount }}</span>
						</Button>
					</div>
					<div ref="list" class="rdc-list">
						<h3 v-if="messageQuery && rows.length" class="rdc-search-heading">
							Conversations
						</h3>
						<div v-for="row in rows" :key="row.key" class="rdc-conversation">
							<ItemListRow
								as="button"
								type="button"
								size="lg"
								class="rdc-row"
								:data-row-key="row.key"
								@click="row.select"
							>
								<template #prefix>
									<span
										v-if="row.isChannel"
										class="rdc-channel-icon lucide-hash"
										aria-hidden="true"
									></span>
									<Avatar v-else :label="row.name" theme="blue" size="md" />
								</template>
								<strong>{{ row.name }}</strong>
								<small>{{ row.subtitle }}</small>
								<template v-if="row.count" #suffix
									><Badge :label="row.count" theme="blue"
								/></template>
							</ItemListRow>
							<Button v-if="row.id" :icon="row.pinned ? 'lucide-pin-off' : 'lucide-pin'"
								:theme="row.pinned ? 'blue' : 'gray'" :variant="row.pinned ? 'subtle' : 'ghost'"
								:aria-label="(row.pinned ? 'Unpin ' : 'Pin ') + row.name"
								:title="row.pinned ? 'Unpin conversation' : 'Pin conversation'"
								:loading="pinning === row.id" :disabled="!!pinning" @click="syncPins(row)" />
						</div>
						<p v-if="!rows.length && !messageQuery" class="rdc-hint">{{ emptyList }}</p>
						<template v-if="messageQuery">
							<h3 class="rdc-search-heading">Messages</h3>
							<ItemListRow
								v-for="row in searchRows"
								:key="row.hit.name"
								as="button"
								type="button"
								size="lg"
								class="rdc-row"
								@click="openChannel(row.channel, row.hit.name)"
							>
								<strong>{{ title(row.channel) }}</strong>
								<small>{{ row.author }} · {{ row.time }}</small>
								<small
									>{{ row.preview.before
									}}<mark v-if="row.preview.match">{{ row.preview.match }}</mark
									>{{ row.preview.after }}</small
								>
							</ItemListRow>
							<p v-if="searchState === 'loading'" class="rdc-hint" role="status">
								Searching messages…
							</p>
							<p
								v-else-if="searchState === 'done' && !searchRows.length && !searchCursor"
								class="rdc-hint"
								role="status"
							>
								No matching messages.
							</p>
						<Button v-else-if="searchState === 'error' || searchCursor" variant="ghost" @click="nextPage">
							{{ searchState === "error" ? "Retry message search" : "More messages" }}
						</Button>
						</template>
					</div>
				</template>
				<template v-else>
					<Button v-if="jumpTarget" class="rdc-latest" variant="ghost" @click="showLatest"
						>Latest messages</Button
					>
					<div ref="stream" class="rdc-messages" aria-label="Recent messages">
						<ChatMessage
							@changed="onMessageChanged"
							@action="onAction"
							:pinned="pins.has(message.name)"
							:original="byMessage.get(message.linked_message)"
							v-for="message in historyReady ? messages : []"
							ref="messageViews"
							:key="message.name"
							:message="message"
							:open="open"
							:access-revision="accessRevision"
							:class="{ 'rdc-search-target': message.name === jumpTarget }"
							:user="user"
						/>
						<div v-if="sending" class="rdc-message rdc-mine rdc-pending">
							<span>{{ sending }}</span>
							<small class="rdc-hint" role="status">Sending...</small>
						</div>
					</div>
				</template>
				<p v-if="status && !(sending && status === emptyHistory)" class="rdc-status" role="status">{{ status }}</p>
				<Composer
					v-if="active && historyReady && draft"
					:key="active.name"
					ref="composer"
					:channel-id="active.name"
					:draft="draft"
					:original="byMessage.get(draft.replyTo)"
					:people="directory"
					:user="user"
					@sent="onSent"
				/>
			</section>
		</Transition>
		<div ref="callOverlay"></div>
		<Button
			ref="launcher"
			class="rdc-launcher"
			variant="ghost"
			:aria-label="badge ? 'Raven, ' + badge + ' unread' : 'Raven'"
			:title="'Open Raven (' + shortcut + ') or drag to move'"
			:aria-keyshortcuts="shortcut"
			:aria-expanded="open"
			aria-controls="raven-desk-chat-panel"
		>
			<span class="lucide-message-circle rdc-tab-icon" aria-hidden="true"></span>
			<span class="rdc-label" aria-hidden="true">Raven</span>
			<Badge
				v-if="badge"
				class="rdc-badge"
				:label="badge > 99 ? '99+' : badge"
				variant="solid"
				theme="green"
			/>
		</Button>
	</aside>
</template>
