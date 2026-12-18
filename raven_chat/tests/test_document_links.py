import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe
from cryptography.fernet import Fernet

from raven_chat import document_links as links


class TestDocumentLinks(TestCase):
	def setUp(self):
		self.framework = self.enterContext(patch.object(links, "frappe"))
		self.framework.PermissionError = frappe.PermissionError
		self.framework.throw.side_effect = frappe.PermissionError
		self.enterContext(patch.object(links, "_", str))
		self.enterContext(patch("frappe.utils.password.get_encryption_key", return_value=Fernet.generate_key()))
		self.message = SimpleNamespace(
			name="msg", channel_id="room", link_doctype="Note", link_document="private-id",
			text="<p>caption</p>", content="caption", file="/private/files/test.png",
			json='{"type":"doc"}', is_new=lambda: True, get_doc_before_save=lambda: None, has_permission=Mock(return_value=True),
		)
		self.target = Mock()
		self.target.name = "private-id"
		self.target.has_permission.return_value = True
		self.framework.get_meta.return_value = SimpleNamespace(
			name="Note", istable=False, is_virtual=False, issingle=False,
		)
		self.framework.get_doc.side_effect = lambda dt, name: self.message if dt == "Raven Message" else self.target

	def test_native_url_and_protected_content_hooks(self):
		from raven_chat import hooks

		methods = hooks.override_whitelisted_methods
		self.assertNotIn("raven.api.document_link.get", methods)
		self.assertEqual(methods["raven.api.document_link.get_preview_data"], "raven_chat.document_links.preview")
		self.assertEqual(methods["raven.api.raven_message.send_message_with_attachments"], "raven_chat.document_links.send")

	def test_preview_checks_document_before_native_lookup(self):
		self.target.has_permission.return_value = False
		with patch("raven.api.document_link.get_preview_data") as native:
			with self.assertRaises(frappe.PermissionError):
				links.preview("Note", "private-id")
			native.assert_not_called()

	def test_authorized_send_keeps_attachment_and_caption(self):
		links.protect(self.message)
		self.target.has_permission.assert_called_with("read")
		self.assertEqual(self.message.link_doctype, "Note")
		self.assertEqual(self.message.link_document, "private-id")
		self.assertNotIn(links.KEY, json.loads(self.message.json))
		self.assertNotIn("private-id", self.message.json)
		self.assertEqual(json.loads(self.message.json)["type"], "doc")
		self.assertEqual(self.message.file, "/private/files/test.png")
		self.assertEqual(self.message.text, "<p>caption</p>")

	def test_sender_without_access(self):
		self.target.has_permission.return_value = False
		with self.assertRaises(frappe.PermissionError):
			links.protect(self.message)

	def test_invalid_target(self):
		for dt, name in [("", "x"), ("Missing", "x"), ("Note", ""), ("Note", {}), ("Note", "wrong")]:
			with self.subTest(dt=dt, name=name), self.assertRaises(frappe.PermissionError):
				links._require(dt, name)

	def test_direct_lookup_rechecks_both_permissions(self):
		self.make_legacy_reference()
		self.message.has_permission.return_value = False
		self.assertEqual(links.resolve("msg"), {})
		self.message.has_permission.return_value = True
		for allowed in (False, True, False):
			self.target.has_permission.return_value = allowed
			expected = {"doctype": "Note", "name": "private-id"} if allowed else {}
			self.assertEqual(links.resolve("msg"), expected)

	def test_copied_reference_cannot_be_reused(self):
		self.make_legacy_reference()
		self.message.channel_id = "other"
		self.assertEqual(links.resolve("msg"), {})
		with self.assertRaises(frappe.PermissionError):
			links.protect(self.message)

	def make_legacy_reference(self):
		links._seal(self.message, json.loads(self.message.json))

	def begin_edit(self):
		old = SimpleNamespace(**vars(self.message))
		self.message.is_new = lambda: False
		self.message.get_doc_before_save = lambda: old
		self.message.text = "<p>Edited caption</p>"
		return old

	def test_native_caption_edit_preserves_reference_and_rechecks_permission(self):
		self.begin_edit()
		before = vars(self.message).copy()
		links.protect(self.message)
		self.assertEqual(vars(self.message), before)
		self.target.has_permission.assert_called_with("read")
		self.target.has_permission.return_value = False
		with self.assertRaises(frappe.PermissionError):
			links.protect(self.message)

	def test_legacy_caption_edit_preserves_token_and_resolution(self):
		self.make_legacy_reference()
		old = self.begin_edit()
		with patch.object(links, "decrypt") as decrypt:
			links.protect(self.message)
			decrypt.assert_not_called()
		self.assertEqual(self.message.json, old.json)
		self.assertIsNone(self.message.link_doctype)
		self.assertIsNone(self.message.link_document)
		self.assertEqual(links.resolve("msg"), {"doctype": "Note", "name": "private-id"})

	def test_legacy_edit_rejects_rebinding_removal_and_replacement(self):
		self.make_legacy_reference()
		self.begin_edit()
		for key, value in [
			("channel_id", "other"), ("name", "copy"), ("link_doctype", "Note"),
			("link_document", "other"), ("json", "{}"), ("json", {links.KEY: "changed"}),
		]:
			with self.subTest(key=key), patch.object(self.message, key, value):
				with self.assertRaises(frappe.PermissionError):
					links.protect(self.message)

	def test_reject_reserved_payload_even_with_native_reference(self):
		for token in (None, "", "copied"):
			self.message.json = {links.KEY: token}
			with self.subTest(token=token), self.assertRaises(frappe.PermissionError):
				links.protect(self.message)

	def test_native_link_only_fallback(self):
		self.message.content = "Note - private-id"
		links.protect(self.message)
		self.assertEqual(self.message.content, "Note - private-id")

	def test_historical_link_only_fallback(self):
		self.message.content = "Note - private-id"
		self.make_legacy_reference()
		self.assertIsNone(self.message.content)

	def test_unlinked_message_unchanged(self):
		self.message.link_doctype = self.message.link_document = None
		before = vars(self.message).copy()
		links.protect(self.message)
		self.assertEqual(vars(self.message), before)
		self.framework.get_doc.assert_not_called()

	def test_native_resolution_rechecks_message_and_target_without_mutation(self):
		before = vars(self.message).copy()
		self.message.has_permission.return_value = False
		self.assertEqual(links.resolve("msg"), {})
		self.target.has_permission.assert_not_called()
		self.message.has_permission.return_value = True
		for allowed in (True, False, True):
			self.target.has_permission.return_value = allowed
			expected = {"doctype": "Note", "name": "private-id"} if allowed else {}
			self.assertEqual(links.resolve("msg"), expected)
		self.assertEqual(vars(self.message), before)

	def test_native_resolution_rejects_missing_and_incomplete_targets(self):
		self.framework.db.exists.side_effect = lambda dt, name: dt != "Note"
		self.assertEqual(links.resolve("msg"), {})
		self.message.link_document = None
		self.assertEqual(links.resolve("msg"), {})
		self.target.has_permission.assert_not_called()

	def test_malformed_protected_reference_never_falls_back_to_native_fields(self):
		self.framework.ValidationError = frappe.ValidationError
		for raw in ("{", {links.KEY: None}, {links.KEY: []}, {links.KEY: ""}):
			self.message.json = raw
			self.assertEqual(links.resolve("msg"), {})
		with patch.object(links, "decrypt", side_effect=frappe.ValidationError):
			self.message.json = {links.KEY: "damaged"}
			self.assertEqual(links.resolve("msg"), {})
		self.target.has_permission.assert_not_called()

	def test_retry_after_permission_revocation_never_reaches_native_idempotency_lookup(self):
		with patch("raven.api.raven_message.send_message_with_attachments") as send:
			args = {"client_id": "retry", "link_doctype": "Note", "link_document": self.target.name}
			links.send("room", **args)
			self.target.has_permission.return_value = False
			with self.assertRaises(frappe.PermissionError):
				links.send("room", **args)
			send.assert_called_once()

	def test_access_change_is_private_and_contains_no_document_details(self):
		links.refresh_access(SimpleNamespace(user="peer", everyone=False))
		self.framework.publish_realtime.assert_called_once_with(
			"raven_chat:access_changed", {}, user="peer", after_commit=True
		)
		self.framework.publish_realtime.reset_mock()
		links.refresh_access(SimpleNamespace(user="peer", everyone=True))
		links.refresh_access(SimpleNamespace(user=None, everyone=False))
		self.framework.publish_realtime.assert_not_called()
