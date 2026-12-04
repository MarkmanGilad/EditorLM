import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch

from desktop_lease import desktop_access_until
from desktop_policy import desktop_member, diagnostics_enabled
from desktop_downloads import released_catalog
from desktop_trial_costs import trial_costs


class DesktopPublicTrialTests(unittest.TestCase):
    def test_desktop_public_enrollment_uses_the_configured_credit_site_without_cloud_invitation(self):
        from account_deployment import AccountDeployment
        from desktop_policy import public_trial_origin, sandbox_trial_email
        origin = 'https://test-account.editorlm.com'
        target = AccountDeployment('credits-new-azure', 'a' * 20, origin, 'microcredits')
        with patch.dict(os.environ, {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true'}, clear=True):
            self.assertTrue(public_trial_origin(origin, target))
            self.assertFalse(public_trial_origin('https://other.editorlm.com', target))
            self.assertTrue(sandbox_trial_email('new@example.invalid'))
            self.assertTrue(desktop_member({'email':'new@example.invalid'}))

    def test_closed_deployment_does_not_expose_admin_routes_requiring_new_sql(self):
        from types import SimpleNamespace
        from fastapi import FastAPI
        from desktop_trials import register_desktop_trial_admin
        app = FastAPI()
        with patch.dict(os.environ, {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'false'}):
            register_desktop_trial_admin(app, None, SimpleNamespace(ledger_unit='microcredits'),
                                         'https://editorlm.com', None)
        self.assertFalse(any(route.path.startswith('/admin/desktop-trials') for route in app.routes))

    def test_public_website_removes_private_labels_and_does_not_redirect_a_missing_download_to_cloud(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from landing_routes import register_landing_routes
        with patch.dict(os.environ, {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true'}):
            app = FastAPI()
            register_landing_routes(app, 'https://editorlm.com')
            with TestClient(app) as client:
                page = client.get('/').text
                self.assertNotIn('test-account.editorlm.com', page)
                self.assertNotIn('Pilot access required', page)
                self.assertIn('https://editorlm.com/register', page)
                self.assertIn('Mac (Apple Silicon)', page)
                self.assertEqual(client.get('/download', follow_redirects=False).status_code, 503)

    def test_cloud_terms_cannot_enable_desktop_trial_and_drafts_cannot_be_published(self):
        from legal_documents import desktop_document_ready
        def document(version): return dict(version=version, url='https://editorlm.com/legal/' + version, balance_unit='microcredits')
        self.assertFalse(desktop_document_ready(document('cloud-trial-terms-v2'), 'terms'))
        self.assertFalse(desktop_document_ready(document('desktop-trial-terms-candidate-v1'), 'terms'))
        self.assertTrue(desktop_document_ready(document('desktop-trial-terms-2026-11-27-v1'), 'terms'))
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from legal_routes import register_legal_routes
        app = FastAPI()
        register_legal_routes(app)
        with TestClient(app) as client:
            self.assertEqual(client.get('/legal/desktop-trial-terms-2026-11-27-candidate-v1').status_code, 404)
            self.assertEqual(client.get('/legal/desktop-trial-privacy-2026-11-27-candidate-v1').status_code, 404)

    def test_zero_ocr_reservation_requires_an_explicit_unmetered_receipt(self):
        from ocr_billing import checked_response
        from test_ocr_billing import receipt, response, request, SERVICE, DEPLOYMENT
        value = receipt() | {'reserved_credit_units': '0', 'unmetered': True}
        self.assertTrue(checked_response(response(value=value), SERVICE, DEPLOYMENT, 'reserve', request())[1]['receipt']['unmetered'])
        for changed in [dict(value, unmetered=False), dict(value, unmetered='true'), dict(value, reserved_credit_units='1')]:
            with self.assertRaises(ValueError): checked_response(response(value=changed), SERVICE, DEPLOYMENT, 'reserve', request())

    def test_public_gate_does_not_grant_access_to_cloud_or_unentitled_identity(self):
        now = datetime.now(timezone.utc)
        billing = dict(balance_unit='microcredits', overview={'status': 'active'}, plan_active=True,
                       next_change_at=None, plan=dict(as_of=now.isoformat(), administrator_access=False,
                       assignment={'status': 'active', 'ends_at': (now + timedelta(days=30)).isoformat()}))
        with patch.dict(os.environ, {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true'}):
            self.assertTrue(desktop_member({'email': 'new@example.test'}))
            self.assertIsNone(desktop_access_until(billing, now))
            billing['desktop_access'] = True
            self.assertIsNotNone(desktop_access_until(billing, now))
            billing['overview']['status'] = 'suspended'
            self.assertIsNone(desktop_access_until(billing, now))

    def test_unlimited_lease_is_72_hours_and_unrelated_gift_expiry_does_not_shorten_it(self):
        now = datetime.now(timezone.utc)
        for admin in (True, False):
            billing = dict(balance_unit='microcredits', overview={'status': 'active'}, plan_active=True,
                desktop_access=True, unmetered_access=True, next_change_at=(now + timedelta(minutes=1)).isoformat(),
                plan=dict(as_of=now.isoformat(), administrator_access=admin, assignment=None))
            observed, expiry = desktop_access_until(billing, now)
            self.assertEqual(expiry - observed, timedelta(hours=72))
            billing['plan_active'] = False
            self.assertIsNone(desktop_access_until(billing, now))

    def test_diagnostics_does_not_depend_on_the_private_email_list(self):
        with patch.dict(os.environ, {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true'}, clear=True):
            self.assertTrue(diagnostics_enabled())
            os.environ['EDITORLM_DESKTOP_DIAGNOSTICS_ENABLED'] = 'false'
            self.assertFalse(diagnostics_enabled())

    def test_exact_unsigned_exception_never_releases_mac_or_a_different_installer(self):
        now = datetime.now(timezone.utc)
        row = dict(state='released', version='2.7.1', file='EditorLM-Setup-2.7.1.exe', bytes=123,
                   sha256='a' * 64, signatureVerified=False, signatureStatus='unsigned')
        approval = {key: row[key] for key in ('version', 'file', 'bytes', 'sha256')}
        approval.update(platform='windows', approvedBy='owner', approvedAt=(now - timedelta(minutes=1)).isoformat(),
            expiresAt=(now + timedelta(days=1)).isoformat(), pairedInstallersVerified=True,
            bothPlatformsAccessVerified=True, cleanWindowsVerified=True)
        with TemporaryDirectory() as folder:
            catalog, receipt = Path(folder) / 'catalog.json', Path(folder) / 'approval.json'
            def save():
                catalog.write_text(json.dumps({'windows': row, 'macos': dict(row, file='EditorLM-Setup-2.7.1.pkg')}))
                receipt.write_text(json.dumps(approval))
            save()
            with patch.dict(os.environ, {'EDITORLM_DESKTOP_PUBLIC_TRIAL': 'true',
                'EDITORLM_DESKTOP_RELEASE_CATALOG': str(catalog), 'EDITORLM_DESKTOP_UNSIGNED_WINDOWS_APPROVAL': str(receipt)}):
                self.assertEqual(set(released_catalog()), {'windows'})
                self.assertEqual(released_catalog()['windows']['signatureStatus'], 'unsigned')
                for key, value in [('sha256', 'b' * 64), ('cleanWindowsVerified', False),
                                   ('expiresAt', (now - timedelta(seconds=1)).isoformat())]:
                    previous = approval[key]
                    approval[key] = value
                    save()
                    with self.assertRaises(ValueError): released_catalog()
                    approval[key] = previous

                save()
                rows = json.loads(catalog.read_text())
                rows['macos'].update(signatureVerified=True, notarized=True)
                catalog.write_text(json.dumps(rows))
                self.assertEqual(released_catalog()['macos']['signatureStatus'], 'verified')

    def test_200_credits_bound_a_shared_balance_and_do_not_promise_1000_pages(self):
        result = trial_costs(credits=200, ocr_pages=1000, embedding_tokens=1_083_821,
            embedding_rate_units=30_000_000, ocr_rate_units=300_000_000,
            embedding_revision=1, ocr_revision=1, embedding_cost_microusd=130_000, ocr_cost_microusd=1_500_000)
        self.assertEqual(result['project_credit_units'], '332514630')
        self.assertEqual(result['allocation_supplier_upper_microusd'], '1000000')
        self.assertFalse(result['project_fits'])
        with self.assertRaises(ValueError):
            trial_costs(credits=200, ocr_pages=0, embedding_tokens=1, embedding_rate_units=0,
                ocr_rate_units=300_000_000, embedding_revision=1, ocr_revision=1,
                embedding_cost_microusd=130_000, ocr_cost_microusd=1_500_000)


if __name__ == '__main__':
    unittest.main()
