<script setup>
import { computed, nextTick, ref, toRef } from "vue";
import { Button, Checkbox, ErrorMessage, Textarea, TextInput } from "frappe-ui";
import { Link } from "../../../frappe/ui/src/components/Link/index.ts";
import { api, rpc, messageHTML, uploadAttachment } from "../services/raven.mjs";

const props = defineProps({
	channelId: { type: String, required: true },
	draft: { type: Object, required: true },
	people: { type: Array, required: true },
	user: { type: String, required: true },
});
const emit = defineEmits(["sent"]);
const field = ref();
const files = ref();
const tool = ref("");
const busy = toRef(props.draft, "busy");
const error = ref("");
const query = ref("");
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
	{ key: "record", label: "Link an ERP record", icon: "lucide-file-text" },
];
const formats = [
	["Bold", "**"],
	["Italic", "*"],
	["Strike", "~~"],
	["Code", String.fromCharCode(96)],
];
const emoji = [
	0x1f604, 0x1f602, 0x1f642, 0x1f914, 0x1f44d, 0x1f44f, 0x1f389, 0x1f64f, 0x2764, 0x2705,
].map((code) => String.fromCodePoint(code));
const mentions = computed(() => {
	const search = query.value.trim().toLowerCase();
	return props.people
		.filter(
			(person) =>
				person.enabled &&
				person.name !== props.user &&
				[person.full_name, person.name].some((value) =>
					value?.toLowerCase().includes(search)
				)
		)
		.slice(0, 12);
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
defineExpose({ focus });

function edit(text) {
	props.draft.text = text;
	props.draft.key = undefined;
}

async function insert(value, suffix = "") {
	const input = field.value.inputElement;
	const start = input.selectionStart;
	const end = input.selectionEnd;
	const selected = suffix ? input.value.slice(start, end) : "";
	const text = input.value.slice(0, start) + value + selected + suffix + input.value.slice(end);
	if (text.length > 8000) {
		error.value = "The message is too long.";
		return;
	}
	edit(text);
	tool.value = "";
	await nextTick();
	focus();
	const selectionStart = start + value.length;
	input.setSelectionRange(selectionStart, selectionStart + selected.length);
}

function chooseTool(key) {
	if (key === "files") {
		files.value.click();
		return;
	}
	tool.value = tool.value === key ? "" : key;
	error.value = "";
}

function addFiles(event) {
	for (const file of event.target.files) props.draft.files.push({ file });
	props.draft.key = undefined;
	event.target.value = "";
	focus();
}

function removeFile(index) {
	props.draft.files.splice(index, 1);
	props.draft.key = undefined;
}

function removeRecord() {
	props.draft.record = null;
	props.draft.key = undefined;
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
		if (match?.name !== name) throw new Error("Record unavailable");
		props.draft.record = { link_doctype: type, link_document: name };
		props.draft.key = undefined;
		tool.value = "";
	} catch {
		error.value = "Could not read this record. Check your access and try again.";
	} finally {
		busy.value = false;
		await nextTick();
		if (!tool.value) focus();
	}
}

async function postPoll() {
	const title = question.value.trim();
	const choices = [
		...new Set(
			options.value
				.split("\n")
				.map((option) => option.trim())
				.filter(Boolean)
		),
	];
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
		for (const file of draft.files) file.uploaded ||= await uploadAttachment(file.file);
		const users = new Map(
			props.people.filter((person) => person.enabled).map((person) => [person.name, person])
		);
		await api(
			"raven_message.send_message_with_attachments",
			{
				channel_id: channelId,
				client_id: draft.key,
				content: text ? messageHTML(text, users) : "",
				files: draft.files.map((file) => file.uploaded),
				...draft.record,
			},
			true
		);
		draft.text = "";
		draft.files = [];
		removeRecord();
		tool.value = "";
		emit("sent", channelId);
	} catch {
		error.value = "Could not send the message. Your draft is still here.";
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<form class="rdc-composer" @submit.prevent="send">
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
						label="Record"
						:doctype="doctype"
					/>
				</div>
				<Button :disabled="!record" :loading="busy" @click="linkRecord"
					>Link record</Button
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
			:model-value="draft.text"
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
					:disabled="busy"
					@click="chooseTool(action.key)"
				/>
			</div>
			<Button type="submit" theme="blue" variant="solid" :loading="busy">Send</Button>
		</div>
	</form>
</template>
