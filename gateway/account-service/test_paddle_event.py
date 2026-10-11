from copy import deepcopy
import json
import unittest

from paddle_event import event_sha256


class EventFingerprintTests(unittest.TestCase):
    def setUp(self):
        self.event = {'event_id': 'evt_' + 'a' * 26, 'notification_id': 'ntf_' + 'a' * 26,
                      'event_type': 'transaction.completed', 'occurred_at': '2026-10-10T00:00:00Z',
                      'data': {'id': 'txn_' + 'a' * 26, 'amount': '1000', 'name': 'שם', 'items': [1, 2]}}

    def test_notification_format_and_equivalent_timestamp_do_not_change_event_identity(self):
        expected = event_sha256(self.event)
        altered = dict(reversed(list(self.event.items())))
        altered.update(notification_id='ntf_' + 'b' * 26, occurred_at='2026-10-10T03:00:00.000000+03:00')
        altered['data'] = dict(reversed(list(altered['data'].items())))
        encoded = json.dumps(altered, ensure_ascii=False, indent=4)
        self.assertEqual(event_sha256(json.loads(encoded)), expected)
        self.assertEqual(len(expected), 64)

    def test_changed_event_scope_or_snapshot_has_different_identity(self):
        expected = event_sha256(self.event)
        for changes in ({'event_id': 'evt_' + 'b' * 26}, {'event_type': 'transaction.updated'},
                        {'occurred_at': '2026-10-10T00:00:01Z'},
                        {'data': self.event['data'] | {'amount': '1001'}},
                        {'data': self.event['data'] | {'items': [2, 1]}}):
            with self.subTest(changes=changes):
                self.assertNotEqual(event_sha256(self.event | changes), expected)

    def test_nonfinite_numbers_and_unzoned_timestamps_are_not_fingerprinted(self):
        invalid = deepcopy(self.event)
        invalid['data']['amount'] = float('inf')
        with self.assertRaises(ValueError):
            event_sha256(invalid)
        with self.assertRaises(ValueError):
            event_sha256(self.event | {'occurred_at': '2026-10-10T00:00:00'})


if __name__ == '__main__':
    unittest.main()
