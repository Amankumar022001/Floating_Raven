"""Recipient checks and explicit, read-only access requests for drawer links."""

import hashlib
import time
from contextvars import ContextVar

import frappe
import frappe.share
from frappe import _

from raven_chat import document_links as links

TTL = 86400
_checked = ContextVar("raven_chat_checked_audience", default=None)


def _deny():
	frappe.throw(_("Document access unavailable."), frappe.PermissionError)


def _members(channel_id, *, sender=None):
	"""Return the audience, including inherited readers. The sender must be a member."""
	if not links._identifier(channel_id):
		_deny()
	channel = frappe.get_doc("Raven Channel", channel_id)
	if channel.is_archived or not channel.has_permission("read"):
		_deny()
	members = set(frappe.get_all("Raven Channel Member", filters={"channel_id": channel_id}, pluck="user_id"))
	if (sender if sender is not None else frappe.session.user) not in members:
		_deny()
	# Raven grants thread access through its parent, including non-participants.
	# Keep the thread's own members too. A malformed parent must never imply
	# that there are no other readers.
	if channel.is_thread:
		parent = frappe.db.get_value("Raven Message", channel.channel_name, "channel_id")
		if not parent:
			_deny()
		channel = frappe.get_doc("Raven Channel", parent)
		if channel.is_thread or channel.is_archived or not channel.has_permission("read"):
			_deny()
		members.update(frappe.get_all(
			"Raven Channel Member", filters={"channel_id": parent}, pluck="user_id"
		))

	if not channel.is_direct_message and channel.type in ("Public", "Open"):
		if not channel.workspace:
			_deny()
		members.update(frappe.get_all(
			"Raven Workspace Member", filters={"workspace": channel.workspace}, pluck="user"
		))
	if not all(links._identifier(user) for user in members):
		_deny()
	return members


def _active_accounts(owner, requester):
	"""Use current account rows, never a cached Raven membership snapshot."""
	user = frappe.qb.DocType("User")
	profile = frappe.qb.DocType("Raven User")
	rows = (
		frappe.qb.from_(user)
		.join(profile)
		.on(profile.user == user.name)
		.select(user.name)
		.where(user.name.isin([owner, requester]) & (user.enabled == 1) & (profile.enabled == 1))
	).run()
	return {row[0] for row in rows} == {owner, requester}


@frappe.whitelist(methods=["POST"])
def audience(channel_id: str, link_doctype: str, link_document: str):
	links._require(link_doctype, link_document)
	recipients = _members(channel_id) - {frappe.session.user}
	doc = frappe.get_doc(link_doctype, link_document)
	# Bound permission work on large channels. Unchecked readers require a protected send.
	if len(recipients) > 100:
		return {"total": len(recipients), "unknown": True, "can_share": doc.has_permission("share")}
	blocked = []
	for user in sorted(recipients):
		if not doc.has_permission("read", user=user):
			blocked.append(user)
	return {"total": len(recipients), "blocked": blocked, "can_share": doc.has_permission("share")}


def require_native_audience(channel_id, doctype, name):
	if _checked.get() == (channel_id, doctype, name):
		return
	check = audience(channel_id, doctype, name)
	if check.get("unknown") or check.get("blocked"):
		frappe.throw(_("Not everyone can read this document. Send a protected link from Floating Raven."), frappe.PermissionError)


@frappe.whitelist(methods=["POST"])
def send_checked(
	channel_id: str, link_doctype: str, link_document: str, client_id: str, content: str = "", files: list | None = None
):
	"""Recheck the audience after upload and before native message creation."""
	if not links._identifier(client_id):
		_deny()
	check = audience(channel_id, link_doctype, link_document)
	if check.get("unknown") or check.get("blocked"):
		return {"warning": check}
	token = _checked.set((channel_id, link_doctype, link_document))
	try:
		return links.send(
			channel_id, content=content, files=files, client_id=client_id,
			link_doctype=link_doctype, link_document=link_document,
		)
	finally:
		_checked.reset(token)


@frappe.whitelist(methods=["POST"])
def send_protected(channel_id: str, link_doctype: str, link_document: str, client_id: str, content: str = ""):
	"""Send an encrypted document reference without granting access."""
	_members(channel_id)
	if not links._identifier(client_id) or not links._identifier(link_document):
		_deny()
	links.check_caption(link_document, content)
	token = links.protected_send.set((channel_id, link_doctype, link_document, client_id))
	try:
		rows = links.send(channel_id, content=content, client_id=client_id,
			link_doctype=link_doctype, link_document=link_document)
		if len(rows or []) != 1 or rows[0].owner != frappe.session.user or rows[0].channel_id != channel_id:
			_deny()
		if rows[0].link_document or links.target_of(rows[0]) != (link_doctype, link_document):
			_deny()
		return rows
	finally:
		links.protected_send.reset(token)


def _validate(message_id, requester):
	if not links._identifier(message_id):
		_deny()
	message = frappe.get_doc("Raven Message", message_id)
	if not message.has_permission("read") or requester == message.owner:
		_deny()
	if frappe.session.user not in (requester, message.owner):
		_deny()
	# Public workspace and parent-channel readers can read a message without
	# joining its channel. Recheck access at request, listing and approval.
	if requester not in _members(message.channel_id, sender=message.owner):
		_deny()
	if not _active_accounts(message.owner, requester):
		_deny()
	other = message.owner if frappe.session.user == requester else requester
	if not message.has_permission("read", user=other):
		_deny()
	target = links.target_of(message)
	if not target or not all(links._identifier(part) for part in target) or not frappe.db.exists(*target):
		_deny()
	doc = frappe.get_doc(*target)
	if not doc.has_permission("read", user=message.owner) or not doc.has_permission("share", user=message.owner):
		_deny()
	if doc.has_permission("read", user=requester):
		_deny()
	return message.owner, doc


def _key(owner):
	return "raven_chat:requests:" + owner


def _load(owner):
	rows = frappe.cache.get_value(_key(owner), expires=True) or {}
	return {key: row for key, row in rows.items() if row["expires"] > time.time()}


def _lock(owner):
	return frappe.cache.lock(frappe.cache.make_key(_key(owner) + ":lock"), timeout=30, blocking_timeout=3)


def _identity(message_id, user, doc):
	return hashlib.sha256(frappe.as_json([message_id, user, doc.doctype, doc.name, doc.creation]).encode()).hexdigest()


@frappe.whitelist(methods=["POST"])
def request_access(message_id: str):
	user = frappe.session.user
	owner, doc = _validate(message_id, user)
	identity = _identity(message_id, user, doc)
	with _lock(owner):
		rows = _load(owner)
		if any(row["identity"] == identity for row in rows.values()):
			return True
		if len(rows) >= 100 or sum(row["user"] == user for row in rows.values()) >= 10:
			_deny()
		rows[frappe.generate_hash(length=24)] = {
			"message": message_id, "user": user, "identity": identity, "expires": time.time() + TTL
		}
		frappe.cache.set_value(_key(owner), rows, expires_in_sec=TTL)
		frappe.publish_realtime("raven_chat:requests", {}, user=owner, after_commit=True)
	return True


@frappe.whitelist(methods=["POST"])
def pending():
	owner = frappe.session.user
	result = []
	for key, row in _load(owner).items():
		try:
			sender, doc = _validate(row["message"], row["user"])
		except (frappe.PermissionError, frappe.DoesNotExistError):
			continue
		if sender == owner and row["identity"] == _identity(row["message"], row["user"], doc):
			result.append({"id": key, "user": row["user"], "doctype": doc.doctype, "name": doc.name})
	return result


@frappe.whitelist(methods=["POST"])
def decide(request_id: str, decision: str):
	owner = frappe.session.user
	with _lock(owner):
		rows = _load(owner)
		row = rows.pop(request_id, None)
		if not row or decision not in ("approve", "decline"):
			_deny()
		if decision == "approve":
			user = row["user"]
			sender, doc = _validate(row["message"], user)
			if sender != owner or row["identity"] != _identity(row["message"], user, doc):
				_deny()
			if frappe.share.get_share_name(doc.doctype, doc.name, user, 0):
				_deny()
			frappe.share.add(doc.doctype, doc.name, user, read=1, write=0, submit=0, share=0, notify=0)
		frappe.cache.set_value(_key(owner), rows, expires_in_sec=TTL)
		frappe.publish_realtime("raven_chat:requests", {}, user=owner, after_commit=True)
	return True
