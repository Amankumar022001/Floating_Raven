"""Raven 3.2 history and forward adapters. Keep channel checks and delivery in Raven."""

from contextvars import ContextVar
from copy import copy

import frappe
from frappe import _, _dict

from raven_chat import document_links as links

# Only the native forward operation can reuse a verified source token.
_forward_tokens = ContextVar("raven_chat_forward_tokens", default=None)


def _deny():
	frappe.throw(_("Cannot forward this document."), frappe.PermissionError)


def system_message(channel_id, text, *, creation=None):
	"""Write a channel event through Raven without copying any message payload."""
	event = frappe.get_doc({
		"doctype": "Raven Message", "message_type": "System",
		"channel_id": channel_id, "text": text, "content": text,
	})
	if creation:
		# Keep the placeholder at the original position in the timeline.
		event.owner = frappe.session.user
		event.creation = creation
		event.flags.keep_user_and_timestamp = True
	return event.insert()


@frappe.whitelist(methods=["POST"])
def delete_message(message_id: str):
	if not links._identifier(message_id):
		frappe.throw(_("Invalid message."))
	doc = frappe.get_doc("Raven Message", message_id, for_update=True)
	if doc.owner != frappe.session.user or doc.message_type == "System" or doc.is_thread:
		frappe.throw(_("Cannot delete this message."), frappe.PermissionError)
	doc.check_permission("delete")
	# Same single-document lifecycle as Raven's delete_messages.
	doc.delete(delete_permanently=True)
	marker = system_message(doc.channel_id, "This message was deleted", creation=doc.creation)
	return {key: marker.get(key) for key in ("name", "channel_id", "creation", "owner", "message_type", "text")}


def _quoted_targets(rows):
	"""Find native auto-labels in legacy reply snapshots, including off-page parents."""
	# Pins omit linked_message. Resolve all potential labels in one same-channel
	# join using only the reply IDs from Raven's permission-checked response.
	ids = [row["name"] for row in rows if " - " in str(row.get("replied_message_details") or "")]
	if not ids:
		return {}
	reply = frappe.qb.DocType("Raven Message").as_("reply")
	parent = frappe.qb.DocType("Raven Message").as_("parent")
	quoted = (
		frappe.qb.from_(reply)
		.join(parent)
		.on((parent.name == reply.linked_message) & (parent.channel_id == reply.channel_id))
		.select(reply.name, parent.link_doctype, parent.link_document)
		.where(reply.name.isin(ids))
	).run()
	targets = dict.fromkeys(ids)
	for name, doctype, target in quoted:
		targets[name] = (doctype, target)
	return targets


def _for_reader(rows):
	"""Filter response copies only. Recheck each distinct target once per request."""
	access = {}

	def denied(target):
		if target not in access:
			access[target] = links._readable(*target)
		return not access[target]

	quotes = _quoted_targets(rows)
	result = []
	for row in rows:
		target = row.get("link_doctype"), row.get("link_document")
		if any(target) and denied(target):
			row = _dict(row)
			if row.get("content") == f"{target[0]} - {target[1]}":
				row.content = _("Linked document")
			row.link_doctype = row.link_document = None
			row.raven_chat_restricted = 1
		if row.get("name") in quotes:
			quote = quotes[row["name"]]
			raw = row["replied_message_details"]
			clean = links.safe_quote(raw, quote)
			if clean != raw and (not quote or denied(quote)):
				row = _dict(row)
				row.replied_message_details = clean
		result.append(row)
	return result


class MessageReadPermissions:
	"""Keep document references private in Frappe responses and native pushes."""

	def _linked_notification(self):
		if self.get("link_doctype") or self.get("link_document"):
			return True
		data = links._data(self)
		return isinstance(data, dict) and links.KEY in data

	def get_notification_message_content(self):
		# Raven also uses this method for reminder previews on old messages.
		if self._linked_notification() or getattr(self, "_private_notification", False):
			return _("Linked document")
		return super().get_notification_message_content()

	def send_push_notification(self):
		notice = self
		if links.linked_batch.get() or self._linked_notification():
			# Capture the mask while the linked batch context is still active.
			# Frappe's relay also reads content/file outside the visible body.
			notice = copy(self)
			notice._private_notification = True
			notice.text = notice.content = _("Linked document")
			notice.file = ""
			notice.link_doctype = notice.link_document = notice.json = None

		notify = super(MessageReadPermissions, notice).send_push_notification
		# Raven's after_response callbacks survive a rollback. An earlier file
		# in the batch must not notify if the final channel update deadlocks.
		if self.get("message_batch_id") and frappe.request and hasattr(frappe.request, "after_response"):
			frappe.db.after_commit.add(notify)
			return
		return notify()

	def copy_with_fieldlevel_read_permissions(self):
		result = super().copy_with_fieldlevel_read_permissions()
		# Frappe returns self without invoking apply_fieldlevel_read_permissions
		# when there are no masked fields or restricted permission levels.
		if result is self and self._has_reference():
			result = copy(self)
			result._filter_reference()
		return result

	def apply_fieldlevel_read_permissions(self):
		super().apply_fieldlevel_read_permissions()
		if self._has_reference():
			self._filter_reference()

	def _has_reference(self):
		return self.get("link_doctype") or self.get("link_document") or self.get("replied_message_details")

	def _filter_reference(self):
		# Only the response document is being masked. Do not save it, or change
		# how native Raven reads links internally for validation and delivery.
		fields = ("link_doctype", "link_document", "content", "replied_message_details")
		row = _dict({field: self.get(field) for field in fields}, name=self.name)
		visible = _for_reader([row])[0]
		for field in fields:
			if visible[field] != row[field]:
				self.set(field, visible[field])


def _page(page):
	return {**page, "messages": _for_reader(page["messages"])}


@frappe.whitelist()
def get_messages(
	channel_id: str,
	limit: int = 20,
	base_message: str | None = None,
	update_last_visit: bool = True,
	anchor_to_unread: bool = False,
):
	from raven.api.chat_stream import get_messages as native

	return _page(native(channel_id, limit, base_message, update_last_visit, anchor_to_unread))


@frappe.whitelist()
def get_older_messages(channel_id: str, from_message: str, limit: int = 20):
	from raven.api.chat_stream import get_older_messages as native

	return _page(native(channel_id, from_message, limit))


@frappe.whitelist()
def get_newer_messages(
	channel_id: str,
	from_message: str,
	limit: int = 20,
	update_last_visit: bool = True,
	include_from_message: bool = False,
):
	from raven.api.chat_stream import get_newer_messages as native

	return _page(native(channel_id, from_message, limit, update_last_visit, include_from_message))


@frappe.whitelist(methods=["GET"])
def get_message_batch(message_id: str):
	from raven.api.raven_message import get_message_batch as native

	return _for_reader(native(message_id))


@frappe.whitelist()
def get_pinned_messages(channel_id: str):
	from raven.api.raven_message import get_pinned_messages as native

	return _for_reader([row for row in native(channel_id) if row.get("channel_id") == channel_id])


def _threads_for_reader(rows):
	# A thread membership can outlive the user's private parent membership.
	# Raven's thread history checks the parent, but its thread list can still
	# include the original message. Filter before returning any part of it.
	channels = {}
	visible = []
	for row in rows:
		parent = row.get("channel_id")
		if not parent:
			continue
		if parent not in channels:
			try:
				channels[parent] = frappe.has_permission("Raven Channel", doc=parent, ptype="read")
			except frappe.DoesNotExistError:
				channels[parent] = False
		if channels[parent]:
			visible.append(row)
	return _for_reader(visible)


@frappe.whitelist(methods=["GET"])
def get_all_threads(
	workspace: str = None,
	content: str = None,
	channel_id: str = None,
	is_ai_thread: int = 0,
	start_after: int = 0,
	limit: int = 10,
	only_show_unread: bool = False,
	fetch_members: bool = True,
):
	from raven.api.threads import get_all_threads as native

	return _threads_for_reader(
		native(workspace, content, channel_id, is_ai_thread, start_after, limit, only_show_unread, fetch_members)
	)


@frappe.whitelist(methods=["GET"])
def get_other_threads(
	workspace: str = None,
	content: str = None,
	channel_id: str = None,
	is_ai_thread: int = 0,
	start_after: int = 0,
	limit: int = 10,
	fetch_members: bool = True,
):
	from raven.api.threads import get_other_threads as native

	return _threads_for_reader(native(workspace, content, channel_id, is_ai_thread, start_after, limit, fetch_members))


def _source_tokens(message_id, receivers):
	"""Authorize the entire source batch before Raven emits any copies."""
	if not links._identifier(message_id):
		_deny()
	message = frappe.get_doc("Raven Message", message_id)
	if not message.has_permission("read"):
		_deny()
	members = [message]
	if message.message_batch_id:
		members = frappe.get_all(
			"Raven Message",
			filters={"channel_id": message.channel_id, "message_batch_id": message.message_batch_id},
			fields=[
				"name", "channel_id", "json", "link_doctype", "link_document",
				"is_reply", "linked_message", "file",
			],
		)
	tokens = {}
	targets = set()
	for member in members:
		data = links._data(member)
		if isinstance(data, dict) and links.KEY in data:
			target = links.target_of(member)
			# Native reply forwarding discards JSON when building the quote.
			if not target or member.is_reply or member.link_doctype or member.link_document:
				_deny()
			links._require(*target)
			targets.add(target)
			tokens[data[links.KEY]] = target
		elif member.link_doctype or member.link_document:
			links._require(member.link_doctype, member.link_document)
			targets.add((member.link_doctype, member.link_document))
		if member.is_reply and member.linked_message:
			# Raven inlines the quoted content. Fail closed for a historical
			# generated label that would otherwise become ordinary chat text.
			quote = frappe.db.get_value(
				"Raven Message", member.linked_message,
				["channel_id", "link_doctype", "link_document", "content"], as_dict=True,
			)
			if not quote or quote.channel_id != member.channel_id:
				_deny()
			if quote.link_document and quote.content == f"{quote.link_doctype} - {quote.link_document}":
				_deny()
	# A protected card cannot restrict a separate file in the same album.
	# Check every destination before Raven creates even the first copy.
	if targets and any(member.file for member in members):
		from raven_chat.access import require_native_audience

		for doctype, name in targets:
			for receiver in receivers:
				dest = receiver.get("name")
				if not links._identifier(dest):
					_deny()
				if receiver.get("type") == "User":
					if not frappe.get_doc(doctype, name).has_permission("read", user=dest):
						_deny()
				else:
					require_native_audience(dest, doctype, name)
	return tokens, bool(targets)


def forwarding():
	return _forward_tokens.get() is not None


@frappe.whitelist(methods=["POST"])
def forward_message(
	message_receivers: list[dict],
	forwarded_message: dict | None = None,
	message_id: str | None = None,
):
	from raven.api.raven_message import forward_message as native_forward

	source = message_id or (forwarded_message or {}).get("name")
	tokens, has_link = _source_tokens(source, message_receivers)
	context = _forward_tokens.set(tokens)
	try:
		with links.notification_scope(has_link):
			return native_forward(message_receivers, message_id=source)
	finally:
		_forward_tokens.reset(context)


def prepare_copy(doc, data):
	"""Rebind only a token from the authorized server-side forward batch."""
	token = data[links.KEY]
	tokens = _forward_tokens.get()
	if (
		not doc.is_new()
		or not getattr(doc, "is_forwarded", False)
		or not isinstance(token, str)
		or not tokens
		or token not in tokens
		or doc.link_doctype
		or doc.link_document
	):
		_deny()
	doc.link_doctype, doc.link_document = tokens[token]
