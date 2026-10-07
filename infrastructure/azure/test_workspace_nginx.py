import unittest
from workspace_nginx import configuration

class NginxTests(unittest.TestCase):
    def test_only_root_document_gets_wake_gate_and_native_proxy_is_preserved(self):
        source="""# editorlm-authenticated-cloud
server {
 listen 443 ssl;
    server_name cloud.editorlm.com;
    # editorlm-workspace-api
    location = /api/editorlm/workspace/assets { proxy_pass http://127.0.0.1:3901; }
}
server {
    server_name *.workspaces.editorlm.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
    }
}
"""
        result=configuration(source)
        self.assertEqual(result.count('auth_request /_editorlm_state;'),1)
        self.assertIn('    location = / {',result)
        self.assertIn('    location / {',result)
        self.assertIn('internal;',result)
        self.assertIn('owner=$editorlm_owner',result)
        self.assertEqual(result.count('proxy_set_header Upgrade $http_upgrade;'),2)
        self.assertEqual(configuration(result),result)
        with self.assertRaises(ValueError):configuration('unrelated deployment')
