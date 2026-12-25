app_name = "raven_chat"
app_title = "Floating Raven"
app_publisher = "Amankumar022001"
app_description = "Raven conversations and voice calls in Frappe Desk"
app_license = "mit"

required_apps = ["raven"]

app_include_js = "desk_chat.bundle.js"

extend_doctype_class = {"Raven Message": ["raven_chat.references.MessageReadPermissions"]}

doc_events = {
	"Raven Channel Member": {"after_delete": "raven_chat.document_links.membership_removed"},
	"Raven Message": {"before_validate": "raven_chat.document_links.protect"},
	"User": {"on_update": "raven_chat.document_links.refresh_roles"},
	"DocShare": {
		"on_update": "raven_chat.document_links.refresh_access",
		"after_delete": "raven_chat.document_links.refresh_access",
	},
}
override_whitelisted_methods = {
	"raven.api.chat_stream.get_messages": "raven_chat.references.get_messages",
	"raven.api.chat_stream.get_older_messages": "raven_chat.references.get_older_messages",
	"raven.api.chat_stream.get_newer_messages": "raven_chat.references.get_newer_messages",
	"raven.api.raven_message.get_message_batch": "raven_chat.references.get_message_batch",
	"raven.api.threads.get_all_threads": "raven_chat.references.get_all_threads",
	"raven.api.threads.get_other_threads": "raven_chat.references.get_other_threads",
	"raven.api.raven_message.get_pinned_messages": "raven_chat.references.get_pinned_messages",
	"raven.api.raven_message.forward_message": "raven_chat.references.forward_message",
	"raven.api.raven_message.send_message_with_attachments": "raven_chat.document_links.send",
	"raven.api.document_link.get_preview_data": "raven_chat.document_links.preview",
}
