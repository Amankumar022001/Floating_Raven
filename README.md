# Floating Raven

I missed the old Frappe Chat launcher. If I'm halfway through an ERP form, I want to answer a coworker and get back to the form without losing my place.

Floating Raven adds that workflow to Frappe Desk. It's a small drawer for the Raven account you already use.

## See it in action

<img src="docs/media/floating-raven-demo.gif" alt="An incoming Raven notification opens a conversation in Frappe Desk, where the user sends a reply." width="540">

The demo uses fictional chat and ERP records.

<details>
<summary>See screenshots of the drawer, notifications, and composer</summary>

<p>
  <img src="docs/media/01-floating-raven.png" alt="The Raven conversation drawer next to an ERPNext requisition form." width="240">
  <img src="docs/media/02-instant-notifications.png" alt="A clickable message alert and unread badge while the drawer is closed." width="240">
  <img src="docs/media/03-composer-tools.png" alt="The composer toolbar inside a Raven direct message." width="240">
</p>

</details>

## What you can do

- Open a direct message from any Desk page. Drag the Raven tab to either edge of the screen and it remembers where you left it in that browser. Press **Alt+R** to open or close the drawer.
- See new direct messages in Desk. The unread badge updates while the drawer is closed, and clicking a notification opens the conversation.
- Send files, format text, mention people, add emoji, create polls, and link ERP records from the composer.

## Install

Use a Frappe v16 bench with Desk island support and Python 3.14 or later. If Raven is already on your bench, skip the first download command. Replace `your-site` with the name of your site.

```bash
cd /path/to/frappe-bench
bench get-app raven https://github.com/frappe/raven
bench get-app --branch version-16 raven_chat https://github.com/Amankumar022001/Floating_Raven.git
bench --site your-site install-app raven_chat
bench build --app raven_chat
```

Raven must be available on the bench. Frappe installs it first on the target site if needed. Users with an enabled Raven account will see the tab after refreshing Desk.

## Development

The [Desk launcher](raven_chat/public/js/desk_chat.js) mounts the [Vue drawer](frontend/Drawer.vue) as a Frappe island. The drawer uses Frappe UI for its controls and Raven for conversations, permissions, and message delivery. Run `bench build --app raven_chat` after editing the frontend.

To smoke-test a change, sign in with two enabled Raven accounts in separate browser profiles. Open an ERP form in the second profile, leave the drawer closed, then send it a message from the first profile. Open the notification and reply. Check that any edits on the ERP form are still there.

```bash
cd apps/raven_chat
pre-commit install
pre-commit run --all-files
```

## License

[MIT](license.txt)
