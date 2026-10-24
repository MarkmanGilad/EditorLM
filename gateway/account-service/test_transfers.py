"""Project transfers in the account service: extension proxy, account page and administrator settings."""
from contextlib import contextmanager
import json
import re
from types import SimpleNamespace
import unittest

import httpx
import psycopg
from fastapi import FastAPI
from fastapi.testclient import TestClient

from account_gateway import AccountFault
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserFault
from site_layout import ACCOUNT_LINKS, ADMIN_LINKS
from transfer_routes import EXTENSION_ACTIONS, GIB, MIB, controller_call, register_transfer_routes
from web_app import SafeRequests, page

USER = "77000000-0000-4000-8000-000000000001"
ORIGIN = "https://app.editorlm.com"
CONTROLLER = "https://cloud.example.invalid"
TRANSFER = "a" * 32
OTHER = "b" * 32
DEFAULTS = {"expiryDays": 14, "maxBytes": 2 * GIB, "maxOpenPerSender": 5, "maxTotalBytesPerAccount": 10 * GIB}
RANGES = {"expiryDays": [1, 60], "maxBytes": [100 * MIB, 10 * GIB], "maxOpenPerSender": [1, 50], "maxTotalBytesPerAccount": [GIB, 100 * GIB]}
SETTINGS_PAGE = {"settings": DEFAULTS, "ranges": RANGES, "counters": {"openTransfers": 3, "bytesInContainer": 1536 * MIB, "expiredLast30Days": 2},
                 "history": [{"adminUserId": USER, "time": "2026-10-01T10:00:00Z", "reason": "Initial pilot limits", "previous": DEFAULTS, "next": DEFAULTS}]}


def hidden_fields(response):
    return dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', response.text))


class FakeStore:
    def __init__(self, result=True, error=None):
        self.result, self.error, self.queries = result, error, []

    @contextmanager
    def transaction(self):
        if self.error is not None:
            raise self.error
        yield SimpleNamespace(connection=SimpleNamespace(execute=self.execute))

    def execute(self, sql, params):
        self.queries.append((sql, params))
        return SimpleNamespace(fetchone=lambda: (self.result,))


def row(**changes):
    value = {"id": TRANSFER, "projectName": "Golan file", "bytes": 150 * MIB, "contentSha256": "f" * 64, "status": "ready",
             "createdAt": "2026-10-08T10:00:00Z", "uploadedAt": "2026-10-08T10:05:00Z", "expiresAt": "2026-10-22T10:05:00Z", "message": None}
    value.update(changes)
    return value


class TransferAppRoutingTests(unittest.TestCase):
    def test_wrong_account_origin_fails_before_transfer_routes_are_registered(self):
        from account_deployment import AccountDeployment
        from email_signin import EmailSignIn
        from test_auth import MemoryStore, FakeProvider
        from web_app import create_app
        target = AccountDeployment('credits-new-azure', 'abcdefghijklmnopqrst', 'https://test-account.editorlm.com', 'microcredits')
        flow = EmailSignIn(MemoryStore(lambda: 100000), FakeProvider(), b'k' * 32, clock=lambda: 100000)
        with self.assertRaisesRegex(ValueError, '^transfer_account_target_invalid$'):
            create_app(flow, 'https://app.editorlm.com', SimpleNamespace(deployment=target, ledger_unit='microcredits'))

    def test_full_app_routes_new_and_legacy_tokens_to_their_own_controller(self):
        from unittest.mock import patch
        from account_deployment import AccountDeployment, LEGACY_PROJECT
        from email_signin import EmailSignIn
        from test_auth import MemoryStore, FakeProvider
        from web_app import create_app
        cases = [
            (AccountDeployment('legacy', LEGACY_PROJECT, 'https://app.editorlm.com', 'tokens'), 'https://cloud.editorlm.com'),
            (AccountDeployment('credits-new-azure', 'abcdefghijklmnopqrst', 'https://test-account.editorlm.com', 'microcredits'), 'https://test-cloud.editorlm.com'),
        ]
        real_client = httpx.Client
        for deployment, expected in cases:
            with self.subTest(deployment=deployment.name):
                flow = EmailSignIn(MemoryStore(lambda: 100000), FakeProvider(), b'k' * 32, clock=lambda: 100000)
                gateway = SimpleNamespace(deployment=deployment, ledger_unit=deployment.ledger_unit)
                app = create_app(flow, deployment.web_origin, gateway)
                seen = []
                def controller(request):
                    seen.append(str(request.url))
                    self.assertEqual(request.headers['authorization'], 'Bearer synthetic-transfer-token')
                    return httpx.Response(200, json={'transfers': []})
                def isolated_client(**kwargs):
                    kwargs['transport'] = httpx.MockTransport(controller)
                    return real_client(**kwargs)
                client = TestClient(app, base_url=deployment.web_origin)
                with patch('transfer_routes.httpx.Client', side_effect=isolated_client):
                    response = client.post('/api/transfers/inbox', json={}, headers={'authorization': 'Bearer synthetic-transfer-token'})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(seen, [expected + '/api/editorlm/transfers/inbox'])


class TransferWebTests(unittest.TestCase):
    def setUp(self, store=None):
        self.context = SimpleNamespace(user_id=USER, access_token="private-token", csrf="csrf-fixture", locale="en", email="owner@example.invalid")
        self.signed_in = True
        self.admin = None  # None: not an administrator; False: administrator with MFA; True: MFA still required
        self.calls = []
        self.responses = {}
        self.transport_error = None
        self.store = FakeStore() if store is None else store
        sessions = SimpleNamespace(read=self.read_session, csrf_matches=lambda context, value: context.csrf == value)
        gateway = SimpleNamespace(admin_context=self.admin_context)
        self.app = FastAPI()
        self.app.add_middleware(SafeRequests, origin=ORIGIN)

        @self.app.exception_handler(BrowserFault)
        async def browser_fault(request, error):  # mirrors browser_routes for account/admin paths
            status = {"request_not_allowed": 403, "browser_auth_required": 401, "browser_sign_in_required": 401}.get(error.code, 410)
            return page("Account request rejected", error.code, status=status)

        @self.app.exception_handler(AccountFault)
        async def account_fault(request, error):  # mirrors admin_routes
            if error.code in {"admin_required", "admin_mfa_required"}:
                return page("Administrator access required", error.code, status=403)
            return page("Account action unavailable", error.code, status=503)

        register_transfer_routes(self.app, sessions, gateway, ORIGIN, page, store=self.store, controller_origin=CONTROLLER,
                                 transport=httpx.MockTransport(self.controller))
        self.client = TestClient(self.app, base_url=ORIGIN, follow_redirects=False)

    def read_session(self, _):
        if not self.signed_in:
            raise BrowserFault("browser_sign_in_required")
        return self.context

    def admin_context(self, token):
        self.assertEqual(token, "private-token")
        if self.admin is None:
            raise AccountFault("admin_required")
        return self.admin

    def controller(self, request):
        if self.transport_error is not None:
            raise self.transport_error
        self.assertEqual((request.url.scheme, request.url.host), ("https", "cloud.example.invalid"))
        self.assertTrue(request.url.path.startswith("/api/editorlm/transfers/"))
        self.assertEqual(request.headers["content-type"], "application/json")
        action = request.url.path.rsplit("/", 1)[-1]
        body = json.loads(request.content)
        self.calls.append((action, request.headers.get("authorization"), body))
        response = self.responses.get(action, (200, {"transfers": []}))
        if callable(response):
            response = response(body)
        status, value = response
        return httpx.Response(status, json=value) if isinstance(value, dict) else httpx.Response(status, content=value)

    def api(self, action, body=None, *, token="extension-token", headers=None, content=None):
        request_headers = {"Authorization": "Bearer " + token} if token is not None else {}
        request_headers.update(headers or {})
        if content is not None:
            return self.client.post("/api/transfers/" + action, content=content, headers={"Content-Type": "application/json", **request_headers})
        return self.client.post("/api/transfers/" + action, json=body if body is not None else {}, headers=request_headers)

    def post(self, path, data):
        return self.client.post(path, data=data, headers={"Origin": ORIGIN})

    # --- extension proxy ---------------------------------------------------

    def test_proxy_forwards_the_callers_bearer_and_body_and_returns_the_controller_result(self):
        self.responses["download"] = (200, {"transfer": row(), "downloadUrl": "https://editorlmtransfers.blob.core.windows.net/transfers/" + TRANSFER + "/project.zip?sp=r&sig=x", "downloadUrlExpiresAt": "2026-10-08T11:00:00Z"})
        response = self.api("download", {"id": TRANSFER})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["transfer"]["id"], TRANSFER)
        self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(self.calls, [("download", "Bearer extension-token", {"id": TRANSFER})])
        self.responses["accept"] = (409, {"error": "transfer_state_invalid"})
        self.assertEqual(self.api("accept", {"id": TRANSFER}).json(), {"error": "transfer_state_invalid"})
        self.assertEqual(self.api("accept", {"id": TRANSFER}).status_code, 409)
        self.assertEqual(self.api("limits").json(), {"transfers": []})
        self.assertEqual(set(EXTENSION_ACTIONS), {"create", "upload-link", "complete", "inbox", "outbox", "download", "accept", "cancel", "limits"})

    def test_proxy_rejects_browser_origins_unknown_actions_missing_bearer_and_bad_bodies(self):
        self.assertEqual(self.api("inbox", headers={"Origin": ORIGIN}).status_code, 403)
        for action in ("settings", "delete", "..", "inbox/extra"):
            with self.subTest(action=action):
                self.assertIn(self.api(action).status_code, (400, 404))
        self.assertEqual(self.api("inbox", token=None).status_code, 401)
        self.assertEqual(self.api("inbox", content=b"[]").status_code, 400)
        self.assertEqual(self.api("inbox", content=b"not json").status_code, 400)
        self.assertEqual(self.api("inbox", content=b"").status_code, 400)
        self.assertEqual(self.api("inbox", content=b'{"a":"' + b"x" * 4200 + b'"}').status_code, 400)
        self.assertEqual(self.client.post("/api/transfers/inbox", content=b"{}", headers={"Authorization": "Bearer t", "Content-Type": "text/plain"}).status_code, 400)
        self.assertEqual(self.calls, [])

    def test_create_delegates_identity_and_recipient_authorization_to_controller(self):
        body = {"projectName": "Test", "bytes": 100, "recipientEmail": "friend@example.invalid"}
        self.responses["create"] = (401, {"error": "authentication_required"})
        for email in ("friend@example.invalid", "unknown@example.invalid"):
            response = self.api("create", {**body, "recipientEmail": email}, token="arbitrary")
            self.assertEqual((response.status_code, response.json()), (401, {"error": "authentication_required"}))
        self.assertEqual(self.store.queries, [])
        self.responses["create"] = (404, {"error": "transfer_recipient_unknown"})
        self.assertEqual(self.api("create", body).status_code, 404)
        self.responses["create"] = (503, {"error": "transfer_recipient_check_unavailable"})
        self.assertEqual(self.api("create", body).status_code, 503)

    def test_full_unicode_transfer_list_fits_proxy_budget(self):
        rows = [row(id=format(i, "032x"), projectName="\u05d0" * 200, message="\u05d1" * 500,
                    recipientEmail="x" * 200 + "@example.invalid") for i in range(50)]
        self.responses["outbox"] = (200, {"transfers": rows})
        self.assertEqual(self.api("outbox").json(), {"transfers": rows})

    def test_transport_and_controller_failures_become_a_bounded_503(self):
        self.transport_error = httpx.ConnectError("unreachable")
        self.assertEqual((self.api("inbox").status_code, self.api("inbox").json()), (503, {"error": "account_service_unavailable"}))
        self.transport_error = None
        self.responses["inbox"] = (500, {"error": "workspace_service_unavailable"})
        self.assertEqual(self.api("inbox").json(), {"error": "account_service_unavailable"})
        self.responses["inbox"] = (503, {"error": "transfers_unavailable"})  # definitive: the feature is not activated
        self.assertEqual((self.api("inbox").status_code, self.api("inbox").json()), (503, {"error": "transfers_unavailable"}))
        self.responses["inbox"] = (200, b"<html>")
        self.assertEqual(self.api("inbox").status_code, 503)
        self.responses["inbox"] = (200, {"transfers": "x" * (512 * 1024 + 1)})
        self.assertEqual(self.api("inbox").status_code, 503)
        self.responses["inbox"] = (302, b"")
        self.assertEqual(self.api("inbox").status_code, 503)
        with self.assertRaises(AccountFault):
            controller_call(CONTROLLER, "inbox", "token", {}, transport=httpx.MockTransport(lambda _: httpx.Response(200, content=b"[]", headers={"content-type": "application/json"})))

    # --- account page --------------------------------------------------------

    def test_account_page_lists_inbox_and_outbox_with_cancel_only_for_open_transfers(self):
        self.responses["inbox"] = (200, {"transfers": [row(senderEmail="sender@example.invalid", message="Chapter two")]})
        self.responses["outbox"] = (200, {"transfers": [row(id=OTHER, projectName="<Archive>", recipientEmail="friend@example.invalid", status="awaiting_upload", bytes=3 * GIB),
                                                        row(id="c" * 32, recipientEmail="friend@example.invalid", status="accepted")]})
        response = self.client.get("/account/transfers")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([call[0] for call in self.calls], ["inbox", "outbox"])
        self.assertTrue(all(call[1] == "Bearer private-token" for call in self.calls))
        self.assertIn("sender@example.invalid", response.text)
        self.assertIn("friend@example.invalid", response.text)
        self.assertIn("&lt;Archive&gt;", response.text)
        self.assertNotIn("<Archive>", response.text)
        self.assertIn("150 MiB", response.text)
        self.assertIn("3 GiB", response.text)
        self.assertIn("Receiving happens inside your cloud environment", response.text)
        self.assertIn('href="/account/transfers" aria-current="page"', response.text)
        forms = re.findall(r'<form method="post" action="/account/transfers/cancel">(.*?)</form>', response.text)
        self.assertEqual(len(forms), 2)
        self.assertEqual(sorted(re.search(r'name="id" value="([a-f0-9]+)"', form)[1] for form in forms), [TRANSFER, OTHER])
        self.assertTrue(all('name="csrf" value="csrf-fixture"' in form for form in forms))
        self.assertIn("Ready to receive", response.text)
        self.assertIn("Received", response.text)
        self.assertNotIn("private-token", response.text)
        self.assertIn(SESSION_COOKIE, response.headers.get("set-cookie", ""))
        self.context.locale = "he"
        hebrew = self.client.get("/account/transfers")
        self.assertIn('dir="rtl"', hebrew.text)
        self.assertIn("העברות פרויקטים", hebrew.text)

    def test_account_page_requires_a_session_and_explains_an_unactivated_feature(self):
        self.signed_in = False
        self.assertEqual(self.client.get("/account/transfers").status_code, 401)
        self.assertEqual(self.calls, [])
        self.signed_in = True
        self.responses["inbox"] = (503, {"error": "transfers_unavailable"})
        response = self.client.get("/account/transfers")
        self.assertEqual(response.status_code, 503)
        self.assertIn("not enabled yet", response.text)
        self.responses["inbox"] = (403, {"error": "cloud_access_unavailable"})
        self.assertEqual(self.client.get("/account/transfers").status_code, 403)
        self.responses["inbox"] = (200, {"transfers": [["not", "a", "row"]]})
        self.assertEqual(self.client.get("/account/transfers").status_code, 503)
        self.transport_error = httpx.ConnectError("unreachable")
        self.assertEqual(self.client.get("/account/transfers").status_code, 503)

    def test_cancel_from_the_website_needs_csrf_and_a_well_formed_id(self):
        self.responses["cancel"] = (200, {"transfer": row(status="cancelled")})
        response = self.post("/account/transfers/cancel", {"csrf": "csrf-fixture", "id": TRANSFER})
        self.assertEqual((response.status_code, response.headers["location"]), (303, "/account/transfers"))
        self.assertEqual(self.calls, [("cancel", "Bearer private-token", {"id": TRANSFER})])
        self.assertEqual(self.post("/account/transfers/cancel", {"csrf": "wrong", "id": TRANSFER}).status_code, 403)
        self.assertEqual(self.post("/account/transfers/cancel", {"csrf": "csrf-fixture", "id": "../etc"}).status_code, 403)
        self.assertEqual(self.post("/account/transfers/cancel", {"csrf": "csrf-fixture", "id": TRANSFER, "owner": USER}).status_code, 403)
        self.assertEqual(self.client.post("/account/transfers/cancel", data={"csrf": "csrf-fixture", "id": TRANSFER}).status_code, 403)
        self.assertEqual(len(self.calls), 1)
        self.responses["cancel"] = (409, {"error": "transfer_state_invalid"})
        self.assertEqual(self.post("/account/transfers/cancel", {"csrf": "csrf-fixture", "id": TRANSFER}).status_code, 303)
        self.responses["cancel"] = (403, {"error": "transfer_forbidden"})
        self.assertEqual(self.post("/account/transfers/cancel", {"csrf": "csrf-fixture", "id": TRANSFER}).status_code, 404)

    # --- administrator settings ----------------------------------------------

    def test_admin_pages_require_an_administrator_with_mfa(self):
        self.responses["settings"] = (200, SETTINGS_PAGE)
        self.assertEqual(self.client.get("/admin/transfers").status_code, 403)
        self.assertEqual(self.post("/admin/transfers/preview", {"csrf": "csrf-fixture", "expiry_days": "7", "max_mib": "1024", "max_open": "5", "max_total_gib": "10", "reason": "x"}).status_code, 403)
        self.admin = True
        for path, data in [("/admin/transfers", None), ("/admin/transfers/preview", {"csrf": "csrf-fixture", "expiry_days": "7", "max_mib": "1024", "max_open": "5", "max_total_gib": "10", "reason": "x"}),
                           ("/admin/transfers/apply", {"csrf": "csrf-fixture", "expiry_days": "7", "max_mib": "1024", "max_open": "5", "max_total_gib": "10", "reason": "x", "confirmed": "yes"})]:
            with self.subTest(path=path):
                response = self.client.get(path) if data is None else self.post(path, data)
                self.assertEqual((response.status_code, response.headers["location"]), (303, "/admin/mfa"))
        self.assertEqual(self.calls, [])
        self.admin = False
        self.responses["settings"] = (403, {"error": "admin_mfa_required"})
        self.assertEqual(self.client.get("/admin/transfers").status_code, 403)

    def test_admin_page_shows_counters_current_limits_and_history(self):
        self.admin = False
        self.responses["settings"] = (200, SETTINGS_PAGE)
        response = self.client.get("/admin/transfers")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.calls, [("settings", "Bearer private-token", {})])
        self.assertIn('href="/admin/transfers" aria-current="page"', response.text)
        self.assertIn("1.5 GiB", response.text)
        self.assertIn('name="expiry_days" type="number" inputmode="numeric" min="1" max="60" value="14"', response.text)
        self.assertIn('name="max_mib" type="number" inputmode="numeric" min="100" max="10240" value="2048"', response.text)
        self.assertIn('name="max_open" type="number" inputmode="numeric" min="1" max="50" value="5"', response.text)
        self.assertIn('name="max_total_gib" type="number" inputmode="numeric" min="1" max="100" value="10"', response.text)
        self.assertIn("Initial pilot limits", response.text)
        self.assertIn('action="/admin/transfers/preview"', response.text)
        self.assertNotIn("private-token", response.text)

    def test_settings_change_is_previewed_then_applied_with_reason_and_range_checks(self):
        self.admin = False
        self.responses["settings"] = lambda body: (200, SETTINGS_PAGE) if not body else (200, {**SETTINGS_PAGE, "settings": {key: body[key] for key in DEFAULTS}, "previous": DEFAULTS})
        fields = {"csrf": "csrf-fixture", "expiry_days": "7", "max_mib": "1024", "max_open": "3", "max_total_gib": "20", "reason": "Pilot limits"}
        preview = self.post("/admin/transfers/preview", fields)
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(self.calls, [("settings", "Bearer private-token", {})])
        hidden = hidden_fields(preview)
        self.assertEqual(hidden, {**fields, "confirmed": "yes"})
        self.assertIn('action="/admin/transfers/apply"', preview.text)
        self.assertIn("Pilot limits", preview.text)
        self.assertIn("<dd dir=\"ltr\">14</dd>", preview.text)
        self.assertIn("<dd dir=\"ltr\">7</dd>", preview.text)
        applied = self.post("/admin/transfers/apply", hidden)
        self.assertEqual(applied.status_code, 200)
        self.assertEqual(self.calls[-1], ("settings", "Bearer private-token", {"expiryDays": 7, "maxBytes": 1024 * MIB, "maxOpenPerSender": 3, "maxTotalBytesPerAccount": 20 * GIB, "reason": "Pilot limits"}))
        self.assertIn("Settings applied", applied.text)
        self.assertIn("<dd dir=\"ltr\">1024</dd>", applied.text)
        # Out-of-range values never reach the controller as an update; the controller's own rejection is explained too.
        self.assertEqual(self.post("/admin/transfers/preview", {**fields, "expiry_days": "61"}).status_code, 400)
        self.assertEqual(self.post("/admin/transfers/preview", {**fields, "max_mib": "99"}).status_code, 400)
        self.assertEqual(self.post("/admin/transfers/preview", {**fields, "max_open": "abc"}).status_code, 400)
        self.assertEqual(self.post("/admin/transfers/preview", {**fields, "reason": " "}).status_code, 400)
        self.assertEqual([call[2] for call in self.calls if call[2]], [self.calls[1][2]])
        self.responses["settings"] = (400, {"error": "transfer_settings_invalid", "ranges": RANGES})
        rejected = self.post("/admin/transfers/apply", hidden)
        self.assertEqual(rejected.status_code, 400)
        self.assertIn("outside the allowed range", rejected.text)
        self.assertEqual(self.post("/admin/transfers/apply", {**hidden, "confirmed": "no"}).status_code, 403)
        self.assertEqual(self.post("/admin/transfers/apply", {**hidden, "csrf": "wrong"}).status_code, 403)
        self.assertEqual(self.post("/admin/transfers/apply", {key: value for key, value in hidden.items() if key != "confirmed"}).status_code, 403)

    def test_navigation_links_include_project_transfers(self):
        self.assertIn(("/account/transfers", "Project transfers", "העברות פרויקטים"), ACCOUNT_LINKS)
        self.assertIn(("/admin/transfers", "Project transfers", "העברות פרויקטים"), ADMIN_LINKS)
        self.assertIn('href="/account/transfers"', self.client.get("/account/transfers").text)
        self.admin = False
        self.responses["settings"] = (200, SETTINGS_PAGE)
        self.assertIn('href="/admin/transfers"', self.client.get("/admin/transfers").text)


if __name__ == "__main__":
    unittest.main()
