app_name = "raven_chat"
app_title = "Floating Raven"
app_publisher = "Amankumar022001"
app_description = "Raven conversations and voice calls in Frappe Desk"
app_license = "mit"

required_apps = ["raven"]

app_include_js = "desk_chat.bundle.js"

doc_events = {
	"Raven Message": {"before_validate": "raven_chat.document_links.protect"},
	"DocShare": {
		"on_update": "raven_chat.document_links.refresh_access",
		"after_delete": "raven_chat.document_links.refresh_access",
	},
}
override_whitelisted_methods = {
	"raven.api.raven_message.send_message_with_attachments": "raven_chat.document_links.send",
	"raven.api.document_link.get_preview_data": "raven_chat.document_links.preview",
}
