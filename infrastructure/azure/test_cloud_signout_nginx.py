import unittest
from cloud_signout_nginx import configuration


class CloudSignoutNginxTests(unittest.TestCase):
    def test_only_fixed_logout_routes_are_added_to_cloud_origin(self):
        original = '''server { listen 80; server_name cloud.editorlm.com; location / {} }
server {
    listen 443 ssl;
    server_name cloud.editorlm.com;
    location / { proxy_pass http://127.0.0.1:3000; }
}
server { server_name *.workspaces.editorlm.com; location / {} }'''
        patched = configuration(original)
        self.assertEqual(configuration(patched), patched)
        self.assertTrue(patched.endswith(original[original.index('server { server_name *.workspaces'):]))
        self.assertEqual(patched.count('location = /editorlm/sign-out '), 1)
        self.assertIn('if ($http_sec_fetch_site = cross-site) { return 403; }', patched)
        self.assertIn("frame-ancestors 'none'", patched)
        self.assertIn('Cache-Control "no-store"', patched)
        with self.assertRaises(ValueError):
            configuration('unrelated nginx configuration')
