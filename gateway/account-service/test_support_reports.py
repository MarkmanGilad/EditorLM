"""Issue reports: redaction, intake, GitHub delivery, public form/API, admin list and download counts."""
import copy
import re
import secrets
import unittest
from contextlib import contextmanager
from datetime import date

import httpx
from fastapi.testclient import TestClient

import test_admin_web
from email_signin import EmailSignIn
from support_reports import (GitHubIssues, GitHubRejected, GitHubUncertain, SupportFault, SupportService, issue_body,
                             issue_title, normalize_report, redact, support_number)
from support_store import DownloadCounter, installer_version, summarize
from test_auth import FakeProvider, MemoryStore
from web_app import create_app

ORIGIN = "https://app.editorlm.com"


def report(**values):
    data = {"title": "Source conversion failed", "description": "The conversion tool stopped.", "failedAction": "editorlm_extract_source",
            "errorCode": "managed_tool_failed", "appVersion": "2.6.46", "agentHost": "codex", "osFamily": "windows",
            "osVersion": "10.0.26100", "arch": "x64"}
    data.update(values)
    return data


class MemorySupportStore:
    def __init__(self, clock):
        self.memory = MemoryStore(clock)

    @contextmanager
    def transaction(self):
        with self.memory.transaction() as tx:
            yield tx

    def list_reports(self, limit):
        rows = [copy.deepcopy(value) for (purpose, _), (expiry, value) in self.memory.records.items() if purpose == "support_report"]
        return sorted(rows, key=lambda row: row["created"], reverse=True)[:limit]


class FakeGitHub:
    def __init__(self):
        self.created, self.found, self.fail = [], None, None

    def create(self, title, body, labels):
        if self.fail:
            raise self.fail
        self.created.append((title, body, labels))
        return {"number": len(self.created), "url": "https://github.com/example/support/issues/1"}

    def find(self, marker):
        return self.found

    def close(self):
        pass


class FakeDownloads:
    def __init__(self, fail=False):
        self.calls, self.fail = [], fail

    def record(self, platform, version):
        if self.fail:
            raise RuntimeError("database down")
        self.calls.append((platform, version))

    def summary(self):
        if self.fail:
            raise RuntimeError("database down")
        return summarize([("windows", "2.6.37", 3, 10, 25, date(2026, 10, 1)), ("macos", "2.6.39", 1, 2, 4, date(2026, 10, 2))])


class RedactionTests(unittest.TestCase):
    def test_redacts_paths_addresses_and_secrets(self):
        text = redact("Failed at C:\\Users\\Gilad\\Case\\file.pdf and more\n/Users/dana/x.pdf\n~/Documents/a.txt\n"
                      "mail dana@example.com Authorization: Bearer abcdefghijklmnop token=supersecret "
                      "key ghp_" + "a" * 36 + " sha " + "f" * 64 + " \\\\server\\share\\x")
        for secret in ("Gilad", "dana", "supersecret", "ghp_", "f" * 64, "server"):
            self.assertNotIn(secret, text)
        self.assertIn("[path]", text)
        self.assertIn("[email]", text)

    def test_redacts_paths_with_spaces_relative_paths_and_hebrew_prefixes(self):
        text = redact("open C:\\Users\\Gilad Markman\\Cohen v. State\\report.docx\nsources/Moshe Cohen record.pdf failed\n"
                      "בC:\\Users\\Dana\\x.pdf\nב/Users/dana/My Case/a.pdf\nהtoken=abc123secret\nwork/תיק כהן.md")
        for secret in ("Markman", "Cohen", "Moshe", "Dana", "dana", "abc123secret", "כהן"):
            self.assertNotIn(secret, text)
        self.assertEqual(text.count("[path]"), 5)

    def test_keeps_ordinary_text_and_urls(self):
        self.assertEqual(redact("  שלום, version 2.6.46 at https://editorlm.com/download\r\n  "), "שלום, version 2.6.46 at https://editorlm.com/download")

    def test_normalizes_closed_report(self):
        result = normalize_report(report(osFamily="Windows", errorMessage="open C:\\Users\\x\\a.pdf failed"), channel="agent")
        self.assertEqual(result["osFamily"], "windows")
        self.assertEqual(result["errorMessage"], "open [path]")  # A path is redacted to the end of its line.
        defaults = normalize_report({"title": "t", "description": "d"}, channel="website")
        self.assertEqual((defaults["appVersion"], defaults["osFamily"], defaults["steps"]), ("unknown", "unknown", ""))
        for invalid in (report(extra="x"), report(title=""), report(osFamily="beos"), report(errorCode="bad code!"),
                        report(appVersion="<script>"), report(description=5), report(description="x" * 9000)):
            with self.assertRaises(SupportFault):
                normalize_report(invalid, channel="agent")
        with self.assertRaises(SupportFault):
            normalize_report(report(), channel="email")

    def test_issue_text_is_inert_and_has_no_contact(self):
        record = {"number": "ELM-AAAA-BBBB", "created": 0, "contact": "dana@example.com",
                  "report": normalize_report(report(title="@team please ~~~ fix", description="ping @admin ~~~\n# heading"), channel="agent")}
        body, title = issue_body(record), issue_title(record)
        self.assertNotIn("dana@example.com", body)
        self.assertNotIn("@admin", body)
        self.assertNotIn("@team", title)
        self.assertEqual(body.count("~~~text"), body.count("\n~~~\n"))
        self.assertTrue(title.startswith("[ELM-AAAA-BBBB] "))


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        self.store = MemorySupportStore(lambda: self.now)
        self.github = FakeGitHub()
        self.service = SupportService(self.store, secrets.token_bytes(32), github=self.github, clock=lambda: self.now)
        self.attempt = secrets.token_hex(32)

    def test_submission_is_idempotent_and_rejects_changed_content(self):
        first = self.service.submit(self.attempt, report(), channel="agent", source="1.2.3.4")
        again = self.service.submit(self.attempt, report(), channel="agent", source="1.2.3.4")
        self.assertTrue(first.created)
        self.assertFalse(again.created)
        self.assertEqual(first.record["number"], again.record["number"])
        self.assertRegex(first.record["number"], r"^ELM-[A-Z2-7]{4}-[A-Z2-7]{4}$")
        with self.assertRaises(SupportFault) as raised:
            self.service.submit(self.attempt, report(title="Other"), channel="agent", source="1.2.3.4")
        self.assertEqual(raised.exception.code, "support_report_conflict")
        with self.assertRaises(SupportFault):
            self.service.submit("not-hex", report(), channel="agent", source="")

    def test_concurrent_retry_of_the_same_attempt_returns_the_stored_report(self):
        first = self.service.submit(self.attempt, report(), channel="agent", source="")
        original = self.store.memory.get
        calls = []

        def stale_once(purpose, identifier):
            calls.append(identifier)
            return None if len(calls) == 1 else original(purpose, identifier)
        self.store.memory.get = stale_once
        again = self.service.submit(self.attempt, report(), channel="agent", source="")
        self.assertFalse(again.created)
        self.assertEqual(again.record["number"], first.record["number"])

    def test_rate_limit_per_source(self):
        for _ in range(10):
            self.service.submit(secrets.token_hex(32), report(), channel="agent", source="1.2.3.4")
        with self.assertRaises(SupportFault) as raised:
            self.service.submit(secrets.token_hex(32), report(), channel="agent", source="1.2.3.4")
        self.assertEqual(raised.exception.code, "support_rate_limited")
        self.assertTrue(self.service.submit(secrets.token_hex(32), report(), channel="agent", source="5.6.7.8").created)

    def test_delivery_success_and_no_second_issue(self):
        record = self.service.submit(self.attempt, report(), channel="agent", source="").record
        delivered = self.service.dispatch(record["id"])
        self.assertEqual(delivered["state"], "delivered")
        self.assertEqual(delivered["issue"]["number"], 1)
        self.service.dispatch(record["id"])
        self.assertEqual(len(self.github.created), 1)
        title, body, labels = self.github.created[0]
        self.assertIn(record["number"], title)
        self.assertEqual(labels, ["support", "channel-agent", "os-windows"])

    def test_uncertain_delivery_reconciles_instead_of_resending(self):
        record = self.service.submit(self.attempt, report(), channel="agent", source="").record
        self.github.fail = GitHubUncertain()
        self.assertEqual(self.service.dispatch(record["id"])["state"], "delivery_uncertain")
        self.github.fail = None
        self.assertEqual(self.service.dispatch(record["id"])["state"], "delivery_uncertain")
        self.assertEqual(self.github.created, [])
        self.github.found = {"number": 7, "url": "u"}
        found = self.service.dispatch(record["id"])
        self.assertEqual((found["state"], found["issue"]["number"]), ("delivered", 7))
        self.assertEqual(self.github.created, [])

    def test_administrator_confirmation_allows_one_new_attempt(self):
        record = self.service.submit(self.attempt, report(), channel="agent", source="").record
        self.github.fail = GitHubUncertain()
        self.service.dispatch(record["id"])
        self.github.fail = None
        with self.assertRaises(SupportFault):
            self.service.confirm_absent(secrets.token_hex(32))
        self.assertEqual(self.service.confirm_absent(record["id"])["state"], "failed")
        self.assertEqual(self.service.dispatch(record["id"])["state"], "delivered")
        self.assertEqual(len(self.github.created), 1)

    def test_rejection_and_lease(self):
        record = self.service.submit(self.attempt, report(), channel="agent", source="").record
        self.github.fail = GitHubRejected("github_rejected_401")
        failed = self.service.dispatch(record["id"])
        self.assertEqual((failed["state"], failed["deliveryError"]), ("failed", "github_rejected_401"))
        with self.store.transaction() as tx:
            current = tx.get("support_report", record["id"])
            tx.put("support_report", record["id"], {**current, "state": "dispatching", "dispatchStarted": self.now}, self.now + 100)
        self.github.fail = None
        self.assertEqual(self.service.dispatch(record["id"])["state"], "dispatching")
        self.assertEqual(self.github.created, [])

    def test_without_github_reports_stay_received(self):
        service = SupportService(self.store, secrets.token_bytes(32), clock=lambda: self.now)
        record = service.submit(self.attempt, report(), channel="agent", source="").record
        self.assertIsNone(service.dispatch(record["id"]))
        service.dispatch_pending()
        self.assertEqual(service.list()[0]["state"], "received")


class GitHubAdapterTests(unittest.TestCase):
    def adapter(self, handler):
        return GitHubIssues("MarkmanGilad/EditorLM-Support", "fixture-token", transport=httpx.MockTransport(handler))

    def test_create_find_and_failure_classes(self):
        seen = []

        def handler(request):
            seen.append(request)
            if request.url.path.startswith("/repos/"):
                return httpx.Response(201, json={"number": 12, "html_url": "https://github.com/x/y/issues/12"})
            return httpx.Response(200, json={"items": [{"number": 12, "title": "[ELM-AAAA-BBBB] x", "html_url": "h"}]})

        github = self.adapter(handler)
        self.assertEqual(github.create("t", "b", ["support"])["number"], 12)
        self.assertEqual(github.find("ELM-AAAA-BBBB")["number"], 12)
        self.assertIsNone(github.find("ELM-CCCC-DDDD"))
        self.assertEqual(seen[0].headers["authorization"], "Bearer fixture-token")
        self.assertEqual(seen[0].url.path, "/repos/MarkmanGilad/EditorLM-Support/issues")
        self.assertRaises(GitHubUncertain, self.adapter(lambda r: httpx.Response(502)).create, "t", "b", [])
        with self.assertRaises(GitHubRejected) as raised:
            self.adapter(lambda r: httpx.Response(403)).create("t", "b", [])
        self.assertEqual(raised.exception.code, "github_rejected_403")

        def timeout(request):
            raise httpx.ReadTimeout("slow", request=request)
        self.assertRaises(GitHubUncertain, self.adapter(timeout).create, "t", "b", [])

    def test_configuration(self):
        self.assertIsNone(GitHubIssues.from_environment({}))
        with self.assertRaises(ValueError):
            GitHubIssues.from_environment({"EDITORLM_SUPPORT_GITHUB_REPOSITORY": "bad repo", "EDITORLM_SUPPORT_GITHUB_TOKEN": "x"})
        with self.assertRaises(ValueError):
            GitHubIssues.from_environment({"EDITORLM_SUPPORT_GITHUB_REPOSITORY": "a/b"})


class PublicRouteTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        self.store = MemorySupportStore(lambda: self.now)
        self.github = FakeGitHub()
        self.support = SupportService(self.store, secrets.token_bytes(32), github=self.github, clock=lambda: self.now)
        self.downloads = FakeDownloads()
        self.client = self.make_client(self.support, self.downloads)

    def make_client(self, support, downloads):
        service = EmailSignIn(MemoryStore(lambda: self.now), FakeProvider(), secrets.token_bytes(32), clock=lambda: self.now)
        client = TestClient(create_app(service, ORIGIN, support=support, downloads=downloads), base_url=ORIGIN, follow_redirects=False)
        client.__enter__()
        self.addCleanup(client.__exit__, None, None, None)
        return client

    def form_values(self, page):
        return dict(re.findall(r'<input type="hidden" name="([a-z_]+)" value="([^"]*)"', page.text))

    def test_form_prefills_technical_fields_in_hebrew(self):
        page = self.client.get("/support/report", params={"lang": "he", "version": "2.6.46", "os": "Windows", "os_version": "10.0.26100",
                                                          "arch": "x64", "channel": "vscode", "host": "codex", "code": "<x>"})
        self.assertEqual(page.status_code, 200)
        self.assertIn('lang="he" dir="rtl"', page.text)
        self.assertIn("דיווח על תקלה", page.text)
        self.assertIn('value="2.6.46"', page.text)
        self.assertIn('<option value="windows" selected>', page.text)
        self.assertNotIn("&lt;x&gt;", page.text)
        self.assertEqual(self.form_values(page)["channel"], "vscode")
        self.assertRegex(self.form_values(page)["attempt"], r"^[a-f0-9]{64}$")
        self.assertIn("Report a problem", self.client.get("/support/report", headers={"accept-language": "en-US"}).text)

    def submit(self, page, **values):
        data = {**self.form_values(page), "title": "Cannot sign in", "description": "תיאור " * 660, "failed_action": "", "error_code": "",
                "steps": "", "app_version": "2.6.46", "agent_host": "", "os_family": "windows", "os_version": "unknown", "arch": "x64",
                "contact": "", "website": "", **values}
        return self.client.post("/support/report", data=data, headers={"origin": ORIGIN})

    def test_form_submission_receipt_delivery_and_idempotency(self):
        page = self.client.get("/support/report")
        response = self.submit(page, contact="user@example.com")
        self.assertEqual(response.status_code, 200)
        number = re.search(r"ELM-[A-Z2-7]{4}-[A-Z2-7]{4}", response.text)[0]
        self.assertEqual(len(self.github.created), 1)
        self.assertNotIn("user@example.com", self.github.created[0][1])
        again = self.submit(page, contact="user@example.com")
        self.assertIn(number, again.text)
        self.assertEqual(len(self.github.created), 1)
        changed = self.submit(page, title="Different")
        self.assertEqual(changed.status_code, 400)
        record = self.support.list()[0]
        self.assertEqual((record["contact"], record["report"]["channel"]), ("user@example.com", "website"))

    def test_form_rejections(self):
        page = self.client.get("/support/report")
        self.assertEqual(self.client.post("/support/report", data={**self.form_values(page), "title": "t", "description": "d"}).status_code, 403)
        self.assertEqual(self.client.post("/support/report", data={**self.form_values(page), "title": "t", "description": "d"},
                                          headers={"origin": "https://evil.invalid"}).status_code, 403)
        self.assertEqual(self.submit(page, website="http://spam").status_code, 400)
        self.assertEqual(self.submit(page, contact="not an email").status_code, 400)
        bad = self.submit(page, app_version="<script>")
        self.assertEqual(bad.status_code, 400)
        self.assertIn("&lt;script&gt;", bad.text)
        self.assertEqual(self.support.list(), [])
        too_large = self.submit(page, steps="א" * 9000)
        self.assertEqual(too_large.status_code, 413)

    def test_api_intake(self):
        attempt = secrets.token_hex(32)
        body = {"attemptId": attempt, "channel": "agent", "report": report()}
        first = self.client.post("/api/support/reports", json=body)
        self.assertEqual(first.status_code, 201)
        self.assertEqual(first.json()["status"], "received")
        self.assertEqual(first.json()["delivery"], "pending")
        second = self.client.post("/api/support/reports", json=body)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["delivery"], "delivered")
        self.assertEqual(second.json()["supportNumber"], first.json()["supportNumber"])
        self.assertEqual(self.client.post("/api/support/reports", json={**body, "report": report(title="x")}).status_code, 409)
        self.assertEqual(self.client.post("/api/support/reports", json={**body, "channel": "website"}).status_code, 400)
        self.assertEqual(self.client.post("/api/support/reports", json={**body, "extra": 1}).status_code, 400)
        self.assertEqual(self.client.post("/api/support/reports", json={**body, "attemptId": 5}).status_code, 400)
        self.assertEqual(self.client.post("/api/support/reports", json={**body, "report": "text"}).status_code, 400)
        self.assertEqual(self.client.post("/api/support/reports", content=b"x", headers={"content-type": "text/plain"}).status_code, 400)
        self.assertEqual(self.client.post("/api/support/reports", json=body, headers={"origin": "https://evil.invalid"}).status_code, 403)

    def test_unavailable_service_never_claims_success(self):
        client = self.make_client(None, None)
        self.assertEqual(client.post("/api/support/reports", json={"attemptId": "a" * 64, "channel": "agent", "report": report()}).status_code, 503)
        page = client.get("/support/report")
        response = client.post("/support/report", data={**self.form_values(page), "title": "Keep me", "description": "My text"}, headers={"origin": ORIGIN})
        self.assertEqual(response.status_code, 503)
        self.assertIn("My text", response.text)
        self.assertNotIn("ELM-", response.text)

    def test_download_requests_are_counted_without_blocking(self):
        response = self.client.get("/download", params={"platform": "macos"})
        self.assertEqual(response.status_code, 302)
        self.assertEqual(self.downloads.calls, [("macos", "2.6.39")])
        self.assertEqual(self.client.get("/download", params={"platform": "linux"}).status_code, 400)
        self.assertEqual(len(self.downloads.calls), 1)
        failing = self.make_client(self.support, FakeDownloads(fail=True))
        self.assertEqual(failing.get("/download").status_code, 302)
        landing = self.client.get("https://editorlm.com/")
        self.assertIn('href="https://app.editorlm.com/support/report"', landing.text)

    def test_download_counter_buffers_requests_and_writes_at_most_once_per_interval(self):
        executed = []

        class Connection:
            def execute(self, sql, values):
                executed.append(values)

        class Store:
            fail = False

            @contextmanager
            def transaction(self):
                if Store.fail:
                    raise RuntimeError("database down")
                yield type("Tx", (), {"connection": Connection()})()

        now = [100.0]
        counter = DownloadCounter(Store(), today=lambda: date(2026, 10, 4), clock=lambda: now[0], flush_seconds=30)
        for _ in range(50):
            counter.record("windows", "2.6.37")
        counter.record("macos", "bad version!")
        counter.record("linux", "1")
        self.assertEqual(executed, [(date(2026, 10, 4), "windows", "2.6.37", 1)])
        now[0] += 31
        Store.fail = True
        with self.assertRaises(RuntimeError):
            counter.record("windows", "2.6.37")
        Store.fail = False
        counter.flush()
        self.assertEqual(sorted(executed[1:]), [(date(2026, 10, 4), "macos", "unknown", 1), (date(2026, 10, 4), "windows", "2.6.37", 50)])

    def test_installer_version(self):
        self.assertEqual(installer_version("https://x/releases/download/v2.6.37/EditorLM-Setup-2.6.37.exe"), "2.6.37")
        self.assertEqual(installer_version("https://x/EditorLM.pkg"), "unknown")


class AdminSupportTests(unittest.TestCase):
    post = test_admin_web.AdminWebTests.post
    elevate = test_admin_web.AdminWebTests.elevate
    rpc = test_admin_web.AdminWebTests.rpc

    def setUp(self):
        test_admin_web.AdminWebTests.setUp(self)
        self.github = FakeGitHub()
        self.support = SupportService(MemorySupportStore(lambda: self.now), secrets.token_bytes(32), github=self.github, clock=lambda: self.now)
        service = EmailSignIn(self.store, self.provider, secrets.token_bytes(32), clock=lambda: self.now)
        self.client = TestClient(create_app(service, self.origin, self.gateway, support=self.support, downloads=FakeDownloads()),
                                 base_url=self.origin, follow_redirects=False)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.client.cookies.set(test_admin_web.SESSION_COOKIE, self.cookie)

    def test_list_requires_admin_and_escapes_untrusted_text(self):
        record = self.support.submit(secrets.token_hex(32), report(title='<img src=x onerror="alert(1)">'), channel="agent", source="").record
        self.assertEqual(self.client.get("/admin/support").status_code, 403)
        self.assertEqual(self.post("/admin/support/action", {"csrf": self.csrf, "report": record["id"], "action": "retry"}).status_code, 403)
        self.assertEqual(self.github.created, [])
        self.elevate()
        page = self.client.get("/admin/support")
        self.assertEqual(page.status_code, 200)
        self.assertIn(record["number"], page.text)
        self.assertIn("&lt;img", page.text)
        self.assertNotIn("<img src=x", page.text)
        self.assertEqual(self.post("/admin/support/action", {"csrf": "x" * 43, "report": record["id"], "action": "retry"}).status_code, 403)
        done = self.post("/admin/support/action", {"csrf": self.csrf, "report": record["id"], "action": "retry"})
        self.assertEqual(done.headers["location"], "/admin/support")
        self.assertEqual(len(self.github.created), 1)
        self.assertIn("#1", self.client.get("/admin/support").text)


if __name__ == "__main__":
    unittest.main()
