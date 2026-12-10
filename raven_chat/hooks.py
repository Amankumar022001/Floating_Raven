app_name = "raven_chat"
app_title = "Raven_Chat"
app_publisher = "SBMPL"
app_description = "Custom chat app for SBMPL"
app_email = "raven-chat@example.com"
app_license = "mit"

required_apps = ["raven"]

app_include_js = "/assets/raven_chat/js/desk_chat.js?v=15"
after_build = "raven_chat.assets.invalidate_assets_cache"
