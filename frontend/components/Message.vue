<script setup>
import { computed, ref, watch } from "vue";
import { Button, Checkbox, ErrorMessage, Radio, RadioGroup } from "frappe-ui";
import { api, excerpt, messageLabel, hasDocumentLink, messageBody } from "../services/raven.mjs";
import DocumentLink from "./DocumentLink.vue";
import MessageActions from "./MessageActions.vue";

const props = defineProps({
	open: Boolean,
	accessRevision: Number,
	original: Object,
	pinned: Boolean,
	message: { type: Object, required: true },
	user: { type: String, required: true },
});
const formatTime = (value) => frappe.datetime.str_to_user(value);
const emit = defineEmits(["changed", "action"]);
const expanded = ref(false);
let pollRequest = 0;
watch(() => [props.message.pollRevision, props.message], () => {
	if (expanded.value && props.message.poll_id) loadPoll();
});

const loading = ref(false);
const error = ref("");
const poll = ref(null);
const votes = ref([]);
const selected = ref([]);
const selection = ref();
const voteDisabled = computed(() => loading.value || Boolean(votes.value.length || poll.value?.is_disabled));
const own = computed(() => props.message.owner === props.user && !props.message.is_bot_message);
const question = computed(() => props.message.content?.split("\n")[0] || "View poll");
const label = (option) => option.option + " (" + (option.votes || 0) + ")";
const attachment = computed(() => {
	if (!props.message.file) return;
	try {
		const url = new URL(props.message.file, window.location.href);
		if (url.origin === window.location.origin && /^\/(?:private\/)?files\//.test(url.pathname))
			return url.href;
	} catch {
		/* Ignore malformed file links. */
	}
});
const record = computed(() => hasDocumentLink(props.message));

const vMessageBody = {
	mounted(element, { value }) {
		element.replaceChildren(messageBody(value));
	},
	updated(element, { value, oldValue }) {
		if (value !== oldValue) element.replaceChildren(messageBody(value));
	},
};

defineExpose({
	refreshPoll() {
		if (expanded.value && props.message.poll_id) return loadPoll(true);
	},
});

async function loadPoll(recovering = false) {
	const request = ++pollRequest;
	loading.value = true;
	error.value = "";
	try {
		const result = await api("raven_poll.get_poll", { message_id: props.message.name });
		if (request !== pollRequest || result.poll.name !== props.message.poll_id) return;
		poll.value = result.poll;
		votes.value = result.current_user_votes.map((vote) => vote.option);
		selected.value = [...votes.value];
		selection.value = votes.value[0];
	} catch {
		if (request === pollRequest) {
			error.value = "Could not load the poll. Reopen it to try again.";
			if (recovering && expanded.value) throw new Error("Poll recovery failed");
		}
	} finally {
		if (request === pollRequest) loading.value = false;
	}
}

function togglePoll() {
	expanded.value = !expanded.value;
	if (expanded.value) loadPoll();
}

function choose(option, checked) {
	selected.value = checked
		? [...selected.value, option]
		: selected.value.filter((value) => value !== option);
}

async function vote() {
	const options = poll.value.is_multi_choice
		? selected.value
		: [selection.value].filter(Boolean);
	if (!votes.value.length) {
		const limit = poll.value.max_choices;
		if (!options.length) {
			error.value = "Choose an option before voting.";
			return;
		}
		if (limit && options.length > limit) {
			error.value = Number(limit) === 1 ? "Choose one option." : `Choose up to ${limit} options.`;
			return;
		}
	}
	loading.value = true;
	try {
		if (votes.value.length)
			await api("raven_poll.retract_vote", { poll_id: poll.value.name }, true);
		else
			await api(
				"raven_poll.add_vote",
				{ message_id: props.message.name, option_id: options },
				true
			);
		await loadPoll();
	} catch {
		error.value = "Could not update your vote. Try again.";
	} finally {
		loading.value = false;
	}
}
</script>

<template>
	<div
		class="rdc-message"
		:class="{ 'rdc-mine': own }"
		:data-message-id="message.name"
		:data-channel-id="message.channel_id"
		:data-creation="message.creation"
	>
		<button v-if="message.is_reply && message.linked_message" type="button" class="rdc-quote"
			title="Show original message" @click="emit('action', 'jump', message)">
			{{ messageLabel(original) }}
		</button>
		<template v-if="message.poll_id">
			<Button
				variant="ghost"
				icon-left="lucide-chart-column"
				:aria-expanded="expanded"
				@click="togglePoll"
				>{{ question }}</Button
			>
			<div v-if="expanded" class="rdc-poll-card">
				<template v-if="poll">
					<template v-if="poll.is_multi_choice">
						<Checkbox
							v-for="option in poll.options"
							:key="option.name"
							:model-value="selected.includes(option.name)"
							:label="label(option)"
							:disabled="voteDisabled"
							@update:model-value="choose(option.name, $event)"
						/>
					</template>
					<RadioGroup
						v-else
						v-model="selection"
						aria-label="Poll options"
						:disabled="voteDisabled"
					>
						<Radio
							v-for="option in poll.options"
							:key="option.name"
							:value="option.name"
							:label="label(option)"
						/>
					</RadioGroup>
					<span v-if="poll.is_disabled">Poll closed</span>
					<Button v-else :loading="loading" @click="vote">{{
						votes.length ? "Retract vote" : "Vote"
					}}</Button>
				</template>
				<span v-else-if="loading" role="status">Loading poll...</span>
				<ErrorMessage v-if="error" :message="error" role="status" />
			</div>
		</template>
		<template v-else>
			<div v-if="message.text" v-message-body="message.text"></div>
			<Button
				v-if="attachment"
				:href="attachment"
				variant="ghost"
				icon-left="lucide-paperclip"
				>{{ excerpt(message) || "Open attachment" }}</Button
			>
			<DocumentLink v-if="record && open" :key="accessRevision" :message-id="message.name" />
			<span v-if="!message.text && !attachment && !record">{{
				excerpt(message) || "Message"
			}}</span>
		</template>
		<small v-if="message.message_type === 'System'" class="rdc-hint">
			{{ formatTime(message.creation) }}
		</small>
		<small v-else-if="Number(message.is_edited) === 1" class="rdc-hint">Edited</small>
		<MessageActions
			v-if="message.name && message.message_type !== 'System'"
			:message="message"
			:open="open"
			:own="own"
			:pinned="pinned"
			@action="emit('action', $event, message)"
			:user="user"
			@changed="(kind, row, saved) => emit('changed', kind, row, saved)"
		/>
	</div>
</template>
