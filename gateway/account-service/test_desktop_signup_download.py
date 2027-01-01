"""Exercise the complete browser path without an email, real account, payment or blob."""
from datetime import datetime, timedelta, timezone
import html
import json
import os
from pathlib import Path
import re
import secrets
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from account_deployment import AccountDeployment
from desktop_downloads import DOWNLOAD_RETURN_COOKIE, trial_download_action
from email_signin import EmailSignIn
from test_auth import MemoryStore
from test_credit_trial import CreditTrials, credit_offer
from test_website_code_signin import CODE, CodeProvider
from test_website_signin import LEGAL
from web_app import create_app
from website_signin import WebsiteSignIn


def hidden(page):
    return {key: html.unescape(value) for key, value in
            re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', page.text)}


class DesktopSignupDownloadTests(unittest.TestCase):
    def test_browser_hint_is_optional_and_requires_an_available_installer(self):
        request = SimpleNamespace(headers={}, cookies={})
        catalog = {"windows": {"signatureStatus": "unsigned"}, "macos": {"signatureStatus": "verified"}}
        with patch("desktop_downloads.released_catalog", return_value=catalog):
            for agent in ("", "Linux", "iPad Macintosh", "Macintosh Mobile", "Windows Phone Android", "Macintosh Windows"):
                request.headers["user-agent"] = agent
                html = trial_download_action(request, None, False)
                self.assertIn('href="/download"', html)
                self.assertNotIn("?platform=", html)
            request.headers["user-agent"] = "Windows NT 10.0"
            html = trial_download_action(request, None, False)
            self.assertIn('href="/download?platform=windows"', html)
            self.assertIn('href="/download"', html)
            self.assertLess(html.index("not publisher-signed"), html.index('class="button"'))
            request.headers["user-agent"] = "Macintosh"
            self.assertNotIn("not publisher-signed", trial_download_action(request, None, False))
            del catalog["macos"]
            self.assertNotIn("?platform=", trial_download_action(request, None, False))
        with patch("desktop_downloads.released_catalog", side_effect=ValueError("unavailable")):
            with self.assertLogs("editorlm.desktop.download", level="WARNING"):
                self.assertNotIn("?platform=", trial_download_action(request, None, False))

    def test_no_dead_or_substitute_link_when_the_selected_installer_was_withdrawn(self):
        request = SimpleNamespace(headers={"user-agent": "Macintosh"}, cookies={DOWNLOAD_RETURN_COOKIE: "windows"})
        with patch("desktop_downloads.available_installers", return_value={"macos": {"signatureStatus":"verified"}}):
            html = trial_download_action(request, "/download?platform=windows", False)
            self.assertIn("Windows is temporarily unavailable", html)
            self.assertIn('href="/download"', html)
            self.assertNotIn("?platform=", html)
            self.assertNotIn("not publisher-signed", html)
            self.assertIn('href="/download?platform=macos"', trial_download_action(request, None, False))

    def test_signup_acceptance_and_one_download(self):
        for platform in ('macos', 'windows'):
            for entry in ('/register?lang=he', '/download?platform=' + platform):
                for proof in ('code', 'link'):
                    with self.subTest(platform=platform, entry=entry, proof=proof):
                        self.exercise(platform, entry, proof)

    def exercise(self, platform, entry, proof):
        origin = 'https://test-account.editorlm.com'
        trials, provider, storage = CreditTrials(), CodeProvider(), Mock()
        trials.offer = credit_offer("200000000") | dict(name="Desktop trial", duration_count=1,
                                                        duration_unit="month", capability_ids=[])
        flow = EmailSignIn(MemoryStore(time.time), provider, secrets.token_bytes(32))
        legal = {key: doc | {"balance_unit": "microcredits"} for key, doc in LEGAL.items()}
        policy = dict(web_trial_mode=True, send_allowed=True, create_user=True, registration_open=True)

        def billing(token):
            active = bool(trials.activations)
            now = datetime.now(timezone.utc)
            return dict(plan_active=active, desktop_access=active, balance_unit='microcredits',
                        overview={'status': 'active' if active else 'invited'}, next_change_at=None,
                        plan={'administrator_access': False, 'as_of': now.isoformat(), 'assignment': {
                            'status': 'active', 'ends_at': (now + timedelta(days=28)).isoformat()} if active else None})

        gateway = SimpleNamespace(ledger_unit='microcredits', billing=billing, close=lambda: None,
            deployment=AccountDeployment('credits-new-azure', 'a' * 20, origin, 'microcredits'))
        file = 'EditorLM-Setup-1.2.3.' + ('exe' if platform == 'windows' else 'pkg')
        storage.installer_sas.return_value = 'https://example.invalid/' + file
        with TemporaryDirectory() as folder:
            catalog = Path(folder) / 'catalog.json'
            row = dict(version='1.2.3', file=file, bytes=1000, sha256='a' * 64,
                       state='released', signatureVerified=True, notarized=platform == 'macos')
            catalog.write_text(json.dumps({platform: row}), encoding='utf-8')
            config = dict(EDITORLM_DESKTOP_PUBLIC_TRIAL='true', EDITORLM_DESKTOP_STORAGE_ACCOUNT='mockstorage',
                          EDITORLM_DESKTOP_RELEASE_CATALOG=str(catalog))
            with patch.dict(os.environ, config, clear=True), patch.object(WebsiteSignIn, 'policy', return_value=policy), \
                    patch('desktop_downloads.installer_store', return_value=storage):
                app = create_app(flow, origin, gateway, trials=trials,
                    website_options={'site_key': '0xValidSiteKey', 'legal': legal, 'code_entry': True})
                with TestClient(app, base_url=origin, follow_redirects=False, client=('203.0.113.9', 34567)) as client:
                    self.browser(client, origin, entry, proof, provider, trials, platform, storage, file)

    def browser(self, client, origin, entry, proof, provider, trials, platform, storage, file):
        def post(path, **fields):
            return client.post(path, data=fields, headers={'origin': origin})

        def follow(response):
            for _ in range(8):
                if response.status_code != 303:
                    self.assertEqual(response.status_code, 200)
                    return response
                self.assertRegex(response.headers['location'], r'^/[^/]')
                response = client.get(response.headers['location'])
            self.fail('Sign-in redirect loop')

        # Explicit selection wins even on a different computer. After a
        # generic signup, the available installer is one click away.
        use_windows = (platform == "windows") == entry.startswith("/register")
        client.headers["user-agent"] = "Windows NT 10.0" if use_windows else "Macintosh"
        form = follow(client.get(entry))
        csrf = hidden(form)['csrf']
        sent = post('/auth/website/send', csrf=csrf, email='owner@example.invalid', group='',
                    **{'cf-turnstile-response': secrets.token_urlsafe(64)})
        self.assertEqual(sent.status_code, 303)
        self.assertEqual(len(provider.sent), 1)
        self.assertIs(provider.sent[0][-1], True)
        if proof == 'code':
            offer = follow(post('/auth/website/code', csrf=csrf, code=CODE))
        else:
            link = client.get('/auth/website-complete', params={'state': provider.sent[0][1], 'code': 'verified-website-code'})
            self.assertEqual(link.status_code, 303)
            offer = follow(post('/auth/website/finish', csrf=csrf))
        self.assertIn('name="consent" value="yes" required', offer.text)
        script_url = '/assets/email-code.js?desktop-trial=1'
        self.assertEqual(offer.text.count(f'<script src="{script_url}" defer></script>'), 1)
        self.assertIn("script-src 'self'", offer.headers["content-security-policy"])
        script = client.get(script_url)
        self.assertEqual(script.status_code, 200)
        self.assertEqual(script.headers["cache-control"], "no-store")
        self.assertIn("application/javascript", script.headers["content-type"])
        self.assertIn("activating", script.text)
        self.assertIn('200 credits', offer.text)
        self.assertNotIn('name="tools_consent"', offer.text)
        data = hidden(offer)
        self.assertEqual(data['selection'], 'default')
        self.assertEqual(post('/register/trial', consent='no', **data).status_code, 409)
        self.assertFalse(trials.activations)
        storage.installer_sas.assert_not_called()
        success = follow(post('/register/trial', consent='yes', **data))
        self.assertIn('200 credits granted', success.text)
        self.assertEqual(post('/register/trial', consent='yes', **data).status_code, 303)
        self.assertEqual(len(trials.activations), 1)
        url = '/download?platform=' + platform
        self.assertIn('class="button" href="' + url + '"', success.text)
        self.assertIn('href="/download"', success.text)
        self.assertNotIn("T12:00:00+00:00", success.text)
        self.assertIn('href="' + url + '"', client.get('/download').text)
        storage.installer_sas.assert_not_called()
        download = client.get(url)
        self.assertEqual(download.status_code, 303)
        self.assertEqual(download.headers['location'], storage.installer_sas.return_value)
        storage.installer_sas.assert_called_once_with('1.2.3', platform, file)
