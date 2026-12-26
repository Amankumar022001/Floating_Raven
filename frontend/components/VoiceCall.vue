<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { Button } from "frappe-ui";
import { rpc } from "../services/raven.mjs";
import { callRingtone } from "../services/call_ringtone.mjs";

const props = defineProps({
	channel: { type: Object, default: null },
	people: { type: Array, required: true },
	overlay: { type: Object, default: null },
	audioTarget: { type: Object, default: null },
	docked: { type: Boolean, default: false },
	desktop: { type: Object, required: true },
});
const emit = defineEmits(["open-drawer"]);
const EVENT = "raven_chat:voice_call";
const call = ref(null);
const ringtone = callRingtone();
const ringingSilenced = ref(false);
const audio = ref();
const muted = ref(false);
const playbackBlocked = ref(false);
const note = ref("");
const eligible = computed(
	() =>
		props.channel?.is_direct_message &&
		props.channel.peer_user_id &&
		props.channel.peer_user_id !== frappe.session.user &&
		!props.channel.is_self_message
);
const microphoneHint = "Open Desk over HTTPS or localhost to use the microphone.";
const supported = Boolean(
	window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.RTCPeerConnection
);
const status = computed(() => {
	if (call.value?.state === "incoming") return "Incoming voice call";
	if (call.value?.state === "ringing") return call.value.delivered ? "Ringing…" : "Calling…";
	if (call.value?.state === "connected") return "Voice call connected";
	return "Connecting…";
});
let connection, microphone, ringTimer, pulseTimer, recoveryTimer, noticeTimer;
let remoteEvents = Promise.resolve();
let waiting = [];
let candidates = [];

const request = (method, data) => rpc("raven_chat.calls." + method, data, true);
const label = (user) => props.people.find((person) => person.name === user)?.full_name || user;
const isCurrent = (current) => call.value === current;

function notify(message) {
	note.value = message;
	clearTimeout(noticeTimer);
	noticeTimer = setTimeout(() => (note.value = ""), 7000);
}

function silenceRinging() {
	ringtone.stop();
	ringingSilenced.value = true;
}

function cleanup() {
	ringtone.stop();
	ringingSilenced.value = false;
	if (call.value?.id) props.desktop.close("call:" + call.value.id);
	clearTimeout(ringTimer);
	clearTimeout(recoveryTimer);
	clearInterval(pulseTimer);
	if (connection) {
		connection.onconnectionstatechange = null;
		connection.onicecandidate = null;
		connection.ontrack = null;
		connection.close();
		connection = null;
	}
	microphone?.getTracks().forEach((track) => track.stop());
	microphone = null;
	if (audio.value) audio.value.srcObject = null;
	waiting = [];
	candidates = [];
	remoteEvents = Promise.resolve();
	muted.value = false;
	playbackBlocked.value = false;
	call.value = null;
}

async function end(action = "end", message = "") {
	const id = call.value?.id;
	cleanup();
	if (message) notify(message);
	if (id) await request("respond", { call_id: id, action }).catch(() => {});
}

function armRing(current, timeout) {
	clearTimeout(ringTimer);
	ringTimer = setTimeout(() => {
		if (isCurrent(current))
			end("end", current.state === "incoming" ? "Missed voice call." : "No answer.");
	}, timeout * 1000);
}

async function acquireMicrophone(current) {
	const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
	if (!isCurrent(current)) {
		stream.getTracks().forEach((track) => track.stop());
		return false;
	}
	microphone = stream;
	return true;
}

async function start() {
	if (!eligible.value || call.value) return;
	if (!supported) return notify(microphoneHint);
	const channel = props.channel;
	call.value = {
		state: "starting",
		name: channel.full_name || label(channel.peer_user_id),
		outgoing: true,
	};
	const current = call.value;
	try {
		if (!(await acquireMicrophone(current))) return;
		const response = await request("start", { channel_id: channel.name });
		if (!isCurrent(current)) {
			if (response.call_id)
				await request("respond", { call_id: response.call_id, action: "end" });
			return;
		}
		if (response.state === "busy") {
			cleanup();
			notify("One of you is already on a call.");
			return;
		}
		current.id = response.call_id;
		current.delivered = current.earlyRing === current.id;
		current.servers = response.ice_servers;
		current.state = "ringing";
		armRing(current, response.timeout);
	} catch {
		if (isCurrent(current))
			end(
				"end",
				"Could not start the call. Check your microphone permissions and try again."
			);
	}
}

async function accept() {
	if (call.value?.state !== "incoming") return;
	if (!supported) return notify(microphoneHint);
	const current = call.value;
	props.desktop.close("call:" + current.id);
	ringtone.stop();
	current.state = "answering";
	try {
		if (!(await acquireMicrophone(current))) return;
		const response = await request("respond", { call_id: current.id, action: "accept" });
		if (!isCurrent(current)) return;
		if (response.state !== "active") return end("end", "This call has ended.");
		createConnection(current, response.ice_servers);
	} catch {
		if (isCurrent(current))
			end("end", "Could not answer. Check your microphone permissions and try again.");
	}
}

function playAudio() {
	audio.value?.play().then(
		() => (playbackBlocked.value = false),
		() => (playbackBlocked.value = true)
	);
}

function toggleMute() {
	if (!microphone) return;
	muted.value = !muted.value;
	microphone.getAudioTracks().forEach((track) => (track.enabled = !muted.value));
}

async function activeRequest(current, method, data) {
	if (!isCurrent(current)) return;
	const response = await request(method, { call_id: current.id, ...data });
	if (isCurrent(current) && response.state === "ended") end("end", "Call ended.");
}

function sendSignal(current, kind, payload) {
	return activeRequest(current, "signal", { kind, payload });
}

function connectionFailed(current) {
	if (isCurrent(current)) end("end", "Could not connect the call.");
}

function createConnection(current, iceServers) {
	clearTimeout(ringTimer);
	current.state = "connecting";
	const pc = new RTCPeerConnection({ iceServers });
	connection = pc;
	for (const track of microphone.getAudioTracks()) pc.addTrack(track, microphone);

	pc.ontrack = ({ streams, track }) => {
		if (audio.value && isCurrent(current)) {
			audio.value.srcObject = streams[0] || new MediaStream([track]);
			playAudio();
		}
	};
	pc.onicecandidate = ({ candidate }) => {
		if (candidate) sendSignal(current, "candidate", candidate.toJSON()).catch(() => connectionFailed(current));
	};
	function waitForConnection(delay, message) {
		clearTimeout(recoveryTimer);
		recoveryTimer = setTimeout(() => {
			if (isCurrent(current) && pc.connectionState !== "connected") end("end", message);
		}, delay);
	}
	pc.onconnectionstatechange = () => {
		if (!isCurrent(current)) return;
		clearTimeout(recoveryTimer);
		if (pc.connectionState === "connected") {
			current.state = "connected";
			activeRequest(current, "respond", { action: "connected" }).catch(() => {});
		}
		if (pc.connectionState === "failed") end("end", "The audio connection failed.");
		if (pc.connectionState === "disconnected") {
			current.state = "connecting";
			waitForConnection(15000, "The audio connection was lost.");
		}
	};
	pulseTimer = setInterval(async () => {
		try {
			await activeRequest(current, "heartbeat");
		} catch {
			// WebRTC may still be connected during a brief HTTP interruption.
		}
	}, 18000);
	waitForConnection(25000, "The audio connection could not be established.");

	const buffered = waiting;
	waiting = [];
	for (const event of buffered) queueSignal(current, event);
	return pc;
}

function queueSignal(current, event) {
	remoteEvents = remoteEvents
		.then(async () => {
			const pc = connection;
			if (!pc || !isCurrent(current)) return;
			if (event.kind === "candidate") {
				if (pc.remoteDescription) await pc.addIceCandidate(event.payload);
				else candidates.push(event.payload);
				return;
			}
			await pc.setRemoteDescription(event.payload);
			if (!isCurrent(current)) return;
			for (const candidate of candidates.splice(0)) await pc.addIceCandidate(candidate);
			if (event.kind === "offer") {
				const answer = await pc.createAnswer();
				await pc.setLocalDescription(answer);
				await sendSignal(current, "answer", pc.localDescription.toJSON());
			}
		})
		.catch(() => connectionFailed(current));
}

async function onEvent(event) {
	if (event.kind === "ring") {
		if (!call.value) {
			call.value = {
				id: event.call_id,
				state: "incoming",
				name: event.caller_name || label(event.caller),
			};
			armRing(call.value, event.timeout);
			ringtone.start();
			const incoming = call.value;
			request("respond", { call_id: incoming.id, action: "ringing" }).then(response => {
				if (isCurrent(incoming) && incoming.state === "incoming" && response.state !== "ringing")
					cleanup();
			}).catch(() => {});
			props.desktop.show(
				"call:" + event.call_id,
				call.value.name,
				"Incoming Raven voice call",
				() => emit("open-drawer"),
				event.timeout * 1000
			);
		}
		return;
	}
	const current = call.value;
	if (event.kind === "ringing" && current?.outgoing) {
		if (!current.id) current.earlyRing = event.call_id;
		else if (current.id === event.call_id) current.delivered = true;
		return;
	}
	if (!current || current.id !== event.call_id) return;
	if (event.kind === "answered_elsewhere") {
		if (current.state === "incoming") cleanup();
		return;
	}
	if (event.kind === "ended" || event.kind === "declined") {
		cleanup();
		notify(event.kind === "declined" ? "Call declined." : "Call ended.");
		return;
	}
	if (event.kind === "accepted" && current.outgoing && current.state === "ringing") {
		try {
			const pc = createConnection(current, current.servers);
			await pc.setLocalDescription(await pc.createOffer());
			await sendSignal(current, "offer", pc.localDescription.toJSON());
		} catch {
			connectionFailed(current);
		}
		return;
	}
	if (["offer", "answer", "candidate"].includes(event.kind)) {
		if (connection) queueSignal(current, event);
		else waiting.push(event);
	}
}

function unload() {
	ringtone.stop();
	const id = call.value?.id;
	if (!id) return;
	fetch("/api/method/raven_chat.calls.respond", {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Frappe-CSRF-Token": frappe.csrf_token },
		body: JSON.stringify({ call_id: id, action: "end" }),
		keepalive: true,
	}).catch(() => {});
}

onMounted(() => {
	document.addEventListener("pointerdown", ringtone.unlock, true);
	document.addEventListener("keydown", ringtone.unlock, true);
	frappe.realtime.on(EVENT, onEvent);
	window.addEventListener("pagehide", unload);
});
onBeforeUnmount(() => {
	document.removeEventListener("pointerdown", ringtone.unlock, true);
	document.removeEventListener("keydown", ringtone.unlock, true);
	ringtone.dispose();
	frappe.realtime.off(EVENT, onEvent);
	window.removeEventListener("pagehide", unload);
	unload();
	cleanup();
	clearTimeout(noticeTimer);
});
</script>

<template>
	<Button
		v-if="eligible"
		icon="lucide-phone"
		variant="ghost"
		aria-label="Start voice call"
		title="Start voice call"
		:disabled="Boolean(call)"
		@click="start"
	/>
	<Teleport v-if="overlay" :to="overlay">
		<section
			v-if="call"
			class="rdc-call"
			:class="{ 'rdc-call--docked': docked }"
			:data-state="call.state"
			aria-label="Raven voice call"
		>
			<div class="rdc-call-identity" role="status">
				<span class="rdc-call-symbol" aria-hidden="true">
					<span
						:class="
							call.state === 'incoming' ? 'lucide-phone-incoming' : 'lucide-phone'
						"
					></span>
				</span>
				<div class="rdc-call-person">
					<strong>{{ call.name }}</strong>
					<span class="rdc-call-status"><i aria-hidden="true"></i>{{ status }}</span>
				</div>
			</div>
			<div class="rdc-call-actions">
				<template v-if="call.state === 'incoming'">
					<Button
						v-if="!ringingSilenced"
						icon="lucide-bell-off"
						variant="ghost"
						aria-label="Silence ringtone"
						title="Silence ringtone"
						@click="silenceRinging"
					/>
					<Button
						class="rdc-call-decline"
						icon-left="lucide-phone-off"
						@click="end('decline')"
					>
						Decline
					</Button>
					<Button class="rdc-call-accept" icon-left="lucide-phone" @click="accept">
						Accept
					</Button>
				</template>
				<template v-else>
					<Button
						v-if="call.state === 'connected'"
						variant="ghost"
						:icon-left="muted ? 'lucide-mic-off' : 'lucide-mic'"
						@click="toggleMute"
						>{{ muted ? "Unmute" : "Mute" }}</Button
					>
					<Button v-if="playbackBlocked" variant="subtle" @click="playAudio"
						>Play audio</Button
					>
					<Button class="rdc-call-decline" icon-left="lucide-phone-off" @click="end()">
						Hang up
					</Button>
				</template>
			</div>
		</section>
		<p
			v-if="note"
			class="rdc-call-note"
			:class="{ 'rdc-call-note--docked': docked }"
			role="status"
		>
			{{ note }}
		</p>
	</Teleport>
	<Teleport v-if="audioTarget" :to="audioTarget">
		<audio ref="audio" autoplay></audio>
	</Teleport>
</template>
