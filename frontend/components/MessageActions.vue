<script setup>
import { computed, nextTick, ref, watch } from "vue";
import { Button, ErrorMessage, Textarea } from "frappe-ui";
import { reactionEntries } from "../services/message_window.mjs";
import { emoji, editableDraft, editMessage, removeMessage, toggleReaction } from "../services/raven.mjs";

const props = defineProps({ message: Object, own: Boolean, pinned: Boolean, user: String, open: Boolean });
const emit = defineEmits(["changed", "action"]);
const mode = ref("");
const busy = ref(false);
const error = ref("");
const draft = ref("");
const editor = ref();
const pinLabel = computed(() => props.pinned ? "Unpin message" : "Pin message");
const reactions = computed(() => reactionEntries(props.message.message_reactions) || []);
const editable = computed(() => props.own && !props.message.poll_id && props.message.text
	? editableDraft(props.message.text) : null);
let original;

function close() {
	mode.value = "";
	error.value = "";
	draft.value = "";
}
watch(() => [props.open, props.message.name], close);
async function show(action) {
	const previous = mode.value;
	close();
	if (action === previous) return;
	mode.value = action;
	if (action === "edit") {
		original = props.message.text;
		draft.value = editable.value;
		await nextTick();
		editor.value?.querySelector("textarea")?.focus();
	}
}

async function submit(kind, key, item) {
	if (busy.value || !props.open) return;
	const row = props.message;
	if (kind === "message_edited" && original !== row.text) {
		error.value = "Message changed. Cancel and reopen the editor.";
		return;
	}
	busy.value = true;
	error.value = "";
	try {
		let saved;
		if (kind === "message_reacted") await toggleReaction(row.name, key, item);
		else if (kind === "message_deleted") saved = await removeMessage(row.name);
		else saved = await editMessage(row.name, draft.value);
		close();
		emit("changed", kind, row, saved);
	} catch {
		error.value = "Could not update this message. Check your access and try again.";
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<div class="rdc-actions" @keydown.esc.stop="close">
		<div v-if="mode === 'edit'" ref="editor" class="rdc-edit">
			<Textarea v-model="draft" maxlength="8000" aria-label="Edit message" :disabled="busy" :rows="3" />
			<div class="rdc-tools">
				<Button :disabled="busy" @click="close">Cancel</Button>
				<Button variant="solid" :loading="busy" :disabled="!draft.trim() || draft === editable"
					@click="submit('message_edited')">Save</Button>
			</div>
		</div>
		<div v-else-if="mode === 'delete'" class="rdc-tools">
			<span>Permanently delete this message?</span>
			<Button :disabled="busy" @click="close">Cancel</Button>
			<Button theme="red" variant="solid" :loading="busy"
				@click="submit('message_deleted')">Delete</Button>
		</div>
		<template v-else>
			<div class="rdc-tools">
				<button v-for="[key, item] in reactions" :key="key" type="button"
					class="rdc-chip" :title="item.users.join(', ')" :disabled="busy"
					:aria-pressed="item.users.includes(user)"
					@click="submit('message_reacted', key, item)">
					{{ item.is_custom ? ':' + key + ':' : item.reaction }} {{ item.count }}
				</button>
				<Button variant="ghost" icon="lucide-reply" title="Reply" aria-label="Reply"
					:disabled="busy" @click="emit('action', 'reply')" />
				<Button variant="ghost" :icon="pinned ? 'lucide-pin-off' : 'lucide-pin'"
					:title="pinLabel" :aria-label="pinLabel" :disabled="busy"
					@click="emit('action', pinned ? 'unpin' : 'pin')" />
				<Button v-if="!message.poll_id && !message.raven_chat_restricted" variant="ghost"
					icon="lucide-forward" title="Forward message" aria-label="Forward message"
					:disabled="busy" @click="emit('action', 'forward')" />
				<Button variant="ghost" icon="lucide-smile-plus" title="Add reaction"
					aria-label="Add reaction" :aria-expanded="mode === 'react'"
					:disabled="busy" @click="show('react')" />
				<Button v-if="editable !== null" variant="ghost" icon="lucide-pencil"
					aria-label="Edit message" title="Edit message" :disabled="busy" @click="show('edit')" />
				<Button v-if="own && !message.is_thread" variant="ghost" icon="lucide-trash-2"
					aria-label="Delete message" title="Delete message" :disabled="busy" @click="show('delete')" />
			</div>
			<div v-if="mode === 'react'" class="rdc-tools">
				<button v-for="symbol in emoji" :key="symbol" type="button" class="rdc-chip"
					:disabled="busy" @click="submit('message_reacted', symbol)">{{ symbol }}</button>
			</div>
		</template>
		<ErrorMessage v-if="error" :message="error" role="status" />
	</div>
</template>
