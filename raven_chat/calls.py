"""Short-lived signaling for voice calls between Raven direct-message members."""

import base64
import hashlib
import hmac
import json
import re
import time
from uuid import uuid4

import frappe
from frappe import _

from raven_chat.references import system_message

RING_SECONDS = 35
PEER_TIMEOUT = 75
CACHE_SECONDS = 120
EVENT = "raven_chat:voice_call"


def _key(call_id):
	return f"raven_chat:voice:call:{call_id}"


def _slot(user):
	return f"raven_chat:voice:user:{user}"


def _lock():
	return frappe.cache.lock(frappe.cache.make_key("raven_chat:voice:lock"), timeout=8, blocking_timeout=3)


def _read(key):
	return frappe.cache.get_value(key, expires=True, use_local_cache=False)


def _get(call_id):
	if not re.fullmatch(r"[a-f0-9]{32}", call_id):
		return None
	return _read(_key(call_id))


def _store(call):
	frappe.cache.set_value(_key(call["id"]), call, expires_in_sec=CACHE_SECONDS)
	for user in (call["caller"], call["callee"]):
		frappe.cache.set_value(_slot(user), call["id"], expires_in_sec=CACHE_SECONDS)


def _expired(call, now):
	if call["state"] == "ringing":
		return now >= call["ring_until"]
	return any(now - seen >= PEER_TIMEOUT for seen in call["seen"].values())


def _release(call):
	frappe.cache.delete_value(_key(call["id"]))
	for user in (call["caller"], call["callee"]):
		if _read(_slot(user)) == call["id"]:
			frappe.cache.delete_value(_slot(user))


def _emit(user, kind, call_id, **data):
	frappe.publish_realtime(EVENT, {"kind": kind, "call_id": call_id, **data}, user=user)


def _peer(channel_id, current, *, required=True):
	# Read the whole DM in one statement. Keep disabled or missing accounts in
	# the result so a third member cannot be hidden by an enabled-user filter.
	channel = frappe.qb.DocType("Raven Channel")
	member = frappe.qb.DocType("Raven Channel Member")
	raven_user = frappe.qb.DocType("Raven User")
	user = frappe.qb.DocType("User")
	rows = (
		frappe.qb.from_(channel)
		.left_join(member)
		.on(member.channel_id == channel.name)
		.left_join(raven_user)
		.on(raven_user.name == member.user_id)
		.left_join(user)
		.on(user.name == member.user_id)
		.select(member.user_id, raven_user.enabled, user.enabled)
		.where(
			(channel.name == channel_id)
			& (channel.is_direct_message == 1)
			& (channel.is_archived == 0)
			& (channel.is_self_message == 0)
		)
	).run()
	users = {row[0] for row in rows}
	if not rows:
		error = _("Select an active Raven direct message.")
	elif current not in users or len(users) != 2 or None in users:
		error = _("You cannot call from this conversation.")
	elif not all(raven_enabled and enabled for _, raven_enabled, enabled in rows):
		error = _("Both participants need active Frappe and Raven accounts.")
	else:
		return next(iter(users - {current}))
	if required:
		frappe.throw(error, frappe.PermissionError)
	return None


def _ice_servers(user):
	servers = []
	if stun := frappe.conf.get("raven_call_stun_url"):
		servers.append({"urls": stun})
	if (turn := frappe.conf.get("raven_call_turn_url")) and (
		secret := frappe.conf.get("raven_call_turn_secret")
	):
		username = f"{int(time.time()) + 3600}:{user}"
		signature = hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()
		servers.append(
			{"urls": turn, "username": username, "credential": base64.b64encode(signature).decode()}
		)
	return servers


def _finish(call, *, declined=False):
	"""Finalize once under the call lock, even when both tabs report a timeout."""
	_release(call)
	_emit(call["caller"], "declined" if declined else "ended", call["id"])
	_emit(call["callee"], "ended", call["id"])
	if declined:
		text = "Voice call declined"
	elif call["state"] == "ringing":
		text = "Missed voice call"
	elif "connected_at" in call:
		minutes, seconds = divmod(max(0, int(time.time() - call["connected_at"])), 60)
		text = f"Voice call completed ({minutes:02d}:{seconds:02d})"
	else:
		text = "Voice call did not connect"
	system_message(call["channel_id"], text)


def _member(call_id, user):
	call = _get(call_id)
	if not call:
		return None
	if user not in (call["caller"], call["callee"]):
		frappe.throw(_("You are not a participant in this call."), frappe.PermissionError)
	# Calls cached before channel binding cannot safely be reauthorized.
	channel_id = call.get("channel_id")
	if not channel_id or _peer(channel_id, call["caller"], required=False) != call["callee"]:
		_release(call)
		for participant in (call["caller"], call["callee"]):
			_emit(participant, "ended", call_id)
		return None
	if _expired(call, time.time()):
		_finish(call)
		return None
	return call


@frappe.whitelist(methods=["POST"])
def start(channel_id: str):
	current = frappe.session.user
	peer = _peer(channel_id, current)
	now = time.time()
	with _lock():
		for user in (current, peer):
			if (existing := _read(_slot(user))) and (call := _get(existing)):
				if not _expired(call, now):
					return {"state": "busy"}
				_release(call)
		call_id = uuid4().hex
		_store(
			{
				"id": call_id,
				"channel_id": channel_id,
				"caller": current,
				"callee": peer,
				"state": "ringing",
				"ring_until": now + RING_SECONDS,
			}
		)
		_emit(
			peer,
			"ring",
			call_id,
			caller=current,
			caller_name=frappe.get_cached_value("Raven User", current, "full_name") or current,
			channel_id=channel_id,
			timeout=RING_SECONDS,
		)
	return {
		"state": "ringing",
		"call_id": call_id,
		"timeout": RING_SECONDS,
		"ice_servers": _ice_servers(current),
	}


@frappe.whitelist(methods=["POST"])
def respond(call_id: str, action: str):
	user = frappe.session.user
	if action not in {"accept", "decline", "end", "ringing", "connected"}:
		frappe.throw(_("Invalid call action."))
	with _lock():
		call = _member(call_id, user)
		if not call:
			return {"state": "ended"}
		other = call["callee"] if user == call["caller"] else call["caller"]
		if action == "ringing":
			if user != call["callee"]:
				frappe.throw(_("Only the recipient can confirm ringing."), frappe.PermissionError)
			if call["state"] == "ringing" and not call.get("delivered"):
				call["delivered"] = True
				_store(call)
				_emit(other, "ringing", call_id)
			return {"state": call["state"]}
		if action == "connected":
			if call["state"] == "active" and "connected_at" not in call:
				call["connected_at"] = time.time()
				_store(call)
			return {"state": call["state"]}
		if action in {"accept", "decline"} and (user != call["callee"] or call["state"] != "ringing"):
			frappe.throw(_("This call is no longer ringing for you."), frappe.PermissionError)
		if action == "accept":
			call["state"] = "active"
			call["seen"] = {call["caller"]: time.time(), call["callee"]: time.time()}
			_store(call)
			_emit(user, "answered_elsewhere", call_id)
			_emit(other, "accepted", call_id)
			return {"state": "active", "ice_servers": _ice_servers(user)}

		_finish(call, declined=action == "decline")
		return {"state": "ended"}


@frappe.whitelist(methods=["POST"])
def signal(call_id: str, kind: str, payload: dict):
	user = frappe.session.user
	if kind not in {"offer", "answer", "candidate"} or len(json.dumps(payload)) > 32768:
		frappe.throw(_("Invalid call signal."))
	if kind == "candidate":
		if not isinstance(payload.get("candidate"), str):
			frappe.throw(_("Invalid connection candidate."))
	elif payload.get("type") != kind or not isinstance(payload.get("sdp"), str):
		frappe.throw(_("Invalid call description."))
	with _lock():
		call = _member(call_id, user)
		if not call or call["state"] != "active":
			return {"state": "ended"}
		caller = user == call["caller"]
		if (kind == "offer" and not caller) or (kind == "answer" and caller):
			frappe.throw(_("Invalid call participant."), frappe.PermissionError)
		other = call["callee"] if caller else call["caller"]
		_emit(other, kind, call_id, payload=payload)
	return {"state": "active"}


@frappe.whitelist(methods=["POST"])
def heartbeat(call_id: str):
	user = frappe.session.user
	with _lock():
		call = _member(call_id, user)
		if not call or call["state"] != "active":
			return {"state": "ended"}
		call["seen"][user] = time.time()
		_store(call)
	return {"state": "active"}
