# Floating Raven

I missed the old Frappe Chat launcher. If I'm halfway through an ERP form, I want to answer a coworker and get back to the form without losing my place.

Floating Raven adds that workflow to Frappe Desk. It's a small drawer for the Raven account you already use.

## What you can do

- Open a direct message from any Desk page. Drag the Raven tab to either edge of the screen and it remembers where you left it in that browser.
- See new direct messages in Desk. The unread badge updates while the drawer is closed, and clicking a notification opens the conversation.
- Send files, format text, mention people, add emoji, create polls, and link ERP records from the composer.

## Install

Use a Frappe v16 bench running Python 3.14 or later. If Raven is already on your bench, skip the first download command. Replace `your-site` with the name of your site.

```bash
cd /path/to/frappe-bench
bench get-app raven https://github.com/frappe/raven
bench get-app --branch version-16 raven_chat https://github.com/Amankumar022001/Floating_Raven.git
bench --site your-site install-app raven_chat
bench build --app raven_chat
```

Raven must be available on the bench. Frappe installs it first on the target site if needed. Users with an enabled Raven account will see the tab after refreshing Desk.

## Development

The [Desk hooks](raven_chat/hooks.py) load the [widget JavaScript](raven_chat/public/js/desk_chat.js) and [stylesheet](raven_chat/public/css/desk_chat.css). The widget uses Raven for conversations, permissions, and message delivery.

To smoke-test a change, sign in with two enabled Raven accounts in separate browser profiles. Open an ERP form in the second profile, leave the drawer closed, then send it a message from the first profile. Open the notification and reply. Check that any edits on the ERP form are still there.

```bash
cd apps/raven_chat
pre-commit install
pre-commit run --all-files
```

## License

[MIT](license.txt)
