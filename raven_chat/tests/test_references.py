"""Integration contracts with the native Raven history and forwarding endpoints."""

import json
from importlib import import_module
from inspect import signature
from types import SimpleNamespace as Row
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe
from cryptography.fernet import Fernet

from raven_chat import access, document_links as links, hooks, references


class TestReferences(TestCase):
	def test_delete_replaces_only_own_message_with_safe_system_entry(self):
		doc = Mock(owner="sender", message_type="Text", is_thread=0, channel_id="room",
			creation="2026-01-01 10:00:00", text="private", file="/private/files/x")
		event = Mock()
		self.framework.get_doc.side_effect = [doc, event]
		references.delete_message("source")
		doc.check_permission.assert_called_once_with("delete")
		doc.delete.assert_called_once_with(delete_permanently=True)
		self.assertEqual(self.framework.get_doc.call_args.args[0], {
			"doctype": "Raven Message", "message_type": "System", "channel_id": "room",
			"text": "This message was deleted", "content": "This message was deleted",
		})
		self.assertEqual(event.creation, doc.creation)
		event.insert.assert_called_once_with()

	def test_delete_denies_foreign_thread_system_and_revoked_messages(self):
		doc = Mock()
		self.framework.get_doc.return_value = doc
		for owner, kind, thread in [("peer", "Text", 0), ("sender", "System", 0),
				("sender", "Text", 1), ("sender", "Text", 0)]:
			doc.owner, doc.message_type, doc.is_thread = owner, kind, thread
			doc.check_permission.side_effect = frappe.PermissionError
			with self.assertRaises(frappe.PermissionError):
				references.delete_message("source")
		doc.delete.assert_not_called()
		doc.insert.assert_not_called()

	def setUp(self):
		self.framework = Mock()
		self.framework.session.user = "sender"
		self.framework.PermissionError = frappe.PermissionError
		self.framework.throw.side_effect = frappe.PermissionError
		for module in (references, links, access):
			self.enterContext(patch.object(module, "frappe", self.framework))
			self.enterContext(patch.object(module, "_", str))
		self.enterContext(patch("frappe.utils.password.get_encryption_key", return_value=Fernet.generate_key()))
		self.readable = self.enterContext(patch.object(links, "_readable_doc", return_value=True))
		self.source = Row(
			name="source", channel_id="source-room", owner="sender", message_batch_id=None,
			file=None, is_reply=False, link_doctype="Note", link_document="ref-44", json="{}",
			text="review", content="review", has_permission=Mock(return_value=True),
		)
		self.framework.get_doc.return_value = self.source
		self.dest = [{"type": "Channel", "name": "destination"}]

	def test_hooks_match_the_native_endpoints(self):
		for module, names in (
			("raven_message", ["forward_message", "get_pinned_messages", "get_message_batch"]),
			("chat_stream", ["get_messages", "get_older_messages", "get_newer_messages"]),
			("threads", ["get_all_threads", "get_other_threads"]),
		):
			for name in names:
				self.assertEqual(
					hooks.override_whitelisted_methods[f"raven.api.{module}.{name}"],
					f"raven_chat.references.{name}",
				)
				native = getattr(import_module(f"raven.api.{module}"), name)
				self.assertEqual(signature(native), signature(getattr(references, name)))

	def test_standard_frappe_read_masks_only_the_response_after_native_checks(self):
		self.assertEqual(
			hooks.extend_doctype_class["Raven Message"], ["raven_chat.references.MessageReadPermissions"]
		)

		class BaseMessage(frappe._dict):
			def apply_fieldlevel_read_permissions(self):
				self.pop("other_private_field", None)

			def set(self, key, value):
				self[key] = value

		class Message(references.MessageReadPermissions, BaseMessage):
			pass

		stored = dict(
			name="row", link_doctype="Note", link_document="ref-44", content="Note - ref-44",
			replied_message_details=None, other_private_field=True,
		)
		for allowed in (False, True):
			self.readable.return_value = allowed
			doc = Message(stored)
			doc.apply_fieldlevel_read_permissions()
			self.assertNotIn("other_private_field", doc)
			self.assertEqual(doc.link_document, "ref-44" if allowed else None)
			self.assertEqual(doc.content, "Note - ref-44" if allowed else "Linked document")
		self.assertEqual(stored["link_document"], "ref-44")

	def test_history_keeps_pagination_and_redacts_only_unreadable_links(self):
		native_link = frappe._dict(link_doctype="Note", link_document="ref-44", content="Note - ref-44")
		caption = frappe._dict(native_link, content="Please review")
		ordinary = frappe._dict(content="Hello", json='{"raven_chat_document":"token"}')
		rows = [native_link, ordinary, caption]
		page = {"messages": rows, "last_visit": "time", "has_old_messages": True, "previews": {"url": {}}}
		for name, args in (
			("get_messages", ("room", 12, "anchor", False, True)),
			("get_older_messages", ("room", "anchor", 12)),
			("get_newer_messages", ("room", "anchor", 12, False, True)),
		):
			with self.subTest(name=name), patch(f"raven.api.chat_stream.{name}", return_value=page) as native:
				adapter = getattr(references, name)
				self.readable.reset_mock()
				self.readable.return_value = False
				result = adapter(*args)
				native.assert_called_once_with(*args)
				self.readable.assert_called_once_with("Note", "ref-44")
				self.assertEqual({**result, "messages": rows}, page)
				self.assertNotIn("ref-44", str(result))
				first, second, third = result["messages"]
				self.assertEqual(first.raven_chat_restricted, 1)
				self.assertEqual(first.content, "Linked document")
				self.assertIsNone(first.link_doctype)
				self.assertIsNone(first.link_document)
				self.assertEqual(second, ordinary)
				self.assertEqual(third.content, "Please review")
				self.assertEqual(native_link.link_document, "ref-44")
				self.readable.return_value = True
				self.assertEqual(adapter(*args), page)

	def test_batch_and_thread_lists_obey_native_authorization_before_filtering(self):
		for method in ("raven_message.get_message_batch", "threads.get_all_threads", "threads.get_other_threads"):
			with self.subTest(method=method), patch("raven.api." + method) as native:
				adapter = getattr(references, method.split(".")[1])
				self.readable.reset_mock()
				native.side_effect = frappe.PermissionError
				with self.assertRaises(frappe.PermissionError):
					adapter("room")
				self.readable.assert_not_called()
				native.side_effect = None
				native.return_value = [frappe._dict(channel_id="room", link_doctype="Note", link_document="ref-44")]
				self.readable.return_value = False
				self.assertNotIn("ref-44", str(adapter("room")))
				self.readable.return_value = True
				self.assertEqual(adapter("room")[0].link_document, "ref-44")

	def test_thread_membership_cannot_replace_parent_read_access(self):
		self.framework.has_permission.side_effect = lambda dt, doc, ptype: doc == "allowed"
		rows = [
			frappe._dict(channel_id="removed", text="Private root", link_doctype="Note", link_document="ref-44"),
			frappe._dict(channel_id="removed", text="Private root 2"),
			frappe._dict(channel_id="allowed", text="Visible"),
			frappe._dict(channel_id=None, text="Missing parent"),
		]
		self.assertEqual(references._threads_for_reader(rows), [rows[2]])
		self.assertEqual(self.framework.has_permission.call_count, 2)
		self.readable.assert_not_called()

	def test_legacy_reply_snapshot_is_filtered_without_changing_the_quote_or_caption(self):
		label = {"content": "Note - ref-44", "owner": "sender"}
		rows = [
			frappe._dict(name="string", replied_message_details=json.dumps(label)),
			frappe._dict(name="object", replied_message_details=label),
			frappe._dict(name="caption", replied_message_details={"content": "Review - thanks"}),
		]
		targets = {row.name: ("Note", "ref-44") for row in rows}
		with patch.object(references, "_quoted_targets", return_value=targets):
			self.readable.return_value = False
			first, second, third = references._for_reader(rows)
			self.readable.assert_called_once_with("Note", "ref-44")
			self.assertEqual(json.loads(first.replied_message_details), second.replied_message_details)
			self.assertEqual(second.replied_message_details, {"content": "Linked document", "owner": "sender"})
			self.assertEqual(third, rows[-1])
			self.assertEqual(label["content"], "Note - ref-44")
			self.readable.return_value = True
			self.assertEqual(references._for_reader(rows), rows)

	def test_pins_recheck_access_and_neutralize_old_generated_labels(self):
		with patch("raven.api.raven_message.get_pinned_messages") as native:
			for allowed in (True, False, True):
				self.readable.return_value = allowed
				pin = frappe._dict(channel_id="source-room", link_doctype="Note", link_document="ref-44", content="Note - ref-44")
				ordinary = frappe._dict(channel_id="source-room", link_doctype=None, link_document=None, content="hello")
				native.return_value = [pin, ordinary]
				rows = references.get_pinned_messages("source-room")
				self.assertEqual(rows[0].link_document, "ref-44" if allowed else None)
				self.assertEqual(rows[0].content, "Note - ref-44" if allowed else "Linked document")
				self.assertEqual(rows[1].content, "hello")

	def test_retry_after_channel_revocation_is_denied_before_lookup(self):
		self.framework.has_permission.return_value = False
		with patch("raven.api.raven_message.send_message_with_attachments") as send:
			with self.assertRaises(frappe.PermissionError):
				links.send("source-room", content="Retry", client_id="original-batch")
			send.assert_not_called()

	def test_retry_rejects_an_unexpected_link_in_an_earlier_batch_row(self):
		self.source.message_batch_id = "batch"
		anchor = Row(**vars(self.source))
		anchor.link_doctype = anchor.link_document = None
		with patch("raven.api.raven_message.send_message_with_attachments", return_value=[self.source, anchor]):
			with self.assertRaises(frappe.PermissionError):
				links.send("source-room", content="Retry", client_id="batch")

	def test_unchanged_native_target_still_requires_audience_for_thread_broadcast(self):
		self.source.is_new = lambda: False
		self.source.get_doc_before_save = lambda: Row(**vars(self.source))
		self.source.is_thread = 1
		with patch.object(access, "require_native_audience", side_effect=frappe.PermissionError) as check:
			with self.assertRaises(frappe.PermissionError):
				links.protect(self.source)
			check.assert_called_once_with("source-room", "Note", "ref-44")

	def test_legacy_quote_is_neutral_before_save_ack_and_realtime(self):
		self.framework.db.get_value.return_value = ("Note", "ref-44")
		reply = frappe._dict(
			channel_id="room", is_new=lambda: True, linked_message="parent", is_reply=1,
			replied_message_details=json.dumps({"content": "Note - ref-44", "owner": "sender"}),
		)
		links.protect(reply)
		self.assertEqual(json.loads(reply.replied_message_details), {"content": "Linked document", "owner": "sender"})
		reply.replied_message_details = {"content": "Hello - world"}
		links.protect(reply)
		self.assertEqual(reply.replied_message_details, {"content": "Hello - world"})

	def test_pin_from_another_room_cannot_escape_through_stale_pin_list(self):
		rows = [frappe._dict(channel_id="wrong", text="Private"), frappe._dict(channel_id="ok", text="Hello")]
		with patch("raven.api.raven_message.get_pinned_messages", return_value=rows):
			self.assertEqual(references.get_pinned_messages("ok"), rows[1:])

	def test_batched_http_pushes_wait_for_commit_and_keep_the_link_mask(self):
		pending = []
		notices = []
		self.framework.db.after_commit.add.side_effect = pending.append

		class Base(frappe._dict):
			def send_push_notification(self):
				notices.append((self.content, self.file))

		class Message(references.MessageReadPermissions, Base):
			pass

		doc = Message(message_batch_id="batch", content="private", file="/private/files/test.txt")
		with links.notification_scope(True):
			doc.send_push_notification()
		self.assertFalse(notices)
		self.assertEqual(len(pending), 1)
		pending.clear()  # Frappe discards after_commit callbacks on a full rollback.
		with links.notification_scope(True):
			doc.send_push_notification()
		self.assertFalse(notices)
		pending.pop()()
		self.assertEqual(notices, [("Linked document", "")])
		self.assertEqual(doc.content, "private")
		doc.send_push_notification()
		pending.pop()()
		self.assertEqual(notices[-1], ("private", doc.file))

	def test_non_http_batch_keeps_native_push_handling(self):
		class Base(frappe._dict):
			def send_push_notification(self):
				return "native"

		class Message(references.MessageReadPermissions, Base):
			pass

		self.framework.request = None
		self.assertEqual(Message(message_batch_id="batch").send_push_notification(), "native")
		self.framework.db.after_commit.add.assert_not_called()

	def test_private_push_is_deferred_on_a_separate_copy_and_keeps_native_delivery(self):
		class Base(frappe._dict):
			def send_push_notification(self):
				return lambda: (self.get_notification_message_content(), self.content, self.file)

			def get_notification_message_content(self):
				return self.content

		class Message(references.MessageReadPermissions, Base):
			pass

		doc = Message(content="private caption", file="/private/files/report.pdf", text="review", name="id")
		public = doc.send_push_notification()
		self.assertEqual(public(), ("private caption", "private caption", doc.file))
		for fields in (dict(link_doctype="Note", link_document="ref-44"), dict(json=json.dumps({links.KEY: "sealed"}))):
			linked = Message(**doc, **fields)
			original = dict(linked)
			deferred = linked.send_push_notification()
			self.assertEqual(original, dict(linked))
			self.assertEqual(linked.get_notification_message_content(), "Linked document")
			linked.content = "changed later"
			self.assertEqual(deferred(), ("Linked document", "Linked document", ""))

	def test_save_response_fast_path_masks_a_copy_without_mutating_the_original(self):
		class Base(frappe._dict):
			def copy_with_fieldlevel_read_permissions(self):
				return self

			def set(self, key, value):
				self[key] = value

		class Message(references.MessageReadPermissions, Base):
			pass

		self.readable.return_value = False
		doc = Message(name="msg", link_doctype="Note", link_document="ref-44", content="Note - ref-44")
		result = doc.copy_with_fieldlevel_read_permissions()
		self.assertNotIn("ref-44", str(result))
		self.assertEqual(doc.link_document, "ref-44")
		self.assertEqual(doc.content, "Note - ref-44")

	def test_legacy_retry_never_returns_a_stale_snapshot_or_overwrites_history(self):
		self.source.link_doctype = self.source.link_document = None
		self.source.message_batch_id = "batch"
		self.source.linked_message = "parent"
		self.source.replied_message_details = json.dumps({"content": "Note - ref-44"})
		self.framework.db.get_value.return_value = ("Note", "ref-44")
		with patch("raven.api.raven_message.send_message_with_attachments", return_value=[self.source]):
			row = links.send("source-room", content="Retry", client_id="batch")[0]
			self.assertNotIn("ref-44", row.replied_message_details)
			self.assertIn("ref-44", self.source.replied_message_details)

	def test_orphan_snapshot_does_not_expose_an_unverifiable_label(self):
		row = frappe._dict(name="r", replied_message_details=json.dumps({"content": "Note - ref-44"}))
		with patch.object(references, "_quoted_targets", return_value={"r": None}):
			self.assertNotIn("ref-44", str(references._for_reader([row])))
			self.readable.assert_not_called()

	def test_attachment_push_context_is_scoped_to_linked_sends_and_forwards(self):
		class Base(frappe._dict):
			def send_push_notification(self):
				return self.file

		class Message(references.MessageReadPermissions, Base):
			pass

		file = Message(file="/private/files/report.pdf")

		def emit(*args, **kwargs):
			self.assertEqual(file.send_push_notification(), "")
			raise RuntimeError("Delivery failed")

		with patch("raven.api.raven_message.send_message_with_attachments", side_effect=emit):
			with self.assertRaises(RuntimeError):
				links.send("room", files=[{}], link_doctype="Note", link_document="ref-44")
		self.assertEqual(file.send_push_notification(), file.file)
		with patch("raven.api.raven_message.forward_message", side_effect=emit):
			with self.assertRaises(RuntimeError):
				references.forward_message(self.dest, message_id="source")
		self.assertEqual(file.send_push_notification(), file.file)

	def test_source_and_target_must_be_readable_before_delivery(self):
		with patch("raven.api.raven_message.forward_message") as native:
			for channel, target in ((False, True), (True, False)):
				self.source.has_permission.return_value = channel
				self.readable.return_value = target
				with self.assertRaises(frappe.PermissionError):
					references.forward_message(self.dest, message_id="source")
			native.assert_not_called()

	def test_forward_creates_fresh_bound_token_and_never_trusts_client_fields(self):
		links._seal(self.source, {})
		original = self.source.json
		copy = Row(**vars(self.source))
		copy.name, copy.channel_id = "new", "destination"
		copy.is_new = lambda: True
		copy.is_forwarded = 1

		def deliver(receivers, message_id):
			self.assertEqual(message_id, "source")
			links.protect(copy)
			return "messages forwarded"

		with patch("raven.api.raven_message.forward_message", side_effect=deliver):
			result = references.forward_message(self.dest, forwarded_message={"name": "source", "json": "spoof"})
		self.assertEqual(result, "messages forwarded")
		self.assertEqual(self.source.json, original)
		self.assertNotEqual(original, copy.json)
		self.assertIsNone(copy.link_document)
		self.assertEqual(links.target_of(copy), ("Note", "ref-44"))
		copy.channel_id = "other"
		self.assertFalse(links.target_of(copy))
		copy.json = original
		with self.assertRaises(frappe.PermissionError):
			links.protect(copy)

	def test_native_forward_cleanup_on_failure(self):
		with patch("raven.api.raven_message.forward_message", side_effect=RuntimeError):
			with self.assertRaises(RuntimeError):
				references.forward_message(self.dest, message_id="source")
		self.assertFalse(references.forwarding())

	def test_linked_album_is_checked_before_any_delivery(self):
		self.source.message_batch_id = "batch"
		attachment = Row(file="/private/files/sample.txt", link_doctype=None, link_document=None, json=None, is_reply=False)
		self.framework.get_all.return_value = [attachment, self.source]
		with (
			patch.object(access, "require_native_audience", side_effect=frappe.PermissionError),
			patch("raven.api.raven_message.forward_message") as native,
			self.assertRaises(frappe.PermissionError),
		):
			references.forward_message(self.dest, message_id="source")
		native.assert_not_called()

	def test_wrong_batch_is_never_returned_on_retry(self):
		self.source.message_batch_id = "retry"
		with patch("raven.api.raven_message.send_message_with_attachments", return_value=[self.source]):
			for channel, user, target in [
				("wrong", "sender", "ref-44"), ("source-room", "other", "ref-44"), ("source-room", "sender", "wrong"),
			]:
				self.framework.session.user = user
				with self.assertRaises(frappe.PermissionError):
					links.send(channel, client_id="retry", link_doctype="Note", link_document=target)

	def test_thread_includes_parent_and_workspace_readers(self):
		def channel(**fields):
			return Row(is_archived=0, has_permission=Mock(return_value=True), **fields)
		thread = channel(is_thread=1, channel_name="parent-message")
		parent = channel(is_thread=0, is_direct_message=0, type="Open", workspace="ws")
		self.framework.db.get_value.return_value = "parent"
		self.framework.get_doc.side_effect = [thread, parent]
		self.framework.get_all.side_effect = [["sender"], ["sender", "peer"], ["peer", "observer"]]
		self.assertEqual(access._members("thread"), {"sender", "peer", "observer"})
