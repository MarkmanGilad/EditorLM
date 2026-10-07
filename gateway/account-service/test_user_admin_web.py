"""HTTP boundary tests for the read-only administrator user dashboard."""
import json
import unittest
from urllib.parse import parse_qs, urlsplit

import httpx

from account_gateway import AccountFault, AccountGateway
import test_admin_web
from test_browser import USER, OTHER

SUMMARY = {"registered": 12, "registered_7d": 3, "trial_started": 9, "used_once": 6, "active_7d": 4, "trials_ending_7d": 2,
           "pending_requests": 1, "month_tokens": 1234567, "month_cost_microusd": 160494,
           "month_start": "2026-09-30T21:00:00+00:00", "as_of": "2026-10-03T10:00:00+00:00"}


def account_row(**values):
    row = {"id": OTHER, "email": "trial@example.invalid", "status": "active", "created_at": "2026-10-01T08:00:00+00:00",
           "administrator": False, "available_tokens": 150000, "used_tokens": 1850000, "reserved_tokens": 0,
           "plan_name": "Medical trial", "plan_kind": "trial", "track_id": USER, "track_name": "Lawyers",
           "plan_ends_at": "2026-10-06T08:00:00+00:00", "plan_status": "active", "used_7d": 400000,
           "cost_microusd": 240512, "last_used_at": "2026-10-03T07:00:00+00:00", "pending_request": True}
    row.update(values)
    return row


class UserAdminTests(unittest.TestCase):
    post = test_admin_web.AdminWebTests.post
    elevate = test_admin_web.AdminWebTests.elevate

    def setUp(self):
        self.rows = [account_row()]
        self.total = 1
        self.summary = dict(SUMMARY)
        self.catalog = {"tracks": [{"id": USER, "name": "Lawyers", "is_public": True, "active": True, "revision": 1}],
                        "plans": [], "capability_ids": [], "account": None, "history": [],
                        "default_trial_plan_id": None, "legacy_fallback_enabled": False}
        test_admin_web.AdminWebTests.setUp(self)

    def rpc(self, request):
        name = request.url.path.rsplit("/", 1)[-1]
        if name not in {"admin_list_editorlm_accounts", "admin_get_editorlm_user_summary", "admin_get_editorlm_plans"}:
            return test_admin_web.AdminWebTests.rpc(self, request)
        args, token = json.loads(request.content), request.headers["authorization"]
        self.calls.append((name, args, token))
        if not self.admin or token != "Bearer mfa-access":
            return httpx.Response(400, json={"message": "admin_mfa_required"})
        if name in self.faults:
            return httpx.Response(400, json={"message": self.faults[name]})
        if name == "admin_get_editorlm_plans":
            return httpx.Response(200, json=self.catalog)
        if name == "admin_get_editorlm_user_summary":
            return httpx.Response(200, json=self.summary)
        return httpx.Response(200, json={"total": self.total, "offset": args["p_offset"], "limit": args["p_limit"],
                                         "as_of": "2026-10-03T10:00:00+00:00", "rows": self.rows})

    def listed(self):
        return [args for name, args, _ in self.calls if name == "admin_list_editorlm_accounts"]

    def test_dashboard_requires_admin_mfa_before_any_user_data(self):
        self.assertEqual(self.client.get("/admin/users").status_code, 403)
        self.admin = True
        self.assertEqual(self.client.get("/admin/users").headers["location"], "/admin/mfa")
        self.assertEqual(self.listed(), [])
        self.elevate()
        self.faults["admin_list_editorlm_accounts"] = "admin_mfa_required"
        self.assertEqual(self.client.get("/admin/users").status_code, 403)

    def test_dashboard_lists_users_with_counters_links_and_escaping(self):
        self.elevate()
        self.rows = [account_row(email='<img src=x onerror="alert(1)">'), account_row(id=USER, email="admin@example.invalid", administrator=True,
                     pending_request=False, plan_name=None, plan_kind=None, track_id=None, track_name=None, plan_ends_at=None, plan_status=None,
                     last_used_at=None, used_7d=0, cost_microusd=0, available_tokens=-5)]
        self.total = 2
        page = self.client.get("/admin/users")
        self.assertEqual(page.status_code, 200)
        self.assertEqual(page.headers["cache-control"], "no-store")
        self.assertIn('<main class="wide">', page.text)
        self.assertIn("&lt;img", page.text)
        self.assertNotIn("<img src=x", page.text)
        self.assertIn('href="/admin/plans?account=' + OTHER + '"', page.text)
        self.assertIn("1,234,567", page.text)
        self.assertIn("$0.16", page.text)
        self.assertIn("$0.24", page.text)
        self.assertIn("150,000", page.text)
        self.assertIn("-5", page.text)
        self.assertIn("Lawyers / Medical trial", page.text)
        self.assertIn('class="tag warn">request', page.text)
        self.assertIn('class="tag">admin', page.text)
        self.assertIn("2026-10-03 07:00:00 UTC", page.text)
        self.assertIn("Last used includes authenticated", page.text)
        self.assertNotIn("skill use is not recorded", page.text)
        self.assertIn("Showing 1–2 of 2", page.text)
        self.assertNotIn("Next page", page.text)
        self.assertEqual(self.listed()[-1], {"p_filter": "all", "p_threshold": None, "p_days": None, "p_track_id": None, "p_search": None,
                                             "p_include_deleted": False, "p_sort": "created", "p_offset": 0, "p_limit": 50})
        self.assertIn('href="/admin/users"', self.client.get("/admin").text)

    def test_filters_defaults_search_and_pages_are_sent_exactly(self):
        self.elevate()
        self.client.get("/admin/users?filter=low_balance&threshold=&days=&track=&q=&sort=available")
        self.assertEqual(self.listed()[-1]["p_threshold"], 200000)
        self.assertIsNone(self.listed()[-1]["p_days"])
        self.client.get("/admin/users?filter=trial_ending&threshold=500&days=")
        self.assertEqual((self.listed()[-1]["p_days"], self.listed()[-1]["p_threshold"]), (7, None))
        self.client.get("/admin/users?filter=inactive&days=30")
        self.assertEqual(self.listed()[-1]["p_days"], 30)
        self.client.get(f"/admin/users?track={USER}&q=+%40firm.example+&deleted=1&sort=used&page=3")
        last = self.listed()[-1]
        self.assertEqual((last["p_track_id"], last["p_search"], last["p_include_deleted"], last["p_sort"], last["p_offset"]),
                         (USER, "@firm.example", True, "used", 100))
        self.total = 200
        self.rows = [account_row()] * 50
        page = self.client.get("/admin/users?filter=never_used&page=2")
        self.assertIn("Showing 51–100 of 200", page.text)
        links = {label: href for href, label in [(part.split('"')[1], part.split(">")[1].split("<")[0])
                 for part in page.text.split('<a href=')[1:]] if label in {"Previous page", "Next page"}}
        self.assertEqual(parse_qs(urlsplit(links["Next page"].replace("&amp;", "&")).query), {"filter": ["never_used"], "sort": ["created"], "page": ["3"]})
        self.assertEqual(parse_qs(urlsplit(links["Previous page"].replace("&amp;", "&")).query), {"filter": ["never_used"], "sort": ["created"]})
        self.rows, self.total = [], 1
        empty = self.client.get("/admin/users?page=2")
        self.assertEqual(empty.status_code, 200)
        self.assertIn("Total: 1", empty.text)
        self.assertNotIn("Showing 51", empty.text)

    def test_invalid_or_duplicate_parameters_are_rejected_without_a_query(self):
        self.elevate()
        for query in ("filter=everything", "sort=email", "page=0", "page=x", "threshold=-1&filter=low_balance", "days=0&filter=inactive",
                      "track=not-a-uuid", "deleted=yes", "filter=all&filter=pending", "extra=1", "q=" + "a" * 321):
            self.assertIn(self.client.get("/admin/users?" + query).status_code, {400, 403}, query)
        self.assertEqual(self.listed(), [])

    def test_hebrew_dashboard_is_rtl_and_keeps_numbers_left_to_right(self):
        self.elevate()
        self.client.get("/account?lang=he")
        page = self.client.get("/admin/users")
        if 'lang="he"' in page.text:
            self.assertIn('dir="rtl"', page.text)
            self.assertIn("כל המשתמשים", page.text)
        self.assertIn('class="num" dir="ltr"', page.text)

    def test_gateway_rejects_inconsistent_rows_and_bad_arguments(self):
        def gateway(result):
            return AccountGateway("https://kggaqypblwbpttlovtns.supabase.co/rest/v1", "sb_publishable_fixture",
                                  transport=httpx.MockTransport(lambda request: httpx.Response(200, json=result)))
        page = {"total": 1, "offset": 0, "limit": 50, "rows": [account_row()]}
        self.assertEqual(gateway(page).admin_users("mfa-access")["rows"][0]["plan"]["track_name"], "Lawyers")
        self.assertEqual(gateway({**page, "offset": 50, "rows": []}).admin_users("mfa-access", offset=50)["rows"], [])
        for broken in ({**page, "total": 0}, {**page, "offset": 5}, {**page, "rows": [account_row(status="unknown")]},
                       {**page, "rows": [account_row(used_tokens=-1)]}, {**page, "rows": [account_row(plan_status="other")]},
                       {**page, "rows": [account_row(administrator="yes")]}):
            with self.assertRaises(AccountFault):
                gateway(broken).admin_users("mfa-access")
        for arguments in ({"filter": "low_balance"}, {"filter": "inactive"}, {"filter": "all", "days": 3}, {"sort": "email"},
                          {"limit": 101}, {"offset": -1}, {"search": " "}):
            with self.assertRaises(AccountFault):
                gateway(page).admin_users("mfa-access", **arguments)
        with self.assertRaises(AccountFault):
            gateway({**SUMMARY, "registered": -1}).admin_user_summary("mfa-access")



class AdminBrowserLinkTests(unittest.TestCase):
    def test_administrator_browser_link_lands_on_user_dashboard_and_account_link_is_unchanged(self):
        import secrets
        from urllib.parse import parse_qs as query
        from auth_provider import pkce_challenge
        from browser_handoff import BrowserHandoff
        from browser_sessions import BrowserSessions
        from test_auth import MemoryStore
        from test_browser import BrowserProvider
        now = 100000.0
        store = MemoryStore(lambda: now)
        provider = BrowserProvider()
        sessions = BrowserSessions(store, provider, clock=lambda: now)
        flow = BrowserHandoff(store, provider, sessions, "https://app.editorlm.com", clock=lambda: now)
        for target, landing in (("admin", "/admin/users"), ("account", "/account")):
            state, verifier = secrets.token_hex(32), secrets.token_urlsafe(48)
            url = flow.start("desktop-access", state, pkce_challenge(verifier), target, "en")
            cookie = flow.bind(state, query(urlsplit(url).query)["code"][0])["cookie"]
            view = flow.view(cookie)
            flow.confirm("desktop-access", state, view["code"], verifier, approved=True)
            self.assertEqual(flow.finish(cookie, view["csrf"])["target"], landing)


if __name__ == "__main__":
    unittest.main()
