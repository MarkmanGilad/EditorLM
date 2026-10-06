import re
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor

from auth_provider import pkce_challenge
import test_desktop_signin as desktop_fixture


class WorkspaceTests(unittest.TestCase):
    setUp = desktop_fixture.DesktopTests.setUp
    tearDown = desktop_fixture.DesktopTests.tearDown
    signed_browser = desktop_fixture.DesktopTests.signed_browser

    def start_workspace(self, **extra):
        return self.client.post("/api/workspace/start", json={"state": self.state,
            "challenge": pkce_challenge(self.verifier), "locale": "en", **extra})

    def poll(self, **extra):
        return self.client.post("/api/workspace/poll", json={"state": self.state, "verifier": self.verifier, **extra})

    def bind_workspace(self):
        self.signed_browser()
        result = self.start_workspace()
        self.assertEqual(result.status_code, 200)
        self.assertNotIn(self.verifier, result.text)
        self.client.get(result.json()["url"])
        return self.client.get("/auth/connect/view")

    def approve_workspace(self):
        page = self.bind_workspace()
        self.assertIn("Browser workspace: " + self.state[:8].upper(), page.text)
        csrf = re.search('name="csrf" value="([^"]+)"', page.text)[1]
        response = self.client.post("/auth/connect/confirm", headers={"origin": self.origin}, data={"csrf": csrf})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/auth/workspace/complete")
        self.assertNotIn("refresh", self.client.get(response.headers["location"]).text.lower())

    def test_approval_and_pkce_required_single_redemption_under_race(self):
        self.start_workspace()
        self.assertEqual(self.poll().status_code, 202)
        self.assertEqual(self.poll(verifier=secrets.token_urlsafe(48)).status_code, 410)
        self.assertEqual(self.provider.issued, 0)
        # Use a fresh state for the browser approval.
        self.state = secrets.token_hex(32)
        self.approve_workspace()
        self.assertEqual(self.poll(verifier=secrets.token_urlsafe(48)).status_code, 410)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.poll(), range(2)))
        self.assertEqual(sorted(r.status_code for r in results), [200, 410])
        result = next(r for r in results if r.status_code == 200)
        self.assertEqual(result.headers["cache-control"], "no-store")
        self.assertNotEqual(result.json()["refreshToken"], "original-browser-refresh")
        self.assertEqual(result.json()["refreshKind"], "account-oauth")
        self.assertEqual(self.provider.issued, 1)

    def test_no_redirects_and_native_flow_cannot_be_polled(self):
        self.assertEqual(self.start_workspace(callback_uri="https://attacker.invalid").status_code, 400)
        self.assertEqual(desktop_fixture.DesktopTests.start(self).status_code, 200)
        self.assertEqual(self.poll().status_code, 410)
        self.assertEqual(self.provider.issued, 0)

    def test_cross_flow_and_expiry(self):
        self.approve_workspace()
        self.assertEqual(self.client.post("/api/desktop/redeem", json={"state": self.state,
            "verifier": self.verifier, "code": secrets.token_urlsafe(32)}).status_code, 410)
        self.assertEqual(self.poll(state=secrets.token_hex(32)).status_code, 410)
        self.now += 901
        self.assertEqual(self.poll().status_code, 410)
        self.assertEqual(self.provider.issued, 0)

    def test_failed_issue_is_not_replayed(self):
        self.approve_workspace()
        self.provider.fail_issue = "authentication_unavailable"
        self.assertGreaterEqual(self.poll().status_code, 400)
        self.provider.fail_issue = None
        self.assertEqual(self.poll().status_code, 410)

    def test_csrf_and_policy_still_enforced(self):
        self.bind_workspace()
        self.assertEqual(self.client.post("/auth/connect/confirm", data={"csrf": "bad"}).status_code, 403)
        self.assertEqual(self.poll().status_code, 202)
        self.policy["web_trial_mode"] = False
        self.state = secrets.token_hex(32)
        self.assertEqual(self.start_workspace().status_code, 503)


if __name__ == "__main__":
    unittest.main()
