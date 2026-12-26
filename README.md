# Floating Raven

Read and reply to Raven messages without leaving the form you?re working on in Frappe Desk. Floating Raven uses your existing Raven account, conversations and permissions. ERPNext and HRMS are optional.

<img src="docs/media/floating-raven-demo.gif" alt="An incoming Raven notification opens a conversation in Frappe Desk, where the user sends a reply." width="540">

The demo uses sample data.

<details>
<summary>Drawer, notifications and composer</summary>

<p>
  <img src="docs/media/01-floating-raven.png" alt="The Raven conversation drawer next to an ERPNext requisition form." width="240">
  <img src="docs/media/02-instant-notifications.png" alt="A clickable message alert and unread badge while the drawer is closed." width="240">
  <img src="docs/media/03-composer-tools.png" alt="The composer toolbar inside a Raven direct message." width="240">
</p>

</details>

## Install

### Prerequisites

Use a working Frappe Bench with MariaDB, Redis and the standard Frappe build tools.

| Component | Requirement | Tested version |
| --- | --- | --- |
| Frappe | v16 with Desk Island support | 16.65.0 |
| Raven | 3.2 or later in the 3.x series | 3.2.0 |
| Python | 3.14.x for Frappe 16.65.0 | 3.14.7 |
| Node.js | 24 or later for this Frappe version | 24.19.0 |
| Yarn | Classic | 1.22.22 |

See [pyproject.toml](pyproject.toml) for the declared ranges. Only the combination above has been tested.

### Fresh installation

Replace `chat.localhost` with your site name. If you already have a site, go to its bench directory and skip this first block.

```bash
bench init --frappe-branch version-16 --python python3.14 chat-bench
cd chat-bench
bench new-site chat.localhost
```

Download each app once per bench. Skip any compatible app already present. Keep `frappe`, `raven` and `raven_chat` side by side in `apps/` so the Island builder can find Frappe?s UI package.

```bash
bench get-app raven https://github.com/frappe/raven
bench get-app --branch version-16 raven_chat https://github.com/Amankumar022001/Floating_Raven.git
bench version
```

Install Raven first if the site doesn?t already have it. The build updates shared assets for the bench.

```bash
bench --site chat.localhost install-app raven
bench --site chat.localhost install-app raven_chat
bench build --app raven_chat
bench --site chat.localhost list-apps
```

Run `bench start` on a new development bench. On a managed bench, use its normal restart procedure. Complete Raven setup and sign in to Desk as a System User with an enabled Raven profile.

## Using the drawer

Press **Alt+R** or click the Raven tab. Below 768px, tap the floating chat bubble above the bottom navigation. Drag it to either edge. The browser remembers the bubble and desktop tab positions separately.

- Switch between **Messages** and **Channels**, filter unread conversations or search message text. Select a result to open it in context.
- A text message appears with **Sending...** while you wait for Raven. Messages with files or documents wait for server confirmation. If delivery is uncertain, check the conversation before retrying. An unchanged draft keeps the same batch ID for retries.
- Attach files, link documents, mention people, format text or create a poll.
- Edit your own messages with the pencil icon. Use native Raven for rich text the drawer can?t preserve, including mentions. Edited messages show an Edited label. Deleting a message from the drawer requires confirmation and leaves a Raven System entry at the original time without copying the deleted content. You can?t delete a thread starter from the drawer.
- Reply to a message and click the quote to jump back to the original. A reply shows a generic label for documents and messages outside the loaded history.
- Pin a chat or channel from the conversation list to keep it at the top of its tab. Pins use your personal Raven Favorites. The Unread filter still applies.
- Pin or unpin messages from the conversation. Open the pin icon in the header to see the list and jump to a message.
- Forward a message to another joined conversation. Raven includes the whole attachment batch. Polls and restricted cards have no forward action.
- Choose a reaction with the smile icon. Click an existing reaction to add or remove yours. Hover over the count to see who reacted.

The unread badge updates while the drawer is closed. Only messages visible in a focused drawer advance your read position. The drawer normally waits 1.5 seconds after scrolling. During continuous traffic it schedules an update within five seconds of the first new visible message, unless a request is already in progress.

## Document access in the drawer

**Sending a link does not grant access.** The drawer checks who can read the document, including workspace members for public and open channels and readers of a thread’s parent channel.

If anyone lacks access or the audience exceeds 100 other readers, the drawer stops the send. Select **Cancel** to return to your draft. You can remove the document or try again once everyone has access.

- Existing protected links show a restricted card to readers without permission. They do not appear in the native Raven document timeline. Everyone in the conversation can read the caption.
- **Request Access** asks the sender for read access. The sender can decline or grant read access only. Approval rechecks both accounts, Raven profiles, conversation access and the sender?s sharing rights. Requests expire after 24 hours and can disappear if the site cache is cleared.

Sending requires channel membership. Readers with inherited access can request access without joining. Losing membership clears the drawer?s local conversation and draft. Existing Frappe shares remain until revoked separately.

<details>
<summary>Native links, forwarding and notifications</summary>

Ordinary links keep their native reference fields. The app checks current access for sends, retries, previews, individual message reads, history, pins, batches and threads. A thread update can also be refused if it would expose a document reference.

Forwarding requires read access and creates a fresh encrypted reference. Recipients still need permission. The app blocks linked file batches when a destination includes a reader without access. Replies hide generated document labels. Some older quotes can be hidden or blocked from forwarding when the original is unavailable.

Linked messages, files in the same linked batch and linked reminder previews use **Linked document** in push notifications. Providers can still receive sender, channel and message metadata. Desk alerts, ordinary chat and manually entered reminder notes can show text. The app doesn?t rewrite historical messages, summaries, captions, pasted URLs or attachments.

</details>

### Known preview limitation

The drawer checks access on reopen and reconnect. Individual share changes refresh the affected user?s cards. Changes to a share with **Everyone** refresh cards across the site without sending document details.

After access is revoked, a preview already open in native Raven can remain visible until reload or reconnect. New requests were denied in the tested scenario. Reload native Raven to clear a stale preview.

## Desktop notifications

Select the bell in the drawer header and allow browser notifications. This setting applies to your account in that browser. Keep Desk open in a tab over HTTPS or localhost. When the tab is in the background, direct messages and incoming calls can trigger desktop notifications.

## Voice calls

Calling changes to Ringing when the recipient's browser acknowledges the incoming call. Audio may still be muted. The DM records missed, declined, failed and completed calls as Raven System messages. Duration starts at the first WebRTC connection report. Calls that expire without a final request from either browser may leave no entry.

Open a direct message and click the phone icon. The other person can accept or decline in Desk. Both users need active Frappe and Raven accounts, HTTPS or localhost, and microphone access. Click or press a key in Desk to enable incoming call audio. **Silence ringtone** mutes the current ring. Call controls stay available when the drawer closes.

### Optional calling configuration

Messaging needs no call settings. To use your own STUN or TURN server, configure these keys in the site?s private `site_config.json`.

| Setting | Purpose |
| --- | --- |
| `raven_call_stun_url` | A STUN URI for discovering network addresses. |
| `raven_call_turn_url` | A TURN or TURNS URI for relaying audio when a direct connection fails. |
| `raven_call_turn_secret` | The shared secret configured on a TURN server that supports time-limited HMAC credentials. |

Set both TURN keys together. Temporary credentials expire after one hour. Keep the shared secret out of browser code, logs and source control. Protect configuration backups and rotate exposed secrets on both servers. Local tests used simulated audio. Physical devices and separate networks remain unverified.

## Upgrade and migrate

Plan the asset build and restart for the whole bench. Back up each affected site, its files and private configuration. Verify that you can restore the backup, including the original encryption key needed for protected and historical links.

```bash
bench --site chat.localhost backup --with-files
bench version
git -C apps/raven_chat status --short --branch
```

Preserve local edits before updating. On a clean checkout, confirm the branch and review its upstream changes. Run the migration for each site using Floating Raven, then build once from the bench directory.

```bash
git -C apps/raven_chat pull --ff-only
bench pip install -e ./apps/raven_chat
(cd apps/raven_chat && yarn install --frozen-lockfile --production=false)
bench --site chat.localhost migrate
bench build --app raven_chat
```

Keep `.yarnrc` and `yarn.lock`. If installation fails, check the checkout and tool versions. Don?t regenerate the lockfile on the server. Migration leaves historical links unchanged.

Restart the bench through its process manager. Refresh Desk and check messaging, realtime delivery and document permissions. When upgrading Raven, verify the method contracts in [the integration tests](raven_chat/tests/test_references.py). Check override precedence if another app handles the same endpoints.

## Uninstall and reinstall

Confirm the site name and review the uninstall prompt.

```bash
bench --site chat.localhost backup --with-files
bench --site chat.localhost uninstall-app raven_chat
bench --site chat.localhost list-apps
```

Refresh Desk. The launcher and overrides should be inactive on that site. Native Raven retains its conversations, messages and memberships. Encrypted references require Floating Raven and the original site key. Keep the shared checkout, dependencies and built assets if other sites use them.

To reinstall from the same checkout, run the following from the bench directory.

```bash
bench --site chat.localhost install-app raven_chat
bench build --app raven_chat
```

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Missing tab | Run `bench --site chat.localhost list-apps`. Confirm both apps and an enabled Raven profile. |
| Drawer won?t open | Check the launcher, Island JavaScript and CSS requests. Confirm the build succeeded and reload Desk. |
| Request timed out | The drawer waits up to 15 seconds for a GET request, 30 seconds for a POST and two minutes per file upload. A timeout stops the browser from waiting. The server may still finish the request. |
| Send failed | The drawer retries confirmed database deadlocks up to five times with the same batch ID. It never resends a timed-out message automatically. Editing a draft starts a new send. |
| Messages appear only after refresh | Check channel membership, the authenticated Socket.IO connection and WebSocket forwarding. |
| Preview denied | Check permissions for both the message and document. For encrypted links, verify the original site key. |
| Call won?t connect | Check the two-person direct message, microphone permissions, HTTPS, realtime connection and TURN service. |

## Development

The [Desk launcher](raven_chat/public/js/desk_chat.bundle.js) mounts the [Vue drawer](frontend/components/Drawer.vue) as a Frappe Island. Browser and Raven integrations live in `frontend/services/`. See [Contributing](CONTRIBUTING.md) for tests and the [code of conduct](CODE_OF_CONDUCT.md) for project guidelines.

## Support

Use [GitHub Issues](https://github.com/Amankumar022001/Floating_Raven/issues) for bugs and feature requests. [Report vulnerabilities privately](SECURITY.md). Keep credentials, conversations and customer data out of public reports.

## License

[MIT](license.txt)
