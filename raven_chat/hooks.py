app_name = "raven_chat"
app_title = "Floating Raven"
app_publisher = "SBMPL"
app_description = "Raven conversations and voice calls in Frappe Desk"
app_email = "raven-chat@example.com"
app_license = "mit"

required_apps = ["raven"]

app_include_js = "desk_chat.bundle.js"
after_build = "raven_chat.assets.invalidate_assets_cache"
