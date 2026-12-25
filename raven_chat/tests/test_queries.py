import sqlite3
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from pypika import Query, Table
from pypika.queries import QueryBuilder

from raven_chat import access, calls, search


class TestRavenQueries(TestCase):
	"""Run the real query expressions against synthetic, in-memory tables only."""

	def setUp(self):
		db = self.db = sqlite3.connect(":memory:")
		self.addCleanup(db.close)
		db.create_function("LOCATE", 2, lambda needle, text: text.find(needle) + 1 if text else 0)
		db.executescript("""
			CREATE TABLE "Raven Message" (name, channel_id, owner, creation, content, message_type, link_doctype, link_document);
			CREATE TABLE "Raven Channel" (name, is_direct_message, is_archived, is_self_message);
			CREATE TABLE "Raven Channel Member" (channel_id, user_id);
			CREATE TABLE "Raven User" (name, enabled, user);
			CREATE TABLE "User" (name, enabled);
			INSERT INTO "Raven Channel" VALUES ('dm', 1, 0, 0);
			INSERT INTO "Raven Channel Member" VALUES ('dm', 'a'), ('dm', 'b');
			INSERT INTO "Raven User" VALUES ('a', 1, 'a'), ('b', 1, 'b');
			INSERT INTO "User" VALUES ('a', 1), ('b', 1);
		""")

		def execute(query, as_dict=False):
			cursor = db.execute(query.get_sql())
			if not as_dict:
				return cursor.fetchall()
			fields = [column[0] for column in cursor.description]
			return [SimpleNamespace(**dict(zip(fields, row, strict=True))) for row in cursor]

		self.enterContext(patch.object(QueryBuilder, "run", execute, create=True))
		for module in (search, calls, access):
			framework = self.enterContext(patch.object(module, "frappe"))
			framework.qb = SimpleNamespace(DocType=Table, from_=Query.from_)
		self.enterContext(patch.object(calls, "_", str))
		self.channels = self.enterContext(patch.object(search, "get_channel_list"))
		self.channels.return_value = [SimpleNamespace(name="dm", member_id="joined")]

	def test_search_requires_a_term_and_membership(self):
		self.assertEqual(search.messages(" x ")["messages"], [])
		self.channels.assert_not_called()
		self.channels.return_value = [SimpleNamespace(name="dm", member_id=None)]
		self.assertEqual(search.messages("hello")["messages"], [])
		self.channels.assert_called_once_with(hide_archived=True)

	def test_unread_filter_cannot_expand_channel_access(self):
		self.db.executemany(
			'INSERT INTO "Raven Message" (name, channel_id, owner, creation, content, message_type) VALUES (?, ?, \'a\', \'today\', ?, ?)',
			[("own", "dm", "HELLO", "Text"), ("secret", "other", "hello", "Text"),
			 ("file", "dm", "hello", "File"), ("miss", "dm", "goodbye", "Text")],
		)
		with patch.object(search, "get_unread_count_for_channels") as unread:
			unread.return_value = [SimpleNamespace(name="other")]
			self.assertEqual(search.messages("hello", True)["messages"], [])
			unread.return_value.append(SimpleNamespace(name="dm"))
			rows = search.messages(" hello ", True)["messages"]
			self.assertEqual([row.name for row in rows], ["own"])

	def test_identical_timestamps_page_without_gaps_or_duplicates(self):
		self.db.executemany(
			'INSERT INTO "Raven Message" (name, channel_id, owner, creation, content, message_type) VALUES (?, \'dm\', \'a\', \'today\', \'100% ready\', \'Text\')',
			[(f"m{i:02d}",) for i in range(search.PAGE_SIZE + 1)],
		)
		first = search.messages("100%")
		self.assertEqual(len(first["messages"]), search.PAGE_SIZE)
		second = search.messages("100%", **first["next"])
		self.assertEqual([m.name for m in second["messages"]], ["m00"])
		self.assertIsNone(second["next"])

	def test_peer_rechecks_channel_flags_and_both_accounts(self):
		self.assertEqual(calls._peer("dm", "a"), "b")
		self.assertEqual(calls._peer("dm", "b"), "a")
		self.assertIsNone(calls._peer("dm", "outsider", required=False))
		for change in [
			'UPDATE "Raven Channel" SET is_archived=1',
			'UPDATE "Raven Channel" SET is_direct_message=0',
			'UPDATE "Raven Channel" SET is_self_message=1',
			'UPDATE "Raven User" SET enabled=0 WHERE name=\'a\'',
			'UPDATE "User" SET enabled=0 WHERE name=\'b\'',
			'DELETE FROM "Raven User" WHERE name=\'b\'',
			'DELETE FROM "Raven Channel Member" WHERE user_id=\'a\'',
			'INSERT INTO "Raven Channel Member" VALUES (\'dm\', \'third\')',
		]:
			with self.subTest(change=change):
				self.db.execute("SAVEPOINT before_change")
				self.db.execute(change)
				self.assertIsNone(calls._peer("dm", "a", required=False))
				self.db.execute("ROLLBACK TO before_change")
				self.db.execute("RELEASE before_change")

	def test_linked_search_rechecks_permissions_without_returning_target_metadata(self):
		self.db.executemany(
			'''INSERT INTO "Raven Message" VALUES (?, 'dm', 'a', 'today', 'Note - private', 'Text', 'Note', 'private')''',
			[("one",), ("two",)],
		)
		with patch.object(search, "_readable", return_value=False) as check:
			self.assertEqual(search.messages("private")["messages"], [])
			check.assert_called_once_with("Note", "private")
			check.return_value = True
			hits = search.messages("private")["messages"]
			self.assertEqual(len(hits), 2)
			self.assertFalse(hasattr(hits[0], "link_document"))
			check.return_value = False
			self.assertEqual(search.messages("private")["messages"], [])

	def test_access_grant_requires_two_current_enabled_accounts(self):
		self.assertTrue(access._active_accounts("a", "b"))
		self.assertFalse(access._active_accounts("a", "unknown"))
		for table in ("User", "Raven User"):
			for user in ("a", "b"):
				with self.subTest(table=table, user=user):
					self.db.execute("SAVEPOINT account_change")
					self.db.execute(f'UPDATE "{table}" SET enabled=0 WHERE name=?', (user,))
					self.assertFalse(access._active_accounts("a", "b"))
					self.db.execute("ROLLBACK TO account_change")
					self.db.execute("RELEASE account_change")
