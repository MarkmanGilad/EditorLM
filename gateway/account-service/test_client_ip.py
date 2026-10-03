"""Deployment-selected client IP trust and shared HTTP rate-limit boundaries."""
import base64
import json
import re
import secrets
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.requests import Request

from email_signin import EmailSignIn, SignInFault
from test_auth import MemoryStore
from test_website_signin import LEGAL, Trials, WebsiteProvider
from website_configuration import website_configuration
from website_routes import source_address
from website_signin import WebsiteSignIn
from web_app import create_app


class ClientIPTests(unittest.TestCase):
    def request(self, values=(), xff="1.1.1.1", peer="10.1.2.3"):
        return Request({"type": "http", "client": (peer, 42), "headers":
                        [(b"cf-connecting-ip", v.encode()) for v in values]
                        + [(b"x-forwarded-for", xff.encode())]})

    def test_render_header_is_opt_in_and_untrusted_in_default_mode(self):
        request = self.request(("8.8.8.8",))
        self.assertEqual(source_address(request), "10.1.2.3")
        self.assertEqual(source_address(request, mode="render-edge"), "8.8.8.8")
        for xff in ("1.1.1.1", "spoof, 127.0.0.1", ""):
            self.assertEqual(source_address(self.request(("8.8.8.8",), xff), mode="render-edge"), "8.8.8.8")
        self.assertEqual(source_address(self.request(("::ffff:8.8.8.8",)), mode="render-edge"), "8.8.8.8")
        self.assertEqual(source_address(self.request(("2606:4700:4700::1111",)), mode="render-edge"),
                         "2606:4700:4700::1111")

    def test_missing_duplicate_nonpublic_and_invalid_edge_headers_fail_closed(self):
        for values in ((), ("8.8.8.8", "8.8.8.8"), ("8.8.8.8, 9.9.9.9",), ("",),
                       ("bad",), ("127.0.0.1",), ("10.0.0.1",), ("::1",), ("::ffff:127.0.0.1",),
                       ("2606:4700:4700::1111%eth0",), ("224.0.0.1",), (" 8.8.8.8",)):
            with self.subTest(values=values), self.assertRaises(SignInFault):
                source_address(self.request(values), mode="render-edge")

    def test_render_mode_requires_explicit_public_render_deployment_and_no_cidr_mix(self):
        env = {"EDITORLM_TRIAL_ACTIVE_KEY": "v1",
               "EDITORLM_TRIAL_IDENTITY_KEYS": json.dumps({"v1": base64.b64encode(b"x" * 32).decode()}),
               "EDITORLM_TRIAL_LEGAL_DOCUMENTS": json.dumps(LEGAL)}
        self.assertEqual(website_configuration(env)[1]["client_ip_mode"], "proxy-chain")
        selected = {**env, "EDITORLM_ACCOUNT_CLIENT_IP_MODE": "render-edge", "RENDER": "true",
                    "RENDER_SERVICE_TYPE": "web"}
        self.assertEqual(website_configuration(selected)[1]["client_ip_mode"], "render-edge")
        for change in ({"RENDER": "false"}, {"RENDER_SERVICE_TYPE": "pserv"},
                       {"EDITORLM_ACCOUNT_TRUSTED_PROXIES": "10.0.0.0/8"},
                       {"EDITORLM_ACCOUNT_CLIENT_IP_MODE": "typo"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                website_configuration({**selected, **change})

    def client(self):
        self.provider = WebsiteProvider()
        flow = EmailSignIn(MemoryStore(lambda: 100000), self.provider, b"r" * 32, clock=lambda: 100000)
        return TestClient(create_app(flow, "https://app.editorlm.com", trials=Trials(), website_options={
            "site_key": "0xValidSiteKey", "legal": LEGAL, "client_ip_mode": "render-edge"}),
            base_url="https://app.editorlm.com", follow_redirects=False, client=("10.1.2.3", 42))

    def test_desktop_sources_behind_one_proxy_have_separate_buckets_and_xff_cannot_rotate_them(self):
        with patch.object(WebsiteSignIn, "policy", return_value={"web_trial_mode": True}), self.client() as client:
            def start(ip, xff):
                return client.post("/api/desktop/start", headers={"cf-connecting-ip": ip, "x-forwarded-for": xff},
                    json={"state": secrets.token_hex(32), "challenge": "a" * 43,
                          "callback_uri": "vscode://editorlm.editorlm/auth-callback?windowId=7"})
            for i in range(30):
                self.assertEqual(start("8.8.8.8", f"198.51.100.{i + 1}").status_code, 200)
            self.assertEqual(start("::ffff:8.8.8.8", "9.9.9.9").status_code, 429)
            self.assertEqual(start("9.9.9.9", "8.8.8.8").status_code, 200)

    def test_website_source_limit_uses_same_edge_policy_before_sending_email(self):
        policy = {"web_trial_mode": True, "send_allowed": True, "create_user": True, "registration_open": True}
        with patch.object(WebsiteSignIn, "policy", return_value=policy), self.client() as client:
            def send(i, source):
                self.assertEqual(client.get("/sign-in").status_code, 303)
                form = client.get("/auth/website")
                csrf = re.search('name="csrf" value="([^"]+)"', form.text)[1]
                return client.post("/auth/website/send", headers={"origin": "https://app.editorlm.com",
                    "cf-connecting-ip": source, "x-forwarded-for": f"198.51.100.{i + 1}"},
                    data={"csrf": csrf, "email": f"fixture{i}@example.invalid", "group": "",
                          "cf-turnstile-response": secrets.token_urlsafe(48)})
            for i in range(20):
                self.assertEqual(send(i, "8.8.8.8").status_code, 303)
            self.assertEqual(send(20, "8.8.8.8").status_code, 429)
            self.assertEqual(send(21, "9.9.9.9").status_code, 303)
            self.assertEqual(len(self.provider.sent), 21)

    def test_missing_edge_header_rejects_before_desktop_policy_or_email_provider(self):
        with patch.object(WebsiteSignIn, "policy") as policy, self.client() as client:
            response = client.post("/api/desktop/start", json={"state": "a" * 64, "challenge": "b" * 43,
                "callback_uri": "vscode://editorlm.editorlm/auth-callback?windowId=7"})
            self.assertEqual(response.status_code, 400)
            policy.assert_not_called()
            self.assertEqual(self.provider.sent, [])


if __name__ == "__main__":
    unittest.main()
