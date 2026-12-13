from contextlib import nullcontext
from unittest import TestCase
from unittest.mock import patch

from raven_chat import calls


class TestCallSignaling(TestCase):
	def setUp(self):
		self.cache = {}
		self.events = self.enterContext(patch.object(calls, "_emit"))
		self.framework = self.enterContext(patch.object(calls, "frappe"))
		self.framework.session.user = "caller@example.test"
		self.framework.get_cached_value.return_value = "Test Caller"
		self.enterContext(patch.object(calls, "_", side_effect=str))
		self.enterContext(patch.object(calls, "_read", side_effect=self.cache.get))
		self.enterContext(patch.object(calls, "_lock", side_effect=nullcontext))
		self.enterContext(patch.object(calls, "_ice_servers", return_value=[]))
		self.enterContext(patch.object(calls, "_peer", return_value="callee@example.test"))
		self.framework.cache.set_value.side_effect = self.write_cache
		self.framework.cache.delete_value.side_effect = self.cache.pop

	def write_cache(self, key, value, **kwargs):
		self.cache[key] = value

	def test_call_stays_private_and_releases_both_slots_on_hangup(self):
		initiated = calls.start("test-dm")
		call_id = initiated["call_id"]
		self.assertEqual(initiated["state"], "ringing")
		self.events.assert_called_once()
		self.assertEqual(self.events.call_args.args[:3], ("callee@example.test", "ring", call_id))
		self.assertEqual(calls.start("test-dm"), {"state": "busy"})

		self.framework.session.user = "callee@example.test"
		self.assertEqual(calls.respond(call_id, "accept")["state"], "active")
		self.assertEqual(calls.heartbeat(call_id)["state"], "active")
		self.assertEqual(calls.respond(call_id, "end")["state"], "ended")
		self.assertFalse(self.cache)

	def test_outsider_cannot_read_a_call_session(self):
		call_id = calls.start("test-dm")["call_id"]
		self.framework.throw.side_effect = PermissionError
		with self.assertRaises(PermissionError):
			calls._member(call_id, "outsider@example.test")
		self.assertIsNotNone(calls._get(call_id))

	def test_only_caller_can_send_offer(self):
		call_id = calls.start("test-dm")["call_id"]
		self.framework.session.user = "callee@example.test"
		calls.respond(call_id, "accept")
		self.events.reset_mock()
		self.framework.throw.side_effect = PermissionError
		with self.assertRaises(PermissionError):
			calls.signal(call_id, "offer", {"type": "offer", "sdp": "test"})
		self.events.assert_not_called()
