<script setup>
import { computed, nextTick, ref, shallowRef, toRef } from "vue";
import { Button, Checkbox, ErrorMessage, Textarea, TextInput } from "frappe-ui";
import { api, rpc, emoji, messageLabel, messageHTML, uploadAttachment } from "../services/raven.mjs";

const props = defineProps({
	channelId: { type: String, required: true },
	draft: { type: Object, required: true },
	original: Object,
	people: { type: Array, required: true },
	user: { type: String, required: true },
});
const emit = defineEmits(["sent"]);
const field = ref();
const files = ref();
const tool = ref("");
const warning = ref(null);
const dialog = ref();
const busy = toRef(props.draft, "busy");
const unconfirmed = "Delivery unconfirmed. Check the conversation before retrying.";
const error = toRef(props.draft, "error", "");
const query = ref("");
const Link = shallowRef(null);
const doctype = ref(null);
const record = ref(null);
const question = ref("");
const options = ref("");
const multiple = ref(false);
const anonymous = ref(false);

const toolbar = [
	{ key: "files", label: "Attach files", icon: "lucide-paperclip" },
	{ key: "format", label: "Format message", icon: "lucide-type" },
	{ key: "mention", label: "Mention someone", icon: "lucide-at-sign" },
	{ key: "emoji", label: "Add emoji", icon: "lucide-smile-plus" },
	{ key: "poll", label: "Create poll", icon: "lucide-chart-column" },
	{ key: "record", label: "Link a document", icon: "lucide-file-text" },
];
const formats = [
	["Bold", "**"],
	["Italic", "*"],
	["Strike", "~~"],
	["Code", String.fromCharCode(96)],
];
const enabledPeople = computed(() => props.people.filter((person) => person.enabled));
const mentionIndex = computed(() => new Map(enabledPeople.value.map((person) => [person.name, person])));
const mentions = computed(() => {
	const search = query.value.trim().toLowerCase();
	return enabledPeople.value.filter((person) =>
		person.name !== props.user &&
		[person.full_name, person.name].some((value) => value?.toLowerCase().includes(search))
	).slice(0, 12);
});

function focus() {
	field.value?.focus();
}
function onDraftKey(event) {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		send();
	}
}
function replyTo(id) {
	if (busy.value || props.draft.replyTo === id) return;
	updateDraft({ replyTo: id });
	tool.value = "";
	focus();
}
defineExpose({ focus, replyTo });

function edit(text) {
	// Disabling the textarea on send can repeat the last input as a change event.
	if (busy.value || text === props.draft.text) return;
	error.value = "";
	updateDraft({ text });
}

async function insert(value, suffix = "") {
	const input = field.value.inputElement;
	const start = input.selectionStart;
	const end = input.selectionEnd;
	const selected = suffix ? input.value.slice(start, end) : "";
	const text = input.value.slice(0, start) + value + selected + suffix + input.value.slice(end);
	if (text.length > 8000) {
		error.value = "Messages can contain up to 8,000 characters.";
		return;
	}
	edit(text);
	tool.value = "";
	await nextTick();
	focus();
	const selectionStart = start + value.length;
	input.setSelectionRange(selectionStart, selectionStart + selected.length);
}

async function chooseTool(key) {
	if (key === "files") {
		files.value.click();
		return;
	}
	tool.value = tool.value === key ? "" : key;
	error.value = "";
	if (tool.value !== "record" || Link.value) return;

	try {
		const { Link: picker } = await import("@framework/ui");
		Link.value = picker;
	} catch {
		if (tool.value !== "record") return;
		tool.value = "";
		error.value = "Could not load the document picker. Refresh Desk and try again.";
	}
}

// A changed draft needs a new retry ID. Keep the existing ID on a retry.
function updateDraft(fields) {
	Object.assign(props.draft, fields, { key: undefined });
}

function addFiles(event) {
	const added = Array.from(event.target.files, (file) => ({ file }));
	updateDraft({ files: [...props.draft.files, ...added] });
	event.target.value = "";
	focus();
}

function removeFile(index) {
	updateDraft({ files: props.draft.files.filter((_, i) => i !== index) });
}

function removeRecord() {
	updateDraft({ record: null });
}

async function linkRecord() {
	const type = doctype.value;
	const name = record.value;
	if (!type || !name || busy.value) return;
	busy.value = true;
	try {
		const match = await rpc("frappe.client.get_value", {
			doctype: type,
			fieldname: "name",
			filters: name,
		});
		if (match?.name !== name) throw new Error("Document unavailable");
		updateDraft({ record: { link_doctype: type, link_document: name } });
		tool.value = "";
	} catch {
		error.value = "Could not open this document. Check your access and try again.";
	} finally {
		busy.value = false;
		await nextTick();
		if (!tool.value) focus();
	}
}

async function postPoll() {
	const title = question.value.trim();
	const lines = options.value.split("\n").map((option) => option.trim());
	const choices = [...new Set(lines.filter(Boolean))];
	if (!title || choices.length < 2) {
		error.value = "Enter a question and at least two different options.";
		return;
	}
	if (busy.value) return;
	error.value = "";
	busy.value = true;
	try {
		await api(
			"raven_poll.create_poll",
			{
				channel_id: props.channelId,
				question: title,
				options: choices.map((option) => ({ option })),
				is_multi_choice: multiple.value,
				is_anonymous: anonymous.value,
			},
			true
		);
		question.value = options.value = tool.value = "";
		multiple.value = anonymous.value = false;
		emit("sent", props.channelId);
	} catch {
		error.value = "Could not post the poll. Try again.";
	} finally {
		busy.value = false;
	}
}

async function showAccessWarning(audience) {
	warning.value = audience;
	await nextTick();
	dialog.value?.showModal();
}

async function send() {
	const { draft, channelId } = props;
	const text = draft.text.trim();
	if (busy.value || (!text && !draft.files.length && !draft.record)) return;
	busy.value = true;
	error.value = "";
	draft.key ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
		byte.toString(16).padStart(2, "0")
	).join("");
	try {
		if (draft.record && draft.files.length) {
			const audience = await rpc("raven_chat.access.audience", {
				channel_id: channelId, ...draft.record,
			}, true);
			if (audience.unknown || audience.blocked.length) return await showAccessWarning(audience);
		}
		for (const file of draft.files) file.uploaded ||= await uploadAttachment(file.file);
		const users = text.includes("@") ? mentionIndex.value : undefined;
		const payload = {
			channel_id: channelId,
			client_id: draft.key,
			content: text ? messageHTML(text, users) : "",
			files: draft.files.map((file) => file.uploaded),
			...draft.record,
		};
		if (draft.replyTo) {
			payload.linked_message = draft.replyTo;
			if (!draft.record) payload.is_reply = true;
		}
		// Keep the original draft and retry ID until Raven acknowledges the send.
		if (!draft.record && !draft.files.length) draft.pendingText = text;
		const sent = await rpc(
			draft.record ? "raven_chat.access.send_checked" : "raven.api.raven_message.send_message_with_attachments",
			payload,
			true
		);
		if (sent?.warning) return await showAccessWarning(sent.warning);
		if (!Array.isArray(sent) || !sent.length || sent.some((row) => !row?.name)) {
			error.value = unconfirmed;
			return;
		}
		updateDraft({ text: "", files: [], record: null, replyTo: undefined });
		tool.value = "";
		emit("sent", channelId, sent);
	} catch (reason) {
		error.value = reason?.name === "TimeoutError" || reason instanceof TypeError
			? unconfirmed
			: "Could not send the message. Your draft is still here.";
	} finally {
		draft.pendingText = "";
		busy.value = false;
	}
}
</script>

<template>
	<dialog ref="dialog" class="rdc-access-dialog" aria-label="Document access" @keydown.esc.stop @close="warning = null">
		<template v-if="warning && draft.record">
			<strong>Document access restricted</strong>
			<p>{{ draft.record.link_doctype }} &middot; {{ draft.record.link_document }}</p>
			<p v-if="warning.unknown">This channel has too many readers to verify access for everyone.</p>
			<template v-else>
				<p v-if="warning.total === 1">{{ warning.blocked[0] }} can't read this document.</p>
				<template v-else>
					<p>{{ warning.total - warning.blocked.length }} of {{ warning.total }} other members can read this document.</p>
					<p>Without access: {{ warning.blocked.join(", ") }}</p>
				</template>
			</template>
			<p>Message not sent. Your draft is unchanged.</p>
			<Button autofocus @click="dialog.close()">Cancel</Button>
		</template>
	</dialog>
	<form class="rdc-composer" @submit.prevent="send()">
		<div v-if="draft.replyTo" class="rdc-tools">
			<span class="rdc-quote">Replying to {{ messageLabel(original) }}</span>
			<Button type="button" variant="ghost" icon="lucide-x" aria-label="Cancel reply"
				:disabled="busy" @click="replyTo()" />
		</div>
		<div v-if="draft.files.length || draft.record" class="rdc-staged">
			<Button
				v-for="(file, index) in draft.files"
				:key="index"
				:disabled="busy"
				:aria-label="'Remove ' + file.file.name"
				@click="removeFile(index)"
			>
				{{ file.file.name }} &times;
			</Button>
			<Button
				v-if="draft.record"
				:disabled="busy"
				:aria-label="'Remove ' + draft.record.link_document"
				@click="removeRecord"
			>
				{{ draft.record.link_document }} &times;
			</Button>
		</div>

		<div v-if="tool" class="rdc-tools-panel">
			<template v-if="tool === 'format'">
				<Button
					v-for="[label, marker] in formats"
					:key="label"
					@click="insert(marker, marker)"
					>{{ label }}</Button
				>
			</template>
			<template v-else-if="tool === 'emoji'">
				<Button v-for="icon in emoji" :key="icon" variant="ghost" @click="insert(icon)">{{
					icon
				}}</Button>
			</template>
			<template v-else-if="tool === 'mention'">
				<TextInput
					v-model="query"
					aria-label="Search Raven users"
					placeholder="Search Raven users"
					class="rdc-full-row"
					@keydown.enter.prevent
				/>
				<Button
					v-for="person in mentions"
					:key="person.name"
					@click="insert('@' + person.name + ' ')"
					>{{ person.full_name || person.name }}</Button
				>
				<small v-if="!mentions.length">No matching Raven users.</small>
			</template>
			<small v-else-if="tool === 'record' && !Link" role="status">Loading document picker...</small>
			<template v-else-if="tool === 'record'">
				<div class="rdc-full-row">
					<Link
						v-model="doctype"
						label="Document type"
						doctype="DocType"
						:filters="{ issingle: 0, istable: 0 }"
						@update:model-value="record = null"
					/>
					<Link
						v-if="doctype"
						:key="doctype"
						v-model="record"
						label="Document"
						:doctype="doctype"
					/>
				</div>
				<Button :disabled="!record" :loading="busy" @click="linkRecord"
					>Link document</Button
				>
			</template>
			<template v-else-if="tool === 'poll'">
				<TextInput
					v-model="question"
					aria-label="Poll question"
					placeholder="Poll question"
					class="rdc-full-row"
					:disabled="busy"
					@keydown.enter.prevent
				/>
				<Textarea
					v-model="options"
					rows="2"
					aria-label="Poll options"
					placeholder="One option per line"
					class="rdc-full-row"
					:disabled="busy"
				/>
				<Checkbox v-model="multiple" label="Multiple choices" :disabled="busy" />
				<Checkbox v-model="anonymous" label="Anonymous voting" :disabled="busy" />
				<Button :loading="busy" @click="postPoll">Post poll</Button>
			</template>
		</div>

		<ErrorMessage v-if="error" :message="error" role="status" />
		<Textarea
			ref="field"
			:model-value="draft.pendingText ? '' : draft.text"
			aria-label="Message"
			placeholder="Write a message"
			:rows="2"
			maxlength="8000"
			:disabled="busy"
			@update:model-value="edit"
			@keydown="onDraftKey"
		/>
		<div class="rdc-composer-actions">
			<div class="rdc-tools" role="group" aria-label="Message tools">
				<input ref="files" type="file" multiple hidden @change="addFiles" />
				<Button
					v-for="action in toolbar"
					:key="action.key"
					size="sm"
					variant="ghost"
					:icon="action.icon"
					:tooltip="action.label"
					:aria-label="action.label"
					:aria-expanded="action.key === 'files' ? undefined : tool === action.key"
					:disabled="busy || (!!draft.replyTo && action.key === 'poll')"
					@click="chooseTool(action.key)"
				/>
			</div>
			<Button type="submit" theme="blue" variant="solid" :loading="busy">Send</Button>
		</div>
	</form>
</template>
