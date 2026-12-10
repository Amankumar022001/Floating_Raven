# Floating Raven

Floating Raven brings the familiar floating chat experience from Frappe Chat back to ERPNext Desk, powered by Raven. Open the draggable Raven tab from any Desk page to find a coworker, start a conversation, or reply without leaving the screen you ’re working on.

When someone sends you a direct message, you get an instant in-Desk notification and an updated unread badge, even with the drawer closed. Click the notification to jump straight into the conversation. Floating Raven uses your existing Raven account and conversations.

### Installation

Use a Frappe v16 bench with Python 3.14 or later and a compatible Raven checkout.
If Raven is already available on the bench, skip its `get-app` command.

```bash
cd /path/to/frappe-bench
bench get-app https://github.com/frappe/raven
bench get-app https://github.com/Amankumar022001/Floating_Raven.git --branch version-16
bench --site <site-name> install-app raven_chat
bench build --app raven_chat
```

Frappe installs Raven on the target site first if it is available on the bench
and has not already been installed there. Users need an enabled Raven account
to see the floating chat button in Desk.

### Contributing

This app uses `pre-commit` for code formatting and linting. Please [install pre-commit](https://pre-commit.com/#installation) and enable it for this repository:

```bash
cd apps/raven_chat
pre-commit install
```

Pre-commit is configured to use the following tools for checking and formatting your code:

- ruff
- eslint
- prettier
- pyupgrade

### License

mit
