# Contributing to Floating Raven

Floating Raven brings Raven conversations into Frappe Desk. Contributions to the drawer, accessibility, notifications, search, voice calls, and documentation are welcome.

## Set up a development bench

Start with the [installation steps](README.md#install) on a Frappe v16 development bench with Raven installed. Run the checks from the Floating Raven app directory and use the bench Python environment for the Python tests.

```sh
npm test
python -m unittest discover -s raven_chat/tests
pre-commit run --all-files
```

After frontend changes, rebuild from the bench directory and refresh Desk.

```sh
bench build --app raven_chat
```

## Test Desk behavior

Use two fictional Raven accounts in separate browser profiles to check changes to messages or calls. For a UI change, include a screenshot with fictional data. For a bug, describe the expected behavior, the actual behavior, and the environment in which you reproduced it.

Keep features within the existing Frappe and Raven APIs where possible. The frontend uses a Vue Desk island, and the server endpoints check conversation access. Keep secrets, real conversations, and site data out of examples, test fixtures, and screenshots.

Use the [issue forms](https://github.com/Amankumar022001/Floating_Raven/issues/new/choose) for bugs and feature ideas. For vulnerabilities, follow the [security policy](SECURITY.md).
