# Contributing to Floating Raven

Follow the [installation guide](README.md#install) on a Frappe v16 development bench. Use Raven?s APIs for conversations and messaging. Check permissions on the server, including access to any linked documents.

## Run the tests

From the bench directory, run the JavaScript and Python suites with the app?s dependencies and the bench Python environment.

```sh
cd apps/raven_chat
npm test
../../env/bin/python -m unittest discover -s raven_chat/tests
pre-commit run --all-files
```

To run the hooks on each commit, run `pre-commit install` once in the app directory.

After a frontend change, run `bench build --app raven_chat` from the bench directory and refresh Desk.

## Check the drawer

Sign in with two test accounts in separate browser profiles. In one profile, leave a form open with unsaved edits and close the drawer. Send a message from the second profile. Open the notification, reply and confirm the form still has your edits.

For permission changes, test both an authorized reader and someone without access. Check what happens if permission is revoked while the conversation is open.

## Submit a change

Describe the affected workflow and how you tested it. For UI changes, include a screenshot with sample data. Leave real conversations, site details and credentials out of examples and fixtures.

Use the [issue forms](https://github.com/Amankumar022001/Floating_Raven/issues/new/choose) for bugs and feature ideas. [Report security issues privately](SECURITY.md).
