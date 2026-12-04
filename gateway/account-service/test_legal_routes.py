"""Publication preserves the owner's reviewed bilingual text and server CSP."""
from pathlib import Path
import re
import secrets
import unittest

from fastapi.testclient import TestClient
from email_signin import EmailSignIn
from test_auth import MemoryStore, FakeProvider
from web_app import create_app


class LegalPublicationTests(unittest.TestCase):
    def setUp(self):
        self.provider = FakeProvider()
        flow = EmailSignIn(MemoryStore(lambda: 100000), self.provider, secrets.token_bytes(32), clock=lambda: 100000)
        self.client = TestClient(create_app(flow, "https://app.editorlm.com"), base_url="https://app.editorlm.com")
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def test_desktop_consent_pages_are_public_and_link_to_each_other(self):
        from legal_documents import desktop_document_ready
        for kind, other in (('terms', 'privacy'), ('privacy', 'terms')):
            version = 'desktop-trial-' + kind + '-2026-12-04-v1'
            path = '/legal/' + version
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200)
            self.assertTrue(desktop_document_ready(dict(version=version, url='https://account.editorlm.com' + path,
                                                        balance_unit='microcredits'), kind))
            self.assertIn('id="he"', response.text)
            self.assertIn('id="en"', response.text)
            self.assertIn('/legal/desktop-trial-' + other + '-2026-12-04-v1', response.text)
            self.assertNotIn('candidate', response.text)
        self.assertIn('200 credits', self.client.get('/legal/desktop-trial-terms-2026-12-04-v1').text)

    def test_credit_landing_links_match_configured_consent_and_never_fall_back_to_old_terms(self):
        origin = "https://test-account.editorlm.com"
        legal = {kind: {"version": f"cloud-trial-{kind}-2026-10-12-v1", "balance_unit": "microcredits",
                       "url": origin + f"/legal/cloud-trial-{kind}-2026-10-12-v1"}
                 for kind in ("terms", "privacy")}
        for documents in (legal, {}):
            store = MemoryStore(lambda: 100000); store.ledger_unit = "microcredits"
            flow = EmailSignIn(store, FakeProvider(), secrets.token_bytes(32), clock=lambda: 100000)
            with TestClient(create_app(flow, origin, website_options={"legal": documents}), base_url=origin) as client:
                response = client.get("/")
                self.assertEqual(response.status_code, 200)
                self.assertNotIn("/legal/trial-terms-2026-10-03-v1", response.text)
                self.assertNotIn("/legal/trial-privacy-2026-10-03-v1", response.text)
                for document in documents.values():
                    self.assertIn('href="' + document["url"] + '"', response.text)
                    self.assertEqual(client.get(document["url"]).status_code, 200)
        old_landing = self.client.get("https://editorlm.com/")
        self.assertIn('/legal/trial-terms-2026-10-03-v1', old_landing.text)
        self.assertIn('/legal/trial-privacy-2026-10-03-v1', old_landing.text)

    def test_publication_preserves_reviewed_sections_without_internal_notes(self):
        docs = Path(__file__).resolve().parents[2] / "Docs" / "Billing"
        for stem, kind in [("06_Trial_Terms", "trial-terms"), ("07_Privacy_Policy", "trial-privacy")]:
            version = kind + "-2026-10-03-v1"
            response = self.client.get("/legal/" + version)
            self.assertEqual(response.status_code, 200)
            self.assertNotIn("set-cookie", response.headers)
            self.assertIn("text/html", response.headers["content-type"])
            reviewed = (docs / (stem + "_Preview_HE_EN.html")).read_text(encoding="utf-8")
            reviewed = reviewed.replace("[ייקבע בעת הפרסום]", "2026-10-03").replace("[תיקבע בעת הפרסום]", version)
            reviewed = reviewed.replace("[Set on publication]", "2026-10-03", 1).replace("[Set on publication]", version, 1)
            sections = lambda value: re.findall(r'<section id="(?:he|en)".*?</section>', value, re.S)
            self.assertEqual(len(sections(response.text)), 2)
            self.assertEqual(sections(response.text), sections(reviewed))
            for private in ("השלמות פנימיות", "הערות פנימיות", "טיוטה לעיון", "בעת הפרסום", "[Set on publication]", "35-2569822"):
                self.assertNotIn(private, response.text)
            self.assertIn('<address class="contact" lang="en" dir="ltr">', response.text)
            self.assertIn('<section id="he" lang="he" dir="rtl">', response.text)
            self.assertIn('<section id="en" lang="en" dir="ltr">', response.text)
            self.assertNotIn('<script', response.text)
            self.assertNotIn('<style', response.text)
            self.assertNotIn('style=', response.text)

    def test_new_cloud_publication_preserves_approved_text_and_security(self):
        docs = Path(__file__).resolve().parents[2] / "Docs" / "Billing"
        sections = lambda value: re.findall(r'<section id="(?:he|en)".*?</section>', value, re.S)
        for kind, filename in (("terms", "06_Cloud_Trial_Terms_Candidate_HE_EN.html"),
                               ("privacy", "07_Cloud_Privacy_Policy_Candidate_HE_EN.html")):
            version = "cloud-trial-" + kind + "-2026-10-12-v1"
            response = self.client.get("/legal/" + version)
            self.assertEqual(response.status_code, 200)
            reviewed = (docs / filename).read_text(encoding="utf-8")
            reviewed = reviewed.replace("[Set on publication]", "2026-10-12").replace("[ייקבע בפרסום]", "2026-10-12")
            reviewed = reviewed.replace("cloud-trial-" + kind + "-2026-10-10-draft1", version)
            self.assertEqual(len(sections(response.text)), 2)
            self.assertEqual(sections(response.text), sections(reviewed))
            for marker in ("Review draft", "draft1", "Set on publication", "Editorial prerequisite", "טיוטה לעיון"):
                self.assertNotIn(marker, response.text)
            self.assertNotIn("set-cookie", response.headers)
            self.assertEqual(response.headers["x-frame-options"], "DENY")
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertIn("style-src 'self'", response.headers["content-security-policy"])
            links = re.findall(r'href="(/legal/[^"#]+)"', response.text)
            self.assertEqual(len(links), 3)
            for link in links:
                self.assertEqual(self.client.get(link).status_code, 200)

    def test_styles_and_document_links_work_under_existing_security_headers(self):
        for kind in ("trial-terms", "trial-privacy"):
            response = self.client.get("/legal/" + kind + "-2026-10-03-v1")
            self.assertIn("style-src 'self'", response.headers["content-security-policy"])
            self.assertNotIn("unsafe-inline", response.headers["content-security-policy"])
            self.assertEqual(response.headers["x-frame-options"], "DENY")
            self.assertEqual(response.headers["cache-control"], "no-store")
            links = re.findall(r'(?:href)="(/legal/[^"#]+)"', response.text)
            self.assertEqual(len(links), 3)
            for link in links:
                self.assertEqual(self.client.get(link).status_code, 200)
        css = self.client.get("/legal/legal-2026-10-03.css")
        self.assertIn("text/css", css.headers["content-type"])
        self.assertIn('direction:rtl;text-align:right', css.text)
        self.assertIn('direction:ltr;text-align:left', css.text)
        for path in ("/legal/not-approved", "/legal/web_app.py", "/legal/%2e%2e%2fmain.py"):
            self.assertEqual(self.client.get(path).status_code, 404)
