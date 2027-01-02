import re
import secrets
import unittest
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from auth_provider import pkce_challenge
from email_signin import EmailSignIn
from test_auth import MemoryStore, FakeProvider
from web_app import create_app


class WebTests(unittest.TestCase):
    def setUp(self):
        self.origin = "https://app.editorlm.com"
        self.provider = FakeProvider()
        self.service = EmailSignIn(MemoryStore(lambda: 100000), self.provider, secrets.token_bytes(32), clock=lambda: 100000)
        self.client = TestClient(create_app(self.service, self.origin), base_url=self.origin, follow_redirects=False)
        self.client.__enter__()
        self.state, self.verifier = secrets.token_hex(32), secrets.token_urlsafe(48)

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def start(self, locale="en", email="owner@example.invalid"):
        response = self.client.post("/api/sign-in/start", json={"email": email, "state": self.state,
                                    "challenge": pkce_challenge(self.verifier), "locale": locale})
        self.assertEqual(response.status_code, 200)

    def test_clean_completion_and_desktop_exchange(self):
        self.start()
        response = self.client.get("/auth/complete", params={"state": self.state, "code": "test-provider-code"})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/auth/complete/view")
        cookie = response.headers["set-cookie"]
        for flag in ("Secure", "HttpOnly", "SameSite=lax", "Max-Age=300"):
            self.assertIn(flag, cookie)
        view = self.client.get(response.headers["location"])
        self.assertEqual(view.status_code, 200)
        self.assertNotIn("signed in", view.text)
        self.assertNotIn("test-provider-code", view.text)
        csrf = re.search('name="csrf" value="([^"]+)"', view.text)[1]
        opened = self.client.post("/auth/complete/open", data={"csrf": csrf}, headers={"origin": self.origin})
        self.assertEqual(opened.status_code, 303)
        params = parse_qs(urlsplit(opened.headers["location"]).query)
        result = self.client.post("/api/sign-in/redeem", json={"state": self.state, "code": params["code"][0], "verifier": self.verifier})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["accessToken"], "opaque-access")
        self.assertIn("signed in", self.client.get("/auth/complete/view").text)

    def test_hebrew_request_completion_is_english_and_concise(self):
        self.start("he")
        self.client.get("/auth/complete", params={"state": self.state, "code": "test-provider-code"})
        view = self.client.get("/auth/complete/view")
        self.assertIn('lang="en" dir="ltr"', view.text)
        self.assertIn("Click to complete sign-in", view.text)
        self.assertEqual(view.text.count("<button"), 1)

    def test_desktop_handoff_has_localized_next_step_without_premature_success(self):
        for locale in ("en", "he"):
            with self.subTest(locale=locale):
                self.state = secrets.token_hex(32)
                self.start(locale, email=f"owner-{locale}@example.invalid")
                self.client.get("/auth/complete", params={"state": self.state, "code": "test-provider-code"})
                view = self.client.get("/auth/complete/view")
                self.assertIn('src="/assets/desktop-handoff.js" defer', view.text)
                self.assertIn('method="post" action="/auth/complete/open"', view.text)
                self.assertIn('data-next-title="' + "Continue setup in VS Code", view.text)
                self.assertIn("Try completing sign-in again", view.text)
                self.assertNotIn("Youâ€™re signed in", view.text)
                self.assertNotIn("×”×ª×—×‘×¨×ª ×‘×”×¦×œ×—×”", view.text)
                self.assertNotIn("test-provider-code", view.text)
                self.assertIn("script-src 'self'", view.headers["content-security-policy"])
        script = self.client.get("/assets/desktop-handoff.js")
        self.assertEqual(script.status_code, 200)
        self.assertIn("application/javascript", script.headers["content-type"])
        self.assertEqual(script.headers["cache-control"], "no-store")

    def test_desktop_callback_returns_to_the_originating_window(self):
        callback = "vscode://editorlm.editorlm/auth-callback?windowId=7"
        response = self.client.post("/api/sign-in/start", json={"email": "owner@example.invalid", "state": self.state,
            "challenge": pkce_challenge(self.verifier), "callback_uri": callback})
        self.assertEqual(response.status_code, 200)
        self.client.get("/auth/complete", params={"state": self.state, "code": "test-provider-code"})
        view = self.client.get("/auth/complete/view")
        csrf = re.search('name="csrf" value="([^"]+)"', view.text)[1]
        opened = self.client.post("/auth/complete/open", data={"csrf": csrf}, headers={"origin": self.origin})
        self.assertEqual(opened.status_code, 303)
        self.assertTrue(opened.headers["location"].startswith(callback + "&state="))
        params = parse_qs(urlsplit(opened.headers["location"]).query)
        self.assertEqual(params["windowId"], ["7"])
        self.assertEqual(self.client.post("/api/sign-in/redeem", json={"state": self.state,
            "code": params["code"][0], "verifier": self.verifier}).status_code, 200)

    def test_window_routing_cannot_become_an_open_redirect(self):
        base = "vscode://editorlm.editorlm/auth-callback"
        for callback in ["https://attacker.invalid", "vscode://other.extension/auth-callback?windowId=7",
                         base, base + "?windowId=0", base + "?windowId=2147483648", base + "?windowId=07",
                         base + "?windowId=7&windowId=8", base + "?windowId=7#fragment", base + "?windowId=7&next=evil", 7]:
            with self.subTest(callback=callback):
                response = self.client.post("/api/sign-in/start", json={"email": "owner@example.invalid", "state": self.state,
                    "challenge": pkce_challenge(self.verifier), "callback_uri": callback})
                self.assertEqual(response.status_code, 400)
        self.assertEqual(self.provider.sent, [])

    def test_error_responses_never_echo_credentials_or_enable_cross_origin_posts(self):
        response = self.client.post("/api/sign-in/redeem", json={"state": "secret-to-not-echo", "code": "private-code", "verifier": "private-verifier"})
        self.assertEqual(response.status_code, 400)
        self.assertNotIn("private", response.text)
        self.assertNotIn("secret-to-not-echo", response.text)
        rejected = self.client.post("/api/sign-in/start", json={}, headers={"origin": "https://attacker.invalid"})
        self.assertEqual(rejected.status_code, 403)
        self.assertEqual(self.client.post("/auth/complete/open", data={"csrf": "unknown"}).status_code, 403)

    def test_cloud_and_desktop_landing_preserves_original_account_routes(self):
        from landing_routes import DOWNLOAD_PLATFORMS
        app_home = self.client.get("/")
        self.assertEqual(app_home.status_code, 308)
        self.assertEqual(app_home.headers["location"], "https://editorlm.com/")
        landing = self.client.get("https://editorlm.com/")
        self.assertEqual(landing.status_code, 200)
        self.assertIn('<html lang="en" dir="ltr">', landing.text)
        self.assertIn('class="logo-mark"', landing.text)
        self.assertNotIn("{{logo}}", landing.text)
        self.assertIn('href="https://account.editorlm.com/download?platform=windows"', landing.text)
        self.assertNotIn("#download", landing.text)
        self.assertIn('aria-label="Download for Windows (x64)"', landing.text)
        self.assertIn('href="https://account.editorlm.com/download?platform=macos"', landing.text)
        self.assertIn('aria-label="Download for Mac (Apple Silicon)"', landing.text)
        self.assertNotIn('href="https://account.editorlm.com/cloud"', landing.text)
        self.assertIn('type="button" disabled>EditorLM Cloud</button>', landing.text)
        self.assertIn('type="button" disabled>New cloud sign-ups paused</button>', landing.text)
        self.assertIn("personal cloud workspace on Azure", landing.text)
        self.assertIn('href="https://app.editorlm.com/sign-in?destination=account"', landing.text)
        self.assertIn('href="https://app.editorlm.com/account"', landing.text)
        self.assertIn('href="https://account.editorlm.com/account">Sign in</a>', landing.text)
        self.assertIn('href="https://account.editorlm.com/account">My desktop account</a>', landing.text)
        self.assertIn('href="https://account.editorlm.com/register">Start free desktop trial</a>', landing.text)
        self.assertIn('href="https://app.editorlm.com/account">Original cloud account</a>', landing.text)
        for kind in ("terms", "privacy"):
            self.assertIn(f'href="https://account.editorlm.com/legal/desktop-trial-{kind}-2026-12-04-v1"', landing.text)
            self.assertNotIn(f'href="/legal/trial-{kind}-2026-10-03-v1"', landing.text)
        public_site = self.client.get("https://editorlm.com/")
        self.assertEqual(public_site.status_code, 200)
        self.assertIn('href="https://app.editorlm.com/sign-in?destination=account"', public_site.text)
        self.assertNotIn('href="/sign-in?destination=account"', public_site.text)
        self.assertNotIn("style=", landing.text)
        script = '<script defer src="/assets/landing-language.js"></script>'
        self.assertEqual(landing.text.count(script), 1)
        self.assertNotIn("<script", landing.text.replace(script, "").lower())
        self.assertIn("script-src 'self';", landing.headers["content-security-policy"])
        self.assertIn("default-src 'none'", landing.headers["content-security-policy"])
        self.assertEqual(self.client.get("/he").status_code, 404)
        self.assertEqual(self.client.get("/assets/landing.css").headers["content-type"], "text/css; charset=utf-8")
        self.assertIn("img-src 'self' data:", landing.headers["content-security-policy"])
        for image in ("app-screenshot.webp", "app-screenshot-small.webp"):
            self.assertIn(f'/assets/{image}', landing.text)
            response = self.client.get("https://editorlm.com/assets/" + image)
            self.assertEqual((response.status_code, response.headers["content-type"]), (200, "image/webp"))
            self.assertEqual(response.content[8:12], b"WEBP")
        self.assertIn('href="https://app.editorlm.com/cloud">Existing cloud accounts</a>', landing.text)
        self.assertNotIn("Access is currently limited to approved accounts.", landing.text)
        self.assertNotIn("See how it works", landing.text)
        self.assertNotIn("stays in your folder", landing.text)
        downloads = "https://account.editorlm.com/download"
        for origin in ("https://editorlm.com", self.origin):
            for platform in DOWNLOAD_PLATFORMS:
                destination = f"{downloads}?platform={platform}"
                self.assertIn(f'href="{destination}"', landing.text)
                response = self.client.get(origin + "/download", params={"platform": platform, "next": "https://example.invalid"})
                self.assertEqual((response.status_code, response.headers["location"]), (303, destination))
                self.assertEqual(response.headers["cache-control"], "no-store")
                self.assertNotIn("set-cookie", response.headers)
            chooser = self.client.get(origin + "/download")
            self.assertEqual((chooser.status_code, chooser.headers["location"]), (303, downloads))
        for query in ("platform=linux", "platform=", "platform=macos&platform=windows"):
            invalid = self.client.get("https://editorlm.com/download?" + query)
            self.assertEqual(invalid.status_code, 400)
            self.assertIn(f'href="{downloads}">View available installers', invalid.text)
        self.assertEqual(self.client.get("https://editorlm.com/assets/account.css").status_code, 200)
        self.assertEqual(self.client.get("/account").status_code, 401)
        self.start("he")
        self.client.get("/auth/complete", params={"state": self.state, "code": "test-provider-code"})
        view = self.client.get("/auth/complete/view")
        self.assertIn('<header class="site-header"><a class="logo" href="/"', view.text)

    def test_landing_domain_keeps_sign_in_and_admin_on_account_origin(self):
        for path in ("/sign-in?locale=he", "/account", "/admin/users", "/auth/website"):
            response = self.client.get("https://editorlm.com" + path)
            self.assertEqual(response.status_code, 307)
            self.assertEqual(response.headers["location"], self.origin + path)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertNotIn("set-cookie", response.headers)
        blocked = self.client.post("https://editorlm.com/auth/website/send", data={"email": "owner@example.invalid"})
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(self.provider.sent, [])
        self.assertEqual(self.client.get("/account").status_code, 401)
        self.assertEqual(self.client.get("https://editorlm.com/assets/landing.css").status_code, 200)

    def test_body_limit_and_security_headers(self):
        response = self.client.post("/api/sign-in/start", content="x" * 8193)
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.headers["referrer-policy"], "strict-origin")
        self.assertIn("frame-ancestors 'none'", response.headers["content-security-policy"])

    def test_completion_form_preserves_origin_without_accepting_opaque_or_foreign_origins(self):
        self.start()
        self.client.get("/auth/complete", params={"state": self.state, "code": "test-provider-code"})
        view = self.client.get("/auth/complete/view")
        # A real Chromium form POST under no-referrer sends Origin: null.
        # Keep origin-only referrers, never full callback URLs, and do NOT fix
        # that browser failure by accepting null/missing/cross-origin requests.
        self.assertEqual(view.headers["referrer-policy"], "strict-origin")
        csrf = re.search('name="csrf" value="([^"]+)"', view.text)[1]
        for origin in (None, "null", "https://attacker.invalid", "http://app.editorlm.com"):
            with self.subTest(origin=origin):
                headers = {} if origin is None else {"origin": origin}
                rejected = self.client.post("/auth/complete/open", data={"csrf": csrf}, headers=headers)
                self.assertEqual(rejected.status_code, 403)
        # Rejected submissions have not consumed the valid flow.
        opened = self.client.post("/auth/complete/open", data={"csrf": csrf}, headers={"origin": self.origin})
        self.assertEqual(opened.status_code, 303)
        self.assertTrue(opened.headers["location"].startswith("vscode://editorlm.editorlm/auth-callback?"))

    def test_duplicate_or_unsolicited_callback_shows_recovery_not_success(self):
        response = self.client.get("/auth/complete?state=a&state=b&code=private-code")
        self.assertEqual(response.status_code, 410)
        self.assertNotIn("private-code", response.text)
        self.assertIn("Request a new email", response.text)
        self.assertEqual(self.client.get("/auth/complete/view").status_code, 410)

    def test_resend_response_explains_cooldown_instead_of_claiming_email_was_sent(self):
        self.start()
        response = self.client.post("/api/sign-in/start", json={"email": "owner@example.invalid", "state": secrets.token_hex(32),
                                    "challenge": pkce_challenge(self.verifier)})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["retry-after"], "60")
        self.assertNotIn("email_requested", response.text)


if __name__ == "__main__":
    unittest.main()
