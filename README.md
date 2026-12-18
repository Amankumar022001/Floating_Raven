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
- Edit your own messages with the pencil. Editing is available when the drawer can preserve the existing formatting. Use native Raven for richer content such as mentions.
- Delete your own messages with the trash icon and confirm permanent deletion. The drawer hides this action for thread starters.
- Choose the smile icon under a message to react. Select an existing reaction to add or remove your own reaction. Hover over the count to see who reacted.

## Support

Report bugs and request features through [GitHub Issues](https://github.com/Amankumar022001/Floating_Raven/issues). For security concerns, follow the [private reporting instructions](SECURITY.md). Keep private conversations, credentials and customer data out of public reports.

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

## Install

Floating Raven adds a drawer to Desk. It uses native Raven for accounts, conversations and permissions. You can install it without ERPNext or HRMS.

### Prerequisites

Use a working Bench installation with MariaDB, Redis and the build tools required by Frappe. The table distinguishes the versions declared in [pyproject.toml](pyproject.toml) from the combination verified together.

| Component | Requirement | Tested locally |
| --- | --- | --- |
| Frappe | >=16.0.0, <17.0.0 with Desk Island support | 16.65.0 |
| Native Raven | >=3.2.0, <4.0.0 | 3.2.0 |
| Python | Floating Raven declares >=3.14. Frappe 16.65.0 requires 3.14.x. | 3.14.7 |
| Node.js | >=24 for the tested Frappe version | 24.19.0 |
| Yarn | Use Yarn Classic with the repository lockfile | 1.22.22 |

Other combinations within the declared ranges have not been verified. Branch tips can change. Check the versions you obtain with `bench version` before installing on a live site.

### Fresh installation

For a new development bench, run these commands from its parent directory. If you already have a compatible bench and site, change to the bench directory and skip these three commands. Replace `chat.localhost` throughout with your site name.

```bash
bench init --frappe-branch version-16 --python python3.14 chat-bench
cd chat-bench
bench new-site chat.localhost
```

Download each app once per bench. Skip a download if that app is already present at a compatible revision. Keep the standard sibling directories `apps/frappe`, `apps/raven` and `apps/raven_chat`. The Island builder uses Frappe's local UI package.

```bash
bench get-app raven https://github.com/frappe/raven
bench get-app --branch version-16 raven_chat https://github.com/Amankumar022001/Floating_Raven.git
bench version
```

Install the apps on the intended site. Skip the Raven installation line if Raven is already installed there. Run the build from the bench directory. Assets are shared across sites on that bench.

```bash
bench --site chat.localhost install-app raven
bench --site chat.localhost install-app raven_chat
bench build --app raven_chat
bench --site chat.localhost list-apps
```

On a new local development bench, run `bench start`. On an existing managed bench, follow its normal service activation procedure. Complete site and Raven setup, then sign in to Desk as a System User with an enabled Raven account. Open the Raven tab or press **Alt+R**. Check that the drawer opens, select a joined conversation and exchange a message with a second account.

## Optional calling configuration

Messaging works without any call settings. For voice calls, use HTTPS or localhost and allow microphone access in both browsers. To use your own connectivity services, set these optional keys in the target site's private `site_config.json` through your normal configuration management process.

| Setting | Purpose |
| --- | --- |
| `raven_call_stun_url` | A STUN URI for discovering network addresses. |
| `raven_call_turn_url` | A TURN or TURNS URI for relaying audio when a direct connection fails. |
| `raven_call_turn_secret` | The shared secret configured on a TURN server that supports time-limited HMAC credentials. |

Set the two TURN keys together. The server issues temporary credentials valid for one hour. Keep the shared secret out of browser code, source control, screenshots and logs. Protect site configuration backups and rotate the secret on both sides if exposed. Local browser calls were tested with simulated media. Physical devices and calls across separate networks remain unverified.

## Upgrade and migrate

Review the target revision and its Frappe and Raven requirements. Plan for a shared asset build and any process restart across the bench. Back up every affected site, its files and private configuration, including its encryption key. Verify the backups can be restored.
Record the current app revisions and check for local edits. Stop if there is uncommitted work. On a clean checkout tracking the intended release branch, update only Floating Raven. Review the incoming revision before applying it.
From the bench directory, refresh dependencies, migrate each site using Floating Raven and rebuild the assets. The example covers one site.

```bash
bench --site chat.localhost backup --with-files
bench version
git -C apps/raven_chat status --short --branch
```

After confirming the backup, branch and clean working tree, run the following commands. The source update assumes the configured upstream is the reviewed release.

```bash
git -C apps/raven_chat pull --ff-only
bench pip install -e ./apps/raven_chat
(cd apps/raven_chat && yarn install --frozen-lockfile --production=false)
bench --site chat.localhost migrate
bench build --app raven_chat
```

Keep `.yarnrc` and `yarn.lock` with the app. If the frozen install fails, check the tool versions and checkout before proceeding. Do not regenerate the lockfile on the server. Follow the bench's normal process restart procedure to load Python changes. Refresh Desk and verify messaging, realtime delivery and a document preview with an authorized account.

New linked messages use native Raven references. Migration does not automatically convert historical encrypted links. Keep the original site encryption key available for those links.

## Uninstall and reinstall

Back up the site first. Review the uninstall prompt and confirm the target site before continuing.

```bash
bench --site chat.localhost backup --with-files
bench --site chat.localhost uninstall-app raven_chat
bench --site chat.localhost list-apps
```

After refreshing Desk, the launcher, Island registration and Floating Raven overrides should be inactive on that site. Native Raven stays installed and retains its conversations, messages and memberships. Older encrypted references need Floating Raven and the site's original encryption key to resolve. Site uninstall can leave the app checkout, dependencies and built files on the shared bench. Keep them for other sites using the app.

To reinstall from the existing checkout, run the following commands and repeat the Desk check.

```bash
bench --site chat.localhost install-app raven_chat
bench build --app raven_chat
```

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No Raven tab | Run `bench --site chat.localhost list-apps`. Confirm both apps are installed. Sign in to Desk and check that the current user's Raven profile exists and is enabled. |
| Drawer fails to open | Check browser network requests for the Desk launcher and Island JS and CSS. Verify the build completed, run `bench build --app raven_chat` from the bench directory and reload Desk. |
| Messages arrive only after refreshing | Check the authenticated Socket.IO connection, the bench realtime service and WebSocket forwarding. Confirm both users belong to the conversation. |
| Document preview denied | Verify access to the message and read permission on the linked document. A conversation membership alone does not grant document access. For historical links, check that the site retained its encryption key. |
| Voice call cannot connect | Use an active two-person direct message with both accounts enabled. Check microphone permissions, HTTPS, realtime connectivity and the TURN server if direct connections fail. |

### Known preview limitation

After permission revocation, a preview already open in native Raven may continue to show previously fetched content until reconnect or reload. New requests for the protected document and preview were denied in the tested scenario. Reload native Raven to clear a stale preview.

## Development

The [Desk launcher](raven_chat/public/js/desk_chat.bundle.js) mounts the [Vue drawer](frontend/components/Drawer.vue) as a Frappe island. The drawer uses Frappe UI for its controls and Raven for conversations, permissions, and message delivery. Components live in `frontend/components`, and browser and Raven integrations live in `frontend/services`. The Frappe endpoints in `raven_chat/search.py` and `raven_chat/calls.py` handle permission-checked history search and call signaling. Run `bench build --app raven_chat` after editing the frontend.

To smoke-test a change, sign in with two enabled Raven accounts in separate browser profiles. Open an ERP form in the second profile, leave the drawer closed, then send it a message from the first profile. Open the notification and reply. Check that any edits on the ERP form are still there.

```bash
cd apps/raven_chat
npm test
../../env/bin/python -m unittest discover -s raven_chat/tests
pre-commit install
pre-commit run --all-files
```

## Contributing

See the [contribution guide](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), and [security policy](SECURITY.md).

## License

[MIT](license.txt)
