import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient
from app import app
from capability_store import catalog_response
from capability_resolution import resolve_releases
from test_capability_resolution import row


class LinuxCapabilityTests(unittest.TestCase):
    def setUp(self):
        self.desktop = row('package.core', '1.0.0')
        self.linux = row('package.core', '2.0.0', targets=[{'os': 'linux', 'arch': 'x64'}], minimumClientVersion='2.6.48')
        self.rows = [self.desktop, self.linux]

    def test_legacy_catalog_and_fingerprint_stay_identical(self):
        before = catalog_response([self.desktop])
        self.assertEqual(before, catalog_response(self.rows))
        self.assertEqual(before, catalog_response(self.rows, os='win32', arch='x64'))
        self.assertEqual(catalog_response(self.rows, os='linux')['entries'][0]['envelope'], self.linux['signed_envelope'])
        self.assertEqual(catalog_response(self.rows, os='linux', arch='arm64')['entries'], [])

    def test_resolution_does_not_upgrade_desktop_to_linux(self):
        requested = [{'id': 'package.core'}]
        self.assertEqual(resolve_releases(self.rows, requested, '2.6.48', 'win32', 'x64')['releases'][0]['version'], '1.0.0')
        self.assertEqual(resolve_releases(self.rows, requested, '2.6.48', 'linux', 'x64')['releases'][0]['version'], '2.0.0')
        with self.assertRaisesRegex(ValueError, 'unavailable'):
            resolve_releases(self.rows, requested, '2.6.47', 'linux', 'x64')

    def test_linux_corruption_is_not_hidden_from_desktop(self):
        self.linux['signed_envelope']['sha256'] = 'bad'
        with self.assertRaises(ValueError):
            catalog_response(self.rows)
        mixed = row(targets=[{'os': 'linux', 'arch': 'x64'}, {'os': 'win32', 'arch': 'x64'}])
        with self.assertRaises(ValueError):
            catalog_response([mixed], os='linux')

    def test_authenticated_http_catalog_accepts_explicit_linux_only(self):
        headers = {'Authorization': 'Bearer test', 'X-EditorLM-Client-Version': '2.6.48', 'X-Client-Request-Id': str(uuid4())}
        with TestClient(app) as client, patch('app.authorize_capability_transport_request', new=AsyncMock()), patch('capability_routes.rpc', new=AsyncMock(return_value=self.rows)):
            default = client.get('/v1/capabilities/catalog', headers=headers)
            linux = client.get('/v1/capabilities/catalog?os=linux&arch=x64', headers=headers)
            self.assertEqual(default.status_code, 200)
            self.assertEqual(linux.status_code, 200)
            self.assertEqual([entry['version'] for entry in default.json()['entries']], ['1.0.0'])
            self.assertEqual([entry['version'] for entry in linux.json()['entries']], ['2.0.0'])
            self.assertIn('no-store', linux.headers['cache-control'])


if __name__ == '__main__':
    unittest.main()
