<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Button, ErrorMessage, TextInput } from "frappe-ui";
import { api, messageLabel } from "../services/raven.mjs";

const props = defineProps({ channelId: String, channels: Array, titleFor: Function, revision: Number });
const emit = defineEmits(["pins", "jump", "refresh"]);
const dialog = ref();
const pins = ref([]);
const source = ref("");
const query = ref("");
const busy = ref(false);
const error = ref("");
const destinationName = row => row.is_direct_message
	? [props.titleFor(row), row.peer_user_id].filter((name, i, all) => name && all.indexOf(name) === i).join(" - ")
	: props.titleFor(row);
const destinations = computed(() => props.channels.filter(row =>
	row.name !== props.channelId && destinationName(row).toLowerCase().includes(query.value.trim().toLowerCase())
));

let revision = 0;
function clear() {
	revision++;
	dialog.value?.close();
	source.value = query.value = error.value = "";
	pins.value = [];
	busy.value = false;
}
watch(() => props.revision, clear);
onBeforeUnmount(clear);

async function act(kind, row) {
	if (busy.value) return;
	error.value = "";
	if (kind === "forward") {
		source.value = row.name;
		dialog.value.showModal();
		return;
	}
	const current = revision;
	const channel_id = props.channelId;
	busy.value = true;
	try {
		if (kind === "list") dialog.value.showModal();
		// Raven toggles pins. Check current state before applying the requested change.
		const read = () => api("raven_message.get_pinned_messages", { channel_id });
		let rows = await read();
		if (revision !== current) return;
		if (kind !== "list" && rows.some(pin => pin.name === row.name) !== (kind === "pin")) {
			await api("raven_channel.toggle_pin_message", { channel_id, message_id: row.name }, true);
			rows = await read();
			if (revision !== current) return;
		}
		pins.value = rows;
		emit("pins", rows.map(pin => pin.name));
	} catch {
		if (revision === current) {
			error.value = "Could not verify pins. Reopen the pinned list to check.";
			dialog.value.showModal();
		}
	} finally {
		if (revision === current) busy.value = false;
	}
}
defineExpose({ act });

async function forward(row) {
	if (busy.value || !source.value || !destinations.value.includes(row)) return;
	const current = revision;
	busy.value = true;
	try {
		await api("raven_message.forward_message", {
			message_id: source.value, message_receivers: [{ type: "Channel", name: row.name }],
		}, true);
		if (current !== revision) return;
		clear();
		emit("refresh");
		frappe.show_alert?.({ message: "Message forwarded", indicator: "green" });
	} catch {
		if (current === revision) error.value = "Forwarding unconfirmed. Check access and the destination before retrying.";
	} finally {
		if (current === revision) busy.value = false;
	}
}
</script>

<template>
	<Button variant="ghost" icon="lucide-pin" aria-label="Pinned messages" title="Pinned messages"
		:disabled="busy" @click="act('list')" />
	<dialog ref="dialog" class="rdc-access-dialog" aria-labelledby="rdc-tool-title"
		@cancel.prevent="clear" @keydown.esc.stop>
		<div class="rdc-tools">
			<strong id="rdc-tool-title">{{ source ? "Forward message" : "Pinned messages" }}</strong>
			<Button variant="ghost" icon="lucide-x" aria-label="Close dialog" @click="clear" />
		</div>
		<template v-if="source">
			<p>Forwarding includes all attachments sent together.</p>
			<TextInput v-model="query" placeholder="Search conversations" aria-label="Search conversations" />
			<p v-if="!destinations.length">No other matching conversations.</p>
			<div v-for="row in destinations" :key="row.name" class="rdc-tools">
				<span class="rdc-destination">{{ destinationName(row) }}</span>
				<Button :disabled="busy" :aria-label="'Forward to ' + destinationName(row)" @click="forward(row)">Forward</Button>
			</div>
		</template>
		<template v-else>
			<p v-if="busy" role="status">Checking pins...</p>
			<p v-else-if="!pins.length && !error">No pinned messages.</p>
			<div v-for="pin in pins" :key="pin.name" class="rdc-tools">
				<button type="button" class="rdc-quote" :disabled="busy"
					@click="clear(); emit('jump', pin.name)">{{ messageLabel(pin) }}</button>
				<Button icon="lucide-pin-off" variant="ghost" aria-label="Unpin message"
					:disabled="busy" @click="act('unpin', pin)" />
			</div>
		</template>
		<ErrorMessage v-if="error" :message="error" role="status" />
	</dialog>
</template>
