<script setup>
import { onBeforeUnmount, ref, watch } from "vue";
import { Button } from "frappe-ui";
import { rpc } from "../services/raven.mjs";

const props = defineProps({ messageId: { type: String, required: true } });
const target = ref(null);
const loading = ref(false);
const requestState = ref("");
const restricted = ref(false);

async function requestAccess() {
	if (requestState.value === "sending" || !restricted.value) return;
	const current = revision;
	requestState.value = "sending";
	try {
		await rpc("raven_chat.access.request_access", { message_id: props.messageId }, true);
		if (current === revision) requestState.value = "sent";
	} catch {
		if (current === revision) requestState.value = "failed";
	}
}
let revision = 0;
let retry;

function reset() {
	revision++;
	clearTimeout(retry);
	target.value = null;
	restricted.value = false;
	requestState.value = "";
	loading.value = false;
}

async function check(navigate = false, attempt = 0) {
	reset();
	if (document.hidden) return;
	const current = revision;
	loading.value = true;
	try {
		const result = await rpc("raven_chat.document_links.resolve", { message_id: props.messageId }, true);
		if (revision !== current) return;
		// Raven may emit a text message just before its transaction commits.
		if (result?.pending && attempt < 2) {
			retry = setTimeout(() => check(false, attempt + 1), 250 * (attempt + 1));
			return;
		}
		restricted.value = !!result && !result.pending && !result.doctype;
		if (result?.doctype && result.name) {
			target.value = result;
			if (navigate) frappe.set_route("Form", result.doctype, result.name);
		}
	} catch {
		// Never retain a previously authorized label on a failed request.
	} finally {
		if (revision === current) loading.value = false;
	}
}

const refresh = () => check();
watch(() => props.messageId, refresh, { immediate: true });
onBeforeUnmount(reset);
</script>

<template>
	<Button v-if="target" variant="ghost" icon-left="lucide-file-text" @click="check(true)">
		{{ target.doctype }}: {{ target.name }}
	</Button>
	<div v-else-if="restricted" class="rdc-access-card">
		<strong>Restricted document</strong>
		<span>You don't have permission to view this document.</span>
		<span v-if="requestState === 'sent'" role="status">Access requested</span>
		<template v-else>
			<Button :loading="requestState === 'sending'" @click="requestAccess">Request Access</Button>
			<span v-if="requestState === 'failed'" role="status">Unable to request access. Contact the document owner.</span>
		</template>
	</div>
	<Button v-else-if="!loading" @click="refresh">Retry document check</Button>
</template>
