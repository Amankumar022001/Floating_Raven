<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Button } from "frappe-ui";
import { rpc } from "../services/raven.mjs";

const props = defineProps({ open: Boolean, revision: Number });
const current = ref(null);
const busy = ref(false);
const error = ref("");
let generation = 0;

async function refresh() {
	const id = ++generation;
	current.value = null;
	if (!props.open || document.hidden) return;
	try {
		const rows = await rpc("raven_chat.access.pending", {}, true);
		if (generation === id) {
			current.value = rows[0];
			error.value = "";
		}
	} catch {
		if (generation === id) error.value = "Could not load access requests.";
	}
}

function notify() {
	if (!props.open) frappe.show_alert({ message: "Check document requests in Floating Raven." });
	refresh();
}

async function decide(decision) {
	if (busy.value || !current.value) return;
	busy.value = true;
	error.value = "";
	try {
		await rpc("raven_chat.access.decide", { request_id: current.value.id, decision }, true);
		await refresh();
	} catch {
		current.value = null;
		error.value = "Could not update access. Check your sharing permissions.";
	} finally {
		busy.value = false;
	}
}

watch(() => [props.open, props.revision], refresh);
onMounted(() => frappe.realtime.on("raven_chat:requests", notify));
onBeforeUnmount(() => {
	generation++;
	frappe.realtime.off("raven_chat:requests", notify);
});
</script>

<template>
	<div v-if="current" class="rdc-access-card" role="status">
		<strong>Document access request</strong>
		<span>{{ current.user }} requests read access to {{ current.doctype }} &middot; {{ current.name }}.</span>
		<div class="rdc-access-actions">
			<Button :disabled="busy" @click="decide('decline')">Decline</Button>
			<Button :disabled="busy" variant="solid" @click="decide('approve')">Grant read access</Button>
		</div>
	</div>
	<button v-if="error" type="button" class="rdc-hint" @click="error = ''; refresh()">{{ error }} Retry</button>
</template>
