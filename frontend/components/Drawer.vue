<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { Alert, Avatar, Badge, Button, ItemListRow, TextInput } from "frappe-ui";
import AccessRequests from "./AccessRequests.vue";
import Composer from "./Composer.vue";
import ChatMessage from "./Message.vue";
import VoiceCall from "./VoiceCall.vue";
import { trackVisibleMessages } from "../services/read_tracking.mjs";
import { messageWindow, pendingText, savedEditPatch } from "../services/message_window.mjs";
import { bindRealtime } from "../services/realtime.mjs";
import { desktopAlerts } from "../services/desktop_alerts.mjs";
import { bindChatTab } from "../services/drag_tab.mjs";
import { useMessageSearch } from "../composables/useMessageSearch.mjs";
import {
	api,
	details,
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
const list = ref();
const stream = ref();
const messageViews = ref([]);
const accessRevision = ref(0);
function refreshAccess() {
	accessRevision.value++;
}

const connection = ref("connected");
const callOverlay = ref();
const inlineCall = ref();
const open = ref(false);
const active = ref(null);
const choosing = ref(false);
const listMode = ref("messages");
const unreadOnly = ref(false);
const query = ref("");
const notice = ref(null);
const status = ref("");
const channels = ref([]);
const directory = ref([]);
const unread = ref({});
const messages = ref([]);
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
const byId = (id) => channels.value.find((channel) => channel.name === id);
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
const conversationFilter = computed(() =>
	drawerConversationFilter(channels.value, unread.value, listMode.value, unreadOnly.value)
);
const rows = computed(() => {
	const text = query.value.trim().toLowerCase();
	const matches = (values) => values.some((value) => value?.toLowerCase().includes(text));
	const peers = new Set(channels.value.map((channel) => channel.peer_user_id));
	const conversations = choosing.value || !listReady.value
		? []
		: conversationFilter.value.channels
				.filter((channel) =>
					matches([title(channel), channel.peer_user_id, channel.workspace])
				)
				.map((channel) => {
					const time = channel.last_message_timestamp
						? frappe.datetime.str_to_user(channel.last_message_timestamp)
						: "";
					return {
						key: "channel:" + channel.name,
						name: title(channel),
						isChannel: !channel.is_direct_message,
						subtitle: [
							!channel.is_direct_message && channel.workspace,
							excerpt(details(channel.last_message_details)),
							time,
						]
							.filter(Boolean)
							.join(" \u00b7 "),
						count: unread.value[channel.name],
						select: () => openChannel(channel),
					};
				});
	const people =
		choosing.value || (!unreadOnly.value && listMode.value === "messages" && text)
			? directory.value
					.filter(
						(person) =>
							person.enabled &&
							person.type === "User" &&
							person.name !== user &&
							(choosing.value || !peers.has(person.name)) &&
							matches([person.full_name, person.name])
					)
					.map((person) => ({
						key: "person:" + person.name,
						name: person.full_name || person.name,
						subtitle: choosing.value ? person.name : "Start a conversation",
						select: () => startChat(person),
					}))
			: [];
	return [...conversations, ...people];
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
const searchRows = computed(() =>
	searchHits.value.flatMap((hit) => {
		const channel = byId(hit.channel_id);
		if (!listReady.value || !channel) return [];
		const author = directory.value.find((person) => person.name === hit.owner);
		return [
			{
				hit,
				channel,
				author: hit.owner === user ? "You" : author?.full_name || hit.owner,
				preview: matchPreview(hit.content, messageQuery.value),
				time: frappe.datetime.str_to_user(hit.creation),
			},
		];
	})
);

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
	const joined = new Set(next.channels.map((channel) => channel.name));
	const previous = channels.value;
	channels.value = next.channels;
	listReady.value = open.value;
	if (countVersion === countsRequest) unread.value = next.unread;
	for (const id of joined) removedChannels.delete(id);
	// A disconnect can hide the membership event. An empty unread count
	// alone is not evidence of removal, only the full channel list is.
	for (const channel of previous) {
		if (!joined.has(channel.name)) removeMembership(channel.name, true);
	}
	if (key) {
		await nextTick();
		if (!open.value || active.value) return;
		const replacement = [...(list.value?.children || [])].find(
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
		await Promise.all([refresh(), fetchPeople()]);
	} catch {
		status.value = "Could not load chats. Reopen the drawer to try again.";
	}
}

function nearBottom(box) {
	return box.scrollHeight - box.clientHeight - box.scrollTop <= 24;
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
	desktop.close("message:" + id);
	if (notice.value?.channel_id === id) notice.value = null;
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
	desktop.close("message:" + channel.name);
	jumpTarget.value = messageId;
	if (!drafts.has(channel.name))
		drafts.set(channel.name, {
			text: "",
			files: [],
			record: null,
			key: undefined,
			busy: false,
		});
	if (active.value?.name !== channel.name) {
		clearHistory();
		currentWindow = messageWindow(channel.name);
	} else viewRevision++;
	active.value = channel;
	listMode.value = channel.is_direct_message ? "messages" : "channels";
	choosing.value = false;
	if (notice.value?.channel_id === channel.name) notice.value = null;
	status.value = "Loading messages...";
	show();
}

async function startChat(person) {
	if (openingConversation.value) return;
	const existing = channels.value.find((channel) => channel.peer_user_id === person.name);
	if (existing) {
		openChannel(existing);
		return;
	}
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

async function loadMessages(id, scrollToLatest = false) {
	const request = ++latestLoad;
	const target = jumpTarget.value;
	const windowState = currentWindow;
	windowState.begin();
	try {
		const page = await api("chat_stream.get_messages", {
			channel_id: id,
			limit: 40,
			...(target ? { base_message: target } : {}),
			update_last_visit: "false",
		});
		if (request !== latestLoad || active.value?.name !== id) return;
		if (!visible()) {
			windowState.cancel();
			return;
		}
		const box = stream.value;
		if (!box) return;
		const items = page.messages || [];
		const followsLatest = scrollToLatest || nearBottom(box);
		const viewportTop = box.getBoundingClientRect().top;
		const nextIds = new Set(items.map((item) => item.name));
		const anchor = followsLatest
			? null
			: [...box.children].find(
					(item) =>
						nextIds.has(item.dataset.messageId) &&
						item.getBoundingClientRect().bottom > viewportTop
			  );
		const previousScroll = box.scrollTop;
		const offset = anchor?.getBoundingClientRect().top;
		const entering = !historyReady.value;
		messages.value = windowState.finish(items, Boolean(target));
		historyReady.value = true;
		await nextTick();
		if (request !== latestLoad || active.value?.name !== id || !visible()) return;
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
			if (followsLatest) box.scrollTop = box.scrollHeight;
			else {
				box.scrollTop = previousScroll;
				if (anchor) box.scrollTop += anchor.getBoundingClientRect().top - offset;
			}
			status.value = messages.value.length ? "" : "No messages yet.";
		}
		resumeReadTracking(box, id, page.last_visit);
	} catch (error) {
		if (request === latestLoad && active.value?.name === id) {
			if (isAccessDenied(error)) return removeMembership(id);
			windowState.cancel();
			status.value = "Could not update the conversation. Reopen it to retry.";
		}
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
	const key = kind + ":" + event.message_id;
	if (!recovering) recoveringEvents.delete(key);
	const result = currentWindow.receive(messages.value, kind, event, Boolean(jumpTarget.value));
	if (result === "recover" && !recovering) {
		if (frappe.boot.developer_mode) console.warn("Incomplete Raven event", kind);
		recoverMessage(id, event.message_id, kind, key);
		return;
	}
	if (result === "deleted" && !messages.value.length) status.value = "No messages yet.";
	if (result !== "created") return;
	if (status.value === "No messages yet.") status.value = "";
	if (follow) nextTick(() => {
		if (box === stream.value) box.scrollTop = box.scrollHeight;
	});
}

function onMessageChanged(kind, row, saved) {
	if (!open.value || active.value?.name !== row.channel_id) return;
	const event = { channel_id: row.channel_id, message_id: row.name };
	const patch = kind === "message_edited" && savedEditPatch(row, saved);
	if (kind === "message_deleted") {
		receiveMessage(kind, event);
	} else if (patch) {
		receiveMessage(kind, { ...event, message_details: patch });
	} else {
		recoverMessage(row.channel_id, row.name, kind, kind + ":" + row.name);
	}
	// Reactions only change the message. Keep the post-commit read above
	// because Raven can publish the reaction before its transaction commits.
	if (kind !== "message_reacted") refresh().catch(() => {});
}

async function recoverMessage(id, name, kind, key) {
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
	if (!event?.channel_id || removedChannels.has(event.channel_id)) return;
	if (event.event_type === "track_visit" && event.channel_id === active.value?.name)
		readTracker?.acknowledge(event.last_visit);
	const viewing = visible() && active.value?.name === event.channel_id;
	// A newly created DM may still be waiting for its membership list.
	if (viewing && !activeMembership.value && event.event_type === "new_message") {
		queueLoad(event.channel_id);
	}
	const channel = byId(event.channel_id);
	if (
		!event.is_dm_channel ||
		event.event_type !== "new_message" ||
		event.sent_by === user ||
		channel?.muted
	)
		return;

	const person = directory.value.find((person) => person.name === event.sent_by);
	const sender = channel ? title(channel) : person?.full_name || event.sent_by || "Raven";
	desktop.show("message:" + event.channel_id, sender, "New Raven message", () =>
		openMessageNotice(event.channel_id, sender)
	);
	if (viewing) return;
	notice.value = {
		channel_id: event.channel_id,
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
	let follow, anchor, offset;
	function rememberPosition() {
		follow = !target && nearBottom(box);
		if (follow) return;
		const top = box.getBoundingClientRect().top;
		anchor = [...box.children].find((row) => row.getBoundingClientRect().bottom > top);
		offset = anchor?.getBoundingClientRect().top;
	}

	let page;
	try {
		page = await windowState.reconcile(messages.value, api, current, target, rememberPosition);
	} catch (error) {
		if (current() && isAccessDenied(error)) return removeMembership(id);
		if (current()) throw error;
		return;
	}
	if (!current() || !page) return;
	historyReady.value = true;
	if (status.value === "Loading messages..." || status.value.startsWith("Could not update the conversation")
		|| status.value === "No messages yet.") {
		status.value = messages.value.length ? "" : "No messages yet.";
	}
	await nextTick();
	if (!current()) return;
	if (follow) box.scrollTop = box.scrollHeight;
	else if (anchor?.parentElement === box) box.scrollTop += anchor.getBoundingClientRect().top - offset;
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
				<p v-if="connection !== 'connected'" class="rdc-status" role="status">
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
							:variant="listMode === 'messages' ? 'subtle' : 'ghost'"
							:aria-pressed="listMode === 'messages'"
							@click="chooseList('messages')"
							>Messages</Button
						>
						<Button
							:variant="listMode === 'channels' ? 'subtle' : 'ghost'"
							:aria-pressed="listMode === 'channels'"
							@click="chooseList('channels')"
							>Channels<Badge v-if="channelCount" :label="channelCount" theme="blue"
						/></Button>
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
						<button
							type="button"
							:aria-pressed="!unreadOnly"
							@click="unreadOnly = false"
						>
							All
						</button>
						<button type="button" :aria-pressed="unreadOnly" @click="unreadOnly = true">
							Unread<span v-if="conversationFilter.unreadCount">
								{{ conversationFilter.unreadCount }}
							</span>
						</button>
					</div>
					<div ref="list" class="rdc-list">
						<h3 v-if="messageQuery && rows.length" class="rdc-search-heading">
							Conversations
						</h3>
						<ItemListRow
							v-for="row in rows"
							:key="row.key"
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
							<Button
								v-else-if="searchState === 'error'"
								variant="ghost"
								@click="nextPage"
								>Retry message search</Button
							>
							<Button v-else-if="searchCursor" variant="ghost" @click="nextPage"
								>More messages</Button
							>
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
				<p v-if="status && !(sending && status === 'No messages yet.')" class="rdc-status" role="status">{{ status }}</p>
				<Composer
					v-if="active && historyReady && draft"
					:key="active.name"
					ref="composer"
					:channel-id="active.name"
					:draft="draft"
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
