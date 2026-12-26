from contextlib import nullcontext
from unittest import TestCase
from unittest.mock import patch

from raven_chat import calls


class TestCallSignaling(TestCase):
	def setUp(self):
		self.cache = {}
		self.history = self.enterContext(patch.object(calls, "system_message"))
		self.events = self.enterContext(patch.object(calls, "_emit"))
		self.framework = self.enterContext(patch.object(calls, "frappe"))
		self.framework.session.user = "caller@example.test"
		self.framework.get_cached_value.return_value = "Test Caller"
		self.enterContext(patch.object(calls, "_", side_effect=str))
		self.enterContext(patch.object(calls, "_read", side_effect=self.cache.get))
		self.enterContext(patch.object(calls, "_lock", side_effect=nullcontext))
		self.enterContext(patch.object(calls, "_ice_servers", return_value=[]))
		self.peer = self.enterContext(patch.object(calls, "_peer", return_value="callee@example.test"))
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

	def test_ringing_requires_recipient_and_is_acknowledged_once(self):
		call_id = calls.start("test-dm")["call_id"]
		self.events.reset_mock()
		self.framework.throw.side_effect = PermissionError
		with self.assertRaises(PermissionError):
			calls.respond(call_id, "ringing")
		self.framework.session.user = "callee@example.test"
		for _ in range(2):
			calls.respond(call_id, "ringing")
		self.events.assert_called_once_with("caller@example.test", "ringing", call_id)
		calls.respond(call_id, "decline")
		calls.respond(call_id, "end")
		self.history.assert_called_once_with("test-dm", "Voice call declined")

	def test_missed_call_on_ring_timeout(self):
		call_id = calls.start("test-dm")["call_id"]
		calls._get(call_id)["ring_until"] = 0
		calls.respond(call_id, "end")
		calls.respond(call_id, "end")
		self.history.assert_called_once_with("test-dm", "Missed voice call")
		self.assertFalse(self.cache)

	def test_duration_from_first_connection_only(self):
		with patch.object(calls.time, "time", return_value=1000) as clock:
			call_id = self.active_call()
			clock.return_value = 1005
			calls.respond(call_id, "connected")
			clock.return_value = 1010
			calls.respond(call_id, "connected")
			clock.return_value = 1068
			calls.respond(call_id, "end")
		self.history.assert_called_once_with("test-dm", "Voice call completed (01:03)")

	def test_failed_connection_is_not_completed(self):
		calls.respond(self.active_call(), "end")
		self.history.assert_called_once_with("test-dm", "Voice call did not connect")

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

	def active_call(self):
		call_id = calls.start("test-dm")["call_id"]
		self.framework.session.user = "callee@example.test"
		calls.respond(call_id, "accept")
		self.events.reset_mock()
		return call_id

	def assert_ended_once(self, call_id):
		self.history.assert_not_called()
		self.assertEqual(calls.heartbeat(call_id), {"state": "ended"})
		self.assertEqual(calls.respond(call_id, "end"), {"state": "ended"})
		self.assertEqual(calls.signal(call_id, "candidate", {"candidate": "late"}), {"state": "ended"})
		self.assertFalse(self.cache)
		self.assertCountEqual(
			[event.args for event in self.events.call_args_list],
			[(user, "ended", call_id) for user in ("caller@example.test", "callee@example.test")],
		)

	def test_revoked_before_accept(self):
		call_id = calls.start("test-dm")["call_id"]
		self.framework.session.user = "callee@example.test"
		self.events.reset_mock()
		self.peer.return_value = None
		self.assertEqual(calls.respond(call_id, "accept"), {"state": "ended"})
		self.assert_ended_once(call_id)

	def test_removed_member_cannot_send_ice(self):
		call_id = self.active_call()
		self.peer.return_value = None
		self.assertEqual(calls.signal(call_id, "candidate", {"candidate": "test"}), {"state": "ended"})
		self.peer.assert_called_with("test-dm", "caller@example.test", required=False)
		self.assert_ended_once(call_id)

	def test_replacement_peer_cannot_inherit_call(self):
		call_id = self.active_call()
		self.peer.return_value = "replacement@example.test"
		self.assertEqual(calls.heartbeat(call_id), {"state": "ended"})
		self.assert_ended_once(call_id)

	def test_outsider_cannot_trigger_revocation_or_end(self):
		call_id = self.active_call()
		self.peer.return_value = None
		self.framework.throw.side_effect = PermissionError
		self.framework.session.user = "outsider@example.test"
		with self.assertRaises(PermissionError):
			calls.signal(call_id, "candidate", {"candidate": "test"})
		self.events.assert_not_called()
		self.framework.session.user = "caller@example.test"
		self.assertEqual(calls.respond(call_id, "end"), {"state": "ended"})
		self.assert_ended_once(call_id)

	def test_legacy_call_without_dm_binding_ends(self):
		call_id = self.active_call()
		del self.cache[calls._key(call_id)]["channel_id"]
		self.assertEqual(calls.heartbeat(call_id), {"state": "ended"})
		self.assert_ended_once(call_id)


class TestCallConfiguration(TestCase):
	def test_turn_requires_both_url_and_secret(self):
		with patch.object(calls, "frappe") as framework:
			framework.conf = {}
			self.assertEqual(calls._ice_servers("a"), [])
			framework.conf = {"raven_call_turn_url": "turn:relay.example.test"}
			self.assertEqual(calls._ice_servers("a"), [])
			framework.conf["raven_call_stun_url"] = "stun:relay.example.test"
			self.assertEqual(calls._ice_servers("a"), [{"urls": "stun:relay.example.test"}])

	def test_turn_credentials_are_user_bound_and_expire_in_an_hour(self):
		with patch.object(calls, "frappe") as framework, patch.object(calls.time, "time", return_value=1000):
			framework.conf = {
				"raven_call_turn_url": "turn:relay.example.test",
				"raven_call_turn_secret": "unit-test-only",
			}
			(first,) = calls._ice_servers("a")
			(second,) = calls._ice_servers("b")
			self.assertEqual(first["username"], "4600:a")
			self.assertEqual(second["username"], "4600:b")
			self.assertNotEqual(first["credential"], second["credential"])
			self.assertEqual(set(first), {"urls", "username", "credential"})
