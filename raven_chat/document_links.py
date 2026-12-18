"""Validate native Raven links and resolve historical encrypted references."""

import json

import frappe
from frappe import _
from frappe.utils.password import decrypt, encrypt

KEY = "raven_chat_document"


def _identifier(value):
	return isinstance(value, str) and 0 < len(value) <= 140 and value.strip() == value and "\0" not in value


def _readable(doctype, name):
	if not _identifier(doctype) or not _identifier(name):
		return False
	if not frappe.db.exists("DocType", doctype):
		return False
	meta = frappe.get_meta(doctype)
	if meta.istable or meta.is_virtual or meta.issingle or meta.name != doctype:
		return False
	if not frappe.db.exists(doctype, name):
		return False
	doc = frappe.get_doc(doctype, name)
	return str(doc.name) == name and doc.has_permission("read")


def _require(doctype, name):
	if not _readable(doctype, str(name) if type(name) is int else name):
		frappe.throw(_("Cannot share or open this document."), frappe.PermissionError)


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
	return send_message_with_attachments(
		channel_id, content, files, client_id, is_reply, linked_message, send_silently,
		link_doctype, link_document,
	)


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


def protect(doc, method=None):
	"""Keep native links intact and allow only the original message to retain a legacy token."""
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
		return

	if isinstance(data, dict) and KEY in data:
		frappe.throw(_("Cannot copy a protected reference."))
	if doc.link_doctype or doc.link_document:
		_require(doc.link_doctype, doc.link_document)


@frappe.whitelist(methods=["POST"])
def resolve(message_id: str):
	"""Never accept a target or encrypted payload from the requesting client."""
	if not _identifier(message_id) or not frappe.db.exists("Raven Message", message_id):
		return {"pending": True}
	message = frappe.get_doc("Raven Message", message_id)
	if not message.has_permission("read"):
		return {}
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

	if not _readable(doctype, document):
		return {}
	return {"doctype": doctype, "name": document}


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


def refresh_access(doc, method=None):
	"""Invalidate visible cards without naming the share or adding a room."""
	if doc.user and not doc.everyone:
		frappe.publish_realtime("raven_chat:access_changed", {}, user=doc.user, after_commit=True)
