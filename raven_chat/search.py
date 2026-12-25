"""Search the message history of conversations shown in Floating Raven."""

import frappe
from frappe.utils import cint
from pypika import CustomFunction, Order
from raven.api.raven_channel import get_channel_list
from raven.api.raven_message import get_unread_count_for_channels

from raven_chat.document_links import _readable

PAGE_SIZE = 20
LOCATE = CustomFunction("LOCATE", ["needle", "text"])
LOWER = CustomFunction("LOWER", ["text"])


@frappe.whitelist(methods=["GET"])
def messages(
	query: str, unread_only: bool = False, before_creation: str | None = None, before_name: str | None = None
):
	term = (query or "").strip()[:120]
	if len(term) < 2:
		return {"messages": [], "next": None}

	channels = {row.name for row in get_channel_list(hide_archived=True) if row.member_id}
	if cint(unread_only):
		channels.intersection_update(row.name for row in get_unread_count_for_channels())
	if not channels:
		return {"messages": [], "next": None}

	message = frappe.qb.DocType("Raven Message")
	search = (
		frappe.qb.from_(message)
		.select(message.name, message.channel_id, message.owner, message.creation, message.content,
			message.link_doctype, message.link_document)
		.where(message.channel_id.isin(sorted(channels)))
		.where(message.message_type == "Text")
		.where(LOCATE(LOWER(term), LOWER(message.content)) > 0)
		.orderby(message.creation, message.name, order=Order.desc)
		.limit(PAGE_SIZE + 1)
	)
	if before_creation and before_name:
		search = search.where(
			(message.creation < before_creation)
			| ((message.creation == before_creation) & (message.name < before_name))
		)

	matches = search.run(as_dict=True)
	page = matches[:PAGE_SIZE]
	cursor = (
		{"before_creation": page[-1].creation, "before_name": page[-1].name}
		if len(matches) > PAGE_SIZE
		else None
	)
	# Page on scanned rows so a page of restricted hits cannot stall pagination.
	# Never serialize link metadata. Reuse decisions only within this request.
	access = {}
	visible = []
	for hit in page:
		target = hit.link_doctype, hit.link_document
		del hit.link_doctype, hit.link_document
		if any(target):
			if target not in access:
				access[target] = _readable(*target)
			if not access[target]:
				continue
		visible.append(hit)
	return {"messages": visible, "next": cursor}
