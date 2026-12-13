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
- Switch between **Messages** and **Channels** to read and reply in Raven channels you have joined. Channel unread counts appear in the drawer.
- Search message text across joined conversations and open a matching result in context.
- See new direct messages in Desk. The unread badge updates while the drawer is closed, and clicking a notification opens the conversation.
- Send files, format text, mention people, add emoji, create polls, and link ERP records from the composer.

## Desktop notifications

Use the bell in the drawer header to enable notifications for the current browser and
Raven account. Desk must stay open in a tab. While that tab is in the background, new
direct messages and incoming voice calls can appear as desktop notifications. Open
Desk over HTTPS or localhost and allow notifications when the browser asks.

## Voice calls

Open a Raven direct message and select the phone button. The other user sees Accept
and Decline in Desk. Incoming calls ring after the browser has allowed page audio.
Click or press a key in Desk once after opening it to enable sound. The **Silence
ringtone** button quiets the current call. Call controls stay available when the drawer is closed.

Microphone access requires HTTPS or localhost. For users on different networks,
configure a TURN server. Set `raven_call_turn_url` and `raven_call_turn_secret` in the
site configuration to use a TURN server that supports time-limited HMAC credentials.
Set `raven_call_stun_url` if you also provide a STUN server.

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

The [Desk launcher](raven_chat/public/js/desk_chat.bundle.js) mounts the [Vue drawer](frontend/components/Drawer.vue) as a Frappe island. The drawer uses Frappe UI for its controls and Raven for conversations, permissions, and message delivery. Components live in `frontend/components`, and browser and Raven integrations live in `frontend/services`. The Frappe endpoints in `raven_chat/search.py` and `raven_chat/calls.py` handle permission-checked history search and call signaling. Run `bench build --app raven_chat` after editing the frontend.

To smoke-test a change, sign in with two enabled Raven accounts in separate browser profiles. Open an ERP form in the second profile, leave the drawer closed, then send it a message from the first profile. Open the notification and reply. Check that any edits on the ERP form are still there.

```bash
cd apps/raven_chat
npm test
python -m unittest discover -s raven_chat/tests
pre-commit install
pre-commit run --all-files
```

## Contributing

See the [contribution guide](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), and [security policy](SECURITY.md).

## License

[MIT](license.txt)
