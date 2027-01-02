"""Public homepage only. No account session or external provider is needed."""
import json
import re
import unittest
from html.parser import HTMLParser

import test_web


class Homepage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids, self.links, self.keys, self.options, self.scripts = [], [], [], [], []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        # The unchanged header and footer logos each contain SVG paint IDs.
        if "id" in values and tag != "lineargradient":
            self.ids.append(values["id"])
        if tag == "a":
            self.links.append(values["href"])
        if tag == "script":
            self.scripts.append(values)
        if tag == "option":
            self.options.append(values["value"])
        self.keys.extend(value for key, value in attrs if key.startswith("data-ui"))


class PublicHomepageTests(unittest.TestCase):
    def setUp(self):
        case = test_web.WebTests()
        case.setUp()
        self.addCleanup(case.tearDown)
        self.public = "https://editorlm.com"
        self.client = case.client
        self.response = self.client.get(self.public + "/")
        self.page = Homepage()
        self.page.feed(self.response.text)

    def test_only_one_local_script_and_no_additional_public_prefix(self):
        self.assertEqual(self.page.scripts, [{"defer": None, "src": "/assets/landing-language.js"}])
        script = self.client.get(self.public + "/assets/landing-language.js")
        self.assertEqual(script.status_code, 200)
        self.assertEqual(script.headers["content-type"], "application/javascript")
        for response in (self.response, script):
            self.assertIn("script-src 'self';", response.headers["content-security-policy"])
            self.assertNotIn("unsafe-inline", response.headers["content-security-policy"])
            self.assertEqual(response.headers["x-content-type-options"], "nosniff")
            self.assertNotIn("set-cookie", response.headers)
        for path in ("/assets/landing-language.json", "/assets/landing-other.js", "/account"):
            original = self.client.get(self.public + path)
            self.assertEqual(original.status_code, 307)
            self.assertEqual(original.headers["location"], "https://app.editorlm.com" + path)
        for forbidden in ("innerHTML", "document.write", "fetch(", "location.search", "location.hash", "XMLHttpRequest"):
            self.assertNotIn(forbidden, script.text)

    def test_english_fallback_and_complete_display_copy(self):
        self.assertIn('<html lang="en" dir="ltr">', self.response.text)
        self.assertIn('<label class="site-language" hidden>', self.response.text)
        self.assertEqual(self.page.options, ["en", "fr", "es", "ar", "he"])
        self.assertEqual(len(self.page.ids), len(set(self.page.ids)))
        script = self.client.get(self.public + "/assets/landing-language.js").text
        texts, _ = json.JSONDecoder().raw_decode(script.split("const messages = ", 1)[1])
        self.assertEqual(set(texts), set(self.page.keys))
        for key, row in texts.items():
            self.assertEqual(len(row), 5, key)
            for value in row:
                self.assertIsInstance(value, str, key)
                self.assertTrue(value.strip(), key)
                self.assertNotRegex(value, r"<[a-zA-Z]|javascript:|\x00", key)
        self.assertEqual(texts["language"], ["Website language", "Langue du site", "Idioma del sitio", "لغة الموقع", "שפת האתר"])
        self.assertEqual(self.page.keys.count("download_interface"), 1)
        self.assertIn("The EditorLM desktop interface is available in English and Hebrew.", self.response.text)
        for index, offer in enumerate(texts["trial_summary"]):
            self.assertIn("200", offer)
            for agent in ("Codex", "Claude Code", "GitHub Copilot"):
                self.assertIn(agent, texts["agent_note"][index])
            self.assertNotRegex(texts["agent_prices"][index], r"[\d$€₪]")

    def test_no_script_navigation_preserves_cloud_and_desktop_destinations(self):
        desktop = "https://account.editorlm.com"
        cloud = "https://app.editorlm.com"
        links = self.page.links
        for link in links:
            if link.startswith("#"):
                self.assertIn(link[1:], self.page.ids)
        self.assertIn("#desktop", links)
        self.assertLess(links.index("#desktop"), links.index(cloud + "/cloud"))
        self.assertEqual({link for link in links if link.startswith("https://")}, {
            cloud + "/cloud", cloud + "/account", cloud + "/sign-in?destination=account",
            desktop + "/account", desktop + "/register", desktop + "/download",
            desktop + "/download?platform=windows", desktop + "/download?platform=macos",
            desktop + "/legal/desktop-trial-terms-2026-12-04-v1",
            desktop + "/legal/desktop-trial-privacy-2026-12-04-v1",
        })
        self.assertEqual(len(re.findall(r"<button\b[^>]*\bdisabled\b", self.response.text)), 2)
        self.assertNotIn("<form", self.response.text)
        self.assertNotIn("?ui_lang", self.response.text)

    def test_plan_pages_are_public_without_making_account_or_nested_routes_public(self):
        for path in ("/pricing", "/terms", "/privacy"):
            response = self.client.get(self.public + path)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertIn("default-src 'none'", response.headers["content-security-policy"])
            self.assertNotIn("set-cookie", response.headers)
            for private in (path + "/account", path + "-other"):
                redirect = self.client.get(self.public + private)
                self.assertEqual(redirect.status_code, 307)
                self.assertEqual(redirect.headers["location"], "https://app.editorlm.com" + private)
