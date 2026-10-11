import hashlib
import hmac
import json
import unittest

from fastapi.testclient import TestClient

from account_deployment import AccountDeployment, LEGACY_ACCOUNT_ORIGIN, LEGACY_PROJECT
from email_signin import EmailSignIn
from paddle_webhook import (MAX_BODY, WEBHOOK_PATH, PaddleWebhook, WebhookConfiguration,
                            WebhookFault, project_event, verify_signature, webhook_configuration)
from test_auth import FakeProvider, MemoryStore
from web_app import create_app

NOW = 1791590400
SECRET = "pdl_ntfset_" + "synthetic_only_" * 4
DEPLOYMENT = AccountDeployment("credits-new-azure", "abcdefghijklmnopqrst", "https://test-account.editorlm.com", "microcredits")


def body(**changes):
    value = {"event_id": "evt_" + "0" * 26, "notification_id": "ntf_" + "1" * 26,
             "event_type": "transaction.completed", "occurred_at": "2026-10-10T00:00:00.123456Z",
             "data": {"id": "txn_" + "2" * 26, "email": "private@example.invalid", "custom_data": {"name": "שם"}}}
    return json.dumps(value | changes, ensure_ascii=False).encode()


def signature(payload, timestamp=NOW, secret=SECRET):
    digest = hmac.new(secret.encode(), str(timestamp).encode() + b":" + payload, hashlib.sha256).hexdigest()
    return f"ts={timestamp};h1={digest}"


class Inbox(MemoryStore):
    ledger_unit = "microcredits"

    def __init__(self):
        super().__init__(lambda: NOW)
        self.calls = []
        self.failure = None

    def receive_paddle_event(self, target, event):
        self.calls.append((target, event))
        if self.failure:
            raise RuntimeError(self.failure)
        return {"environment": target["environment"], "event_id": event["event_id"],
                "duplicate": len(self.calls) > 1, "conflict": False, "state": "queued"}


class PaddleWebhookTests(unittest.TestCase):
    def setUp(self):
        self.store = Inbox()
        self.service = PaddleWebhook(self.store, WebhookConfiguration(DEPLOYMENT, "sandbox", SECRET), clock=lambda: NOW)
        flow = EmailSignIn(self.store, FakeProvider(), b"r" * 32, clock=lambda: NOW)
        self.app = create_app(flow, DEPLOYMENT.web_origin, paddle_webhook=self.service)
        self.client = TestClient(self.app, base_url=DEPLOYMENT.web_origin)

    def post(self, payload=None, headers=None):
        payload = body() if payload is None else payload
        return self.client.post(WEBHOOK_PATH, content=payload, headers=headers or {
            "Content-Type": "application/json", "Paddle-Signature": signature(payload)})

    def test_original_bytes_verified_and_only_projection_stored(self):
        payload = body()
        with self.client:
            self.assertEqual(self.post(payload).status_code, 200)
        target, event = self.store.calls[0]
        self.assertEqual(target, self.service.configuration.target)
        self.assertEqual(event["body_sha256"], hashlib.sha256(payload).hexdigest())
        self.assertEqual(set(event), {"event_id", "event_type", "resource_kind", "resource_id", "occurred_at", "body_sha256", "event_sha256", "notification_id"})
        self.assertNotIn("private@example.invalid", repr(event))
        self.assertNotIn("שם", repr(event))
        self.assertEqual(event["occurred_at"], "2026-10-10T00:00:00.123456Z")

    def test_signature_mutations_duplicates_timestamp_and_wrong_environment_secret(self):
        payload = body()
        signed = signature(payload)
        for headers in [[], [signed, signed], [signed + ";ts=" + str(NOW)], [signed + ";h1=bad"],
                        [signature(payload, NOW-6)], [signature(payload, NOW+6)],
                        [signature(payload, secret=SECRET + "different")], [signed.replace("ts=", "ts=0")]]:
            with self.subTest(headers=headers):
                with self.assertRaises(WebhookFault):
                    self.service.receive(payload, headers)
        with self.assertRaises(WebhookFault):
            self.service.receive(payload + b" ", [signed])
        self.assertEqual(self.store.calls, [])

    def test_rotation_and_clock_boundaries(self):
        payload = body()
        signed = signature(payload)
        verify_signature(payload, [signed + ";h1=" + "0" * 64], SECRET, NOW)
        verify_signature(payload, ["h1=" + "0" * 64 + ";" + signed], SECRET, NOW)
        for timestamp in (NOW-5, NOW+5):
            verify_signature(payload, [signature(payload, timestamp)], SECRET, NOW)
        # Endpoint secrets are opaque raw strings, not hex/base64 tokens.
        opaque = "pdl_ntfset_" + "Ab-c_D+e=f/" * 5
        configured = WebhookConfiguration(DEPLOYMENT, "sandbox", opaque)
        verify_signature(payload, [signature(payload, secret=opaque)], configured.secret, NOW)

    def test_authentication_precedes_parsing(self):
        response = self.post(b"not JSON", {"Content-Type": "application/json", "Paddle-Signature": signature(body())})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.post(b"not JSON").status_code, 400)
        self.assertEqual(self.store.calls, [])

    def test_signed_invalid_envelopes_do_not_reach_store(self):
        for payload in [body(event_id="not-an-event"), body(notification_id=None), body(occurred_at="2026-10-10"),
                        body(occurred_at="2026-02-30T00:00:00Z"), body(data={"id": "sub_" + "2" * 26}),
                        b'{"event_id":"first","event_id":"second"}',
                        body().replace(b'"name":', b'"name":null,"name":'), body()[:-1] + b',"extra":NaN}',
                        b"[" * 1500 + b"]" * 1500, b"\xff"]:
            with self.subTest(payload=payload[:50]):
                self.assertEqual(self.post(payload).status_code, 400)
        self.assertEqual(self.store.calls, [])

    def test_supported_families_and_unknown_actions(self):
        for kind, prefix in (("customer", "ctm"), ("adjustment", "adj"), ("subscription", "sub")):
            event = project_event(body(event_type=kind + ".future_event", data={"id": prefix + "_" + "2" * 26}))
            self.assertEqual(event["resource_kind"], kind)
        self.assertEqual(self.post(body(event_type="product.updated", data={"id": "pro_" + "2" * 26})).status_code, 422)

    def test_store_failure_is_retryable_without_sensitive_diagnostics(self):
        self.store.failure = "secret password and private@example.invalid"
        response = self.post()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json(), {"error": "paddle_inbox_unavailable"})
        self.store.failure = None
        self.assertEqual(self.post().status_code, 200)

    def test_receipt_must_match_environment_and_event(self):
        self.store.receive_paddle_event = lambda *_: {"received": True}
        self.assertEqual(self.post().status_code, 503)

    def test_size_bound_preserves_large_provider_body_without_enlarging_other_routes(self):
        payload = body(data={"id": "txn_" + "2" * 26, "unused": "x" * 9000})
        self.assertEqual(self.post(payload).status_code, 200)
        self.assertEqual(self.client.post("/api/sign-in/start", content=payload).status_code, 413)
        self.assertEqual(self.post(b"x" * (MAX_BODY+1)).status_code, 413)
        self.assertEqual(len(self.store.calls), 1)

    def test_http_headers_and_chunked_bytes(self):
        payload = body()
        for headers in [{"Content-Type": "text/plain"}, {"Content-Type": "application/json", "Content-Encoding": "gzip"}]:
            self.assertEqual(self.post(payload, headers).status_code, 415)
        repeated = [("Content-Type", "application/json"), ("Paddle-Signature", signature(payload)), ("Paddle-Signature", signature(payload))]
        self.assertEqual(self.post(payload, repeated).status_code, 401)
        response = self.client.post(WEBHOOK_PATH, content=iter([payload[:19], payload[19:]]),
                                    headers={"Content-Type": "application/json", "Paddle-Signature": signature(payload)})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(self.store.calls), 1)

    def test_disabled_webhook_does_not_disable_free_service(self):
        flow = EmailSignIn(self.store, FakeProvider(), b"r" * 32)
        with TestClient(create_app(flow, DEPLOYMENT.web_origin), base_url=DEPLOYMENT.web_origin) as client:
            self.assertEqual(client.post(WEBHOOK_PATH, content=body()).status_code, 503)
            self.assertEqual(client.get("/healthz").status_code, 200)

    def test_configuration_is_explicit_isolated_and_does_not_expose_secret(self):
        self.assertIsNone(webhook_configuration({}, DEPLOYMENT))
        raw = json.dumps({"environment": "sandbox", "secret": SECRET})
        configured = webhook_configuration({"EDITORLM_PADDLE_WEBHOOK_CONFIGURATION": raw}, DEPLOYMENT)
        self.assertNotIn(SECRET, repr(configured))
        legacy = AccountDeployment("legacy", LEGACY_PROJECT, LEGACY_ACCOUNT_ORIGIN, "tokens")
        for deployment, value in [(legacy, raw), (DEPLOYMENT, raw[:-1] + ',"environment":"live"}'),
                                  (DEPLOYMENT, '{}'), (DEPLOYMENT, raw.replace('sandbox', 'other'))]:
            with self.assertRaisesRegex(ValueError, "^paddle_webhook_configuration_invalid$"):
                webhook_configuration({"EDITORLM_PADDLE_WEBHOOK_CONFIGURATION": value}, deployment)


if __name__ == "__main__":
    unittest.main()
