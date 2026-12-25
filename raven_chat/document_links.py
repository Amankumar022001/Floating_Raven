"""Validate native Raven links and resolve historical encrypted references."""

import json
from contextlib import contextmanager
from contextvars import ContextVar
from copy import copy
from html import unescape
from urllib.parse import unquote

import frappe
from frappe import _
from frappe.realtime import get_site_room
from frappe.utils import strip_html
from frappe.utils.password import decrypt, encrypt

KEY = "raven_chat_document"
protected_send = ContextVar("protected_send", default=None)
linked_batch = ContextVar("linked_batch", default=False)


@contextmanager
def notification_scope(has_link):
	"""File rows precede the linked caption. Protect their push payloads too."""
	token = linked_batch.set(bool(has_link) or linked_batch.get())
	try:
		yield
	finally:
		linked_batch.reset(token)


def _identifier(value):
	return isinstance(value, str) and 0 < len(value) <= 140 and value.strip() == value and "\0" not in value


def _readable_doc(doctype, name):
	if not _identifier(doctype) or not _identifier(name):
		return None
	if not frappe.db.exists("DocType", doctype):
		return None
	meta = frappe.get_meta(doctype)
	if meta.istable or meta.is_virtual or meta.issingle or meta.name != doctype:
		return None
	if not frappe.db.exists(doctype, name):
		return None
	doc = frappe.get_doc(doctype, name)
	return doc if str(doc.name) == name and doc.has_permission("read") else None


def _readable(doctype, name):
	return bool(_readable_doc(doctype, name))


def _require(doctype, name):
	doc = _readable_doc(doctype, str(name) if type(name) is int else name)
	if not doc:
		frappe.throw(_("Cannot share or open this document."), frappe.PermissionError)
	return doc


@frappe.whitelist(methods=["POST"])
def send(
	channel_id: str,
	content: str | None = None,
	files: list[dict] | str | None = None,
	client_id: str | None = None,
	is_reply: bool = False,
	linked_message: str | None = None,
	send_silently: bool = False,
	link_doctype: str | None = None,
	link_document: str | int | None = None,
):
	from raven.api.raven_message import send_message_with_attachments

	if link_doctype or link_document:
		_require(link_doctype, link_document)
	# Raven returns an existing batch before insert permissions run.
	if client_id and not frappe.has_permission("Raven Channel", doc=channel_id, ptype="read"):
		frappe.throw(_("Message batch unavailable."), frappe.PermissionError)
	with notification_scope(link_doctype):
		rows = send_message_with_attachments(
			channel_id, content, files, client_id, is_reply, linked_message, send_silently,
			link_doctype, link_document,
		)
	# Raven deduplicates by client_id alone. Never return another user's
	# batch or a different link on a retry, including an unlinked retry.
	if client_id:
		for row in rows:
			if row.owner != frappe.session.user or row.channel_id != channel_id or row.message_batch_id != client_id:
				frappe.throw(_("Message batch unavailable."), frappe.PermissionError)
		expected = (link_doctype, str(link_document)) if link_doctype else (None, None)
		if (
			not rows or target_of(rows[-1]) != expected
			or any(target_of(row) != (None, None) for row in rows[:-1])
		):
			frappe.throw(_("Message batch unavailable."), frappe.PermissionError)
		# A retry can return an old reply without running before_validate.
		# Mask its snapshot on a response copy, never on the stored message.
		if " - " in str(getattr(rows[-1], "replied_message_details", None)):
			reply = copy(rows[-1])
			_protect_reply(reply)
			rows = [*rows[:-1], reply]
	return rows


@frappe.whitelist(methods=["GET"])
def preview(doctype: str, docname: str | int):
	from raven.api.document_link import get_preview_data

	_require(doctype, docname)
	return get_preview_data(doctype, docname)


def _data(doc):
	raw = doc.json if doc else None
	return json.loads(raw) if isinstance(raw, str) and raw else raw or {}


def _seal(doc, data):
	# Bind the authenticated ciphertext to the original message and room.
	if not isinstance(data, dict):
		frappe.throw(_("Cannot attach a document to this message."))
	target = [doc.name, doc.channel_id, doc.link_doctype, str(doc.link_document)]
	data[KEY] = encrypt(json.dumps(target))
	doc.json = json.dumps(data, ensure_ascii=False)
	if doc.content == f"{doc.link_doctype} - {doc.link_document}":
		doc.content = None
	doc.link_doctype = doc.link_document = None


def check_caption(name, html, content=None):
	"""Check the stored markup, links and rendered caption, including rich text."""
	identifier = str(name).casefold()
	for value in (html, strip_html(html or ""), content):
		if value and (identifier in value.casefold() or identifier in unquote(unescape(value)).casefold()):
			frappe.throw(_("Remove the document ID from the caption."), frappe.PermissionError)


def safe_quote(raw, target):
	"""A historical generated label is document metadata, even in a reply."""
	details = json.loads(raw) if isinstance(raw, str) else raw
	if not isinstance(details, dict) or " - " not in str(details.get("content") or ""):
		return raw
	# When a parent has been deleted we cannot authorize its old label.
	if target is not None and details["content"] != f"{target[0]} - {target[1]}":
		return raw
	clean = {**details, "content": _("Linked document")}
	return json.dumps(clean, ensure_ascii=False) if isinstance(raw, str) else clean


def _protect_reply(doc):
	# Native before_insert snapshots content before this hook. Normalize a
	# generated quote before Raven publishes it or returns the send receipt.
	raw = getattr(doc, "replied_message_details", None)
	if not raw or " - " not in str(raw):
		return
	parent = getattr(doc, "linked_message", None)
	target = None
	if parent:
		target = frappe.db.get_value(
			"Raven Message", {"name": parent, "channel_id": doc.channel_id}, ["link_doctype", "link_document"]
		)
	doc.replied_message_details = safe_quote(raw, target)


def protect(doc, method=None):
	"""Validate native links and bind each protected copy to its own message."""
	_protect_reply(doc)
	data = _data(doc)
	old = None if doc.is_new() else doc.get_doc_before_save()
	previous = _data(old)
	if isinstance(previous, dict) and KEY in previous:
		token = previous[KEY]
		if (
			not isinstance(token, str)
			or not token
			or not isinstance(data, dict)
			or data.get(KEY) != token
			or doc.name != old.name
			or doc.channel_id != old.channel_id
			or doc.link_doctype
			or doc.link_document
		):
			frappe.throw(_("Cannot change a protected reference."))
		if (doc.text, doc.content) != (old.text, old.content):
			# Decode the persisted reference only for a caption edit. Do not
			# re-encrypt or trust a document name from the editor.
			target = target_of(old)
			if not target:
				frappe.throw(_("Cannot verify this protected link."), frappe.PermissionError)
			_require(*target)
			check_caption(target[1], doc.text, doc.content)
		return

	if isinstance(data, dict) and KEY in data:
		from raven_chat.references import prepare_copy

		prepare_copy(doc, data)
	if doc.link_doctype or doc.link_document:
		_require(doc.link_doctype, doc.link_document)
		# Raven's before_validate builds this fallback for empty HTML. Its
		# summary is broadcast to the channel, without per-reader checks.
		if doc.content == f"{doc.link_doctype} - {doc.link_document}":
			doc.content = _("Linked document")
		from raven_chat.references import forwarding

		forwarded = forwarding() and doc.is_new() and getattr(doc, "is_forwarded", False)
		if protected_send.get() is not None:
			if not doc.is_new() or protected_send.get() != (
				doc.channel_id, doc.link_doctype, doc.link_document, doc.message_batch_id
			):
				frappe.throw(_("Invalid protected message."), frappe.PermissionError)
		if forwarded or protected_send.get() is not None:
			check_caption(doc.link_document, doc.text, doc.content)
			_seal(doc, data)
			doc.content = doc.content or _("Linked document")
		else:
			# Even a metadata-only update (e.g. creating a thread) can
			# broadcast both link fields to the entire channel again.
			from raven_chat.access import require_native_audience

			require_native_audience(doc.channel_id, doc.link_doctype, str(doc.link_document))


@frappe.whitelist(methods=["POST"])
def resolve(message_id: str):
	"""Never accept a target or encrypted payload from the requesting client."""
	if not _identifier(message_id) or not frappe.db.exists("Raven Message", message_id):
		return {"pending": True}
	message = frappe.get_doc("Raven Message", message_id)
	if not message.has_permission("read"):
		return {}
	target = target_of(message)
	if not target or not _readable(*target):
		return {}
	return {"doctype": target[0], "name": target[1]}


def target_of(message):
	"""Decode only stored targets. Callers must separately enforce read access."""
	try:
		data = _data(message)
		if isinstance(data, dict) and KEY in data:
			# A protected link must stay bound to its original message and channel.
			token = data[KEY]
			if not isinstance(token, str) or not token:
				return {}
			target = json.loads(decrypt(token))
			if not isinstance(target, list) or len(target) != 4:
				return {}
			name, channel, doctype, document = target
			if name != message.name or channel != message.channel_id:
				return {}
		else:
			doctype, document = message.link_doctype, message.link_document
	except (ValueError, frappe.ValidationError):
		return {}

	return doctype, document


def migrate_links():
	"""Move legacy structured references without replaying sends or changing timestamps."""
	for name in frappe.get_all("Raven Message", filters={"link_document": ["is", "set"]}, pluck="name"):
		doc = frappe.get_doc("Raven Message", name)
		_seal(doc, _data(doc))
		frappe.db.set_value(
			"Raven Message", name,
			{"json": doc.json, "content": doc.content, "link_doctype": None, "link_document": None},
			update_modified=False,
		)


def refresh_roles(doc, method=None):
	"""Recheck mounted cards after an existing account's roles or status change."""
	old = doc.get_doc_before_save()
	if not old:
		return
	if old.enabled != doc.enabled or {r.role for r in old.roles} != {r.role for r in doc.roles}:
		frappe.publish_realtime("raven_chat:access_changed", {}, user=doc.name, after_commit=True)


def refresh_access(doc, method=None):
	"""Send a content-free invalidation after the permission change commits."""
	if doc.everyone:
		# Everyone shares have no user. The site room is scoped to Desk
		# sessions on this site, including when a worker processes the change.
		frappe.publish_realtime("raven_chat:access_changed", {}, room=get_site_room(), after_commit=True)
	elif doc.user:
		frappe.publish_realtime("raven_chat:access_changed", {}, user=doc.user, after_commit=True)


def membership_removed(doc, method=None):
	"""Raven's generic channel list update also fires on adds and renames."""
	if doc.user_id and doc.channel_id:
		frappe.publish_realtime(
			"raven_chat:membership_removed", {"channel_id": doc.channel_id}, user=doc.user_id, after_commit=True
		)
