from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from raven_chat import access


class TestAccess(TestCase):
	def setUp(self):
		self.framework = self.enterContext(patch.object(access, "frappe"))
		self.framework.session.user = "sender"
		self.framework.PermissionError = frappe.PermissionError
		self.framework.throw.side_effect = frappe.PermissionError
		self.enterContext(patch.object(access, "_", str))
		self.enterContext(patch.object(access.links, "frappe", self.framework))
		self.enterContext(patch.object(access.links, "_", str))
		self.members = self.enterContext(patch.object(access, "_members", return_value={"sender", "peer"}))
		self.doc = SimpleNamespace(doctype="Note", name="private", creation="today", has_permission=Mock())
		self.doc.has_permission.side_effect = lambda right, user=None: user != "peer"
		self.framework.get_meta.return_value = SimpleNamespace(
			name="Note", istable=False, is_virtual=False, issingle=False
		)
		self.framework.get_doc.return_value = self.doc
		self.framework.as_json.side_effect = repr
		self.framework.share.get_share_name.return_value = None

	def test_warning_does_not_create_message_or_grant_access(self):
		with patch.object(access.links, "send") as send:
			result = access.send_checked("room", "Note", "private", "retry", linked_message="parent")
			self.assertEqual(result["warning"]["blocked"], ["peer"])
			send.assert_not_called()
			self.framework.share.add.assert_not_called()
			self.doc.has_permission.side_effect = None
			self.doc.has_permission.return_value = True
			access.send_checked("room", "Note", "private", "retry", linked_message="parent")
			send.assert_called_once()
			self.assertTrue(send.call_args.kwargs["is_reply"])
			self.assertEqual(send.call_args.kwargs["linked_message"], "parent")

	def test_audience_reuses_document_only_within_one_authorized_request(self):
		result = access.audience("room", "Note", "private")
		self.assertEqual(result["blocked"], ["peer"])
		self.framework.get_doc.assert_called_once_with("Note", "private")

		self.doc.has_permission.side_effect = lambda right, user=None: False
		with self.assertRaises(frappe.PermissionError):
			access.audience("room", "Note", "private")
		self.assertEqual(self.framework.get_doc.call_count, 2)
		self.members.assert_called_once_with("room")

	def test_unknown_large_channel_requires_confirmation(self):
		self.members.return_value = {"sender"} | {str(i) for i in range(101)}
		self.assertTrue(access.audience("room", "Note", "private")["unknown"])

	def test_caption_must_not_repeat_protected_identifier(self):
		with self.assertRaises(frappe.PermissionError):
			access.send_protected("room", "Note", "private", "key", "<p>PRIVATE</p>")

	def test_stale_or_reassigned_request_cannot_grant_access(self):
		row = {"message": "msg", "user": "peer", "identity": "expired"}
		with patch.object(access, "_load", return_value={"ticket": row}), patch.object(
			access, "_validate", return_value=("sender", self.doc)
		):
			with self.assertRaises(frappe.PermissionError):
				access.decide("ticket", "approve")
		self.framework.share.add.assert_not_called()

	def test_requester_must_still_be_a_member(self):
		self.members.return_value = {"sender"}
		self.framework.get_doc.return_value = SimpleNamespace(owner="sender", channel_id="room", has_permission=Mock(return_value=True))
		with self.assertRaises(frappe.PermissionError):
			access._validate("msg", "peer")

	def test_request_and_approval_recheck_both_readers(self):
		self.framework.session.user = "peer"
		msg = SimpleNamespace(owner="sender", channel_id="room", has_permission=Mock(return_value=True))
		self.framework.get_doc.side_effect = lambda kind, name: msg if kind == "Raven Message" else self.doc
		with (
			patch.object(access, "_active_accounts", return_value=True),
			patch.object(access.links, "target_of", return_value=("Note", "private")),
		):
			self.assertEqual(access._validate("msg", "peer"), ("sender", self.doc))
			self.members.assert_called_once_with("room", sender="sender")
			msg.has_permission.assert_called_with("read", user="sender")
			self.framework.session.user = "sender"
			msg.has_permission.side_effect = lambda right, user=None: user != "peer"
			with self.assertRaises(frappe.PermissionError):
				access._validate("msg", "peer")
			self.framework.share.add.assert_not_called()

	def test_decision_only_grants_read_and_never_replaces_a_share(self):
		row = {"message": "msg", "user": "peer", "identity": access._identity("msg", "peer", self.doc)}
		with patch.object(access, "_load", side_effect=lambda owner: {"ticket": row}), patch.object(
			access, "_validate", return_value=("sender", self.doc)
		):
			access.decide("ticket", "decline")
			self.framework.share.add.assert_not_called()
			self.framework.share.get_share_name.return_value = "existing"
			with self.assertRaises(frappe.PermissionError):
				access.decide("ticket", "approve")
			self.framework.share.add.assert_not_called()
			self.framework.share.get_share_name.return_value = None
			access.decide("ticket", "approve")
			self.framework.share.add.assert_called_once_with(
				"Note", "private", "peer", read=1, write=0, submit=0, share=0, notify=0
			)
