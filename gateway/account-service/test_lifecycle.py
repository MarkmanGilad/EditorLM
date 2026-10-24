import secrets
import traceback
import unittest
from unittest.mock import Mock

from fastapi.testclient import TestClient

from email_signin import EmailSignIn
from test_auth import FakeProvider, MemoryStore
from web_app import create_app


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore(lambda: 100000)
        self.store.verify_authority = Mock()
        self.provider = FakeProvider()
        self.provider.close = Mock()
        self.gateway = Mock(deployment=None)
        self.flow = EmailSignIn(self.store, self.provider, secrets.token_bytes(32))
        self.app = create_app(self.flow, "https://app.editorlm.com", self.gateway)

    def test_authority_check_precedes_health_and_both_clients_close(self):
        with TestClient(self.app) as client:
            self.store.verify_authority.assert_called_once_with()
            self.provider.close.assert_not_called()
            self.gateway.close.assert_not_called()
            self.assertEqual(client.get("/healthz").json(),
                             {"status": "ok", "service": "editorlm-account"})
        self.provider.close.assert_called_once_with()
        self.gateway.close.assert_called_once_with()

    def test_failed_startup_does_not_serve_health_or_expose_diagnostics(self):
        self.store.verify_authority.side_effect = RuntimeError("synthetic-private-database-detail")
        try:
            with TestClient(self.app):
                self.fail("Failed startup must not enter the serving lifecycle")
        except RuntimeError as error:
            self.assertEqual(str(error), "account_service_startup_failed")
            self.assertNotIn("synthetic-private-database-detail", traceback.format_exc())
        self.provider.close.assert_called_once_with()
        self.gateway.close.assert_called_once_with()

    def test_database_authority_denial_still_prevents_startup(self):
        self.store.verify_authority.side_effect = RuntimeError("account_web_database_authority_invalid")
        with self.assertRaisesRegex(RuntimeError, "^account_service_startup_failed$"):
            with TestClient(self.app):
                self.fail("An over-privileged account service must not start")
        self.provider.close.assert_called_once_with()
        self.gateway.close.assert_called_once_with()

    def test_cleanup_failure_cannot_mask_startup_failure_or_skip_other_client(self):
        self.store.verify_authority.side_effect = RuntimeError("synthetic-private-startup-detail")
        self.provider.close.side_effect = RuntimeError("synthetic-private-close-detail")
        self.gateway.close.side_effect = RuntimeError("synthetic-private-gateway-detail")
        try:
            with TestClient(self.app):
                self.fail("Failed startup must not serve requests")
        except RuntimeError as error:
            self.assertEqual(str(error), "account_service_startup_failed")
            self.assertNotIn("synthetic-private-", traceback.format_exc())
        self.provider.close.assert_called_once_with()
        self.gateway.close.assert_called_once_with()

    def test_shutdown_failure_is_safe_and_attempts_both_clients(self):
        for failed_client in (self.provider, self.gateway):
            with self.subTest(client="provider" if failed_client is self.provider else "gateway"):
                self.provider.close.reset_mock(side_effect=True)
                self.gateway.close.reset_mock(side_effect=True)
                failed_client.close.side_effect = RuntimeError("synthetic-private-shutdown-detail")
                try:
                    with TestClient(self.app) as client:
                        self.assertEqual(client.get("/healthz").status_code, 200)
                except RuntimeError as error:
                    self.assertEqual(str(error), "account_service_shutdown_failed")
                    self.assertNotIn("synthetic-private-shutdown-detail", traceback.format_exc())
                else:
                    self.fail("A shutdown failure must remain observable")
                self.provider.close.assert_called_once_with()
                self.gateway.close.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
