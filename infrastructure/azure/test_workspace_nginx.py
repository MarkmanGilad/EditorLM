import unittest
from workspace_nginx import configuration

class NginxTests(unittest.TestCase):
    def test_dedicated_billing_routes_are_exact_scoped_idempotent_and_include_storage_read(self):
        from workspace_nginx import dedicated_billing_configuration
        control='''server {
    listen 443 ssl;
    server_name test-cloud.editorlm.com;
    location / { proxy_pass http://127.0.0.1:3000; }
}
'''
        wildcard='''server {
    listen 443 ssl;
    server_name *.test-workspaces.editorlm.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
    }
}
'''
        old=control.replace('test-cloud.editorlm.com','cloud.editorlm.com')
        source=control+wildcard+old
        result=dedicated_billing_configuration(source)
        self.assertTrue(result.endswith(old))
        self.assertEqual(result.count('location = /api/editorlm/workspace/storage-status {'),1)
        self.assertEqual(result.count('location = /api/editorlm/workspace/closure-execute {'),1)
        self.assertEqual(result.count('location = /api/editorlm/workspace/billing-status {'),1)
        self.assertEqual(result.count('location = /api/editorlm/workspace/owner-stop {'),1)
        self.assertEqual(result.count('limit_except POST { deny all; }'),7)
        self.assertEqual(result.count('limit_except GET { deny all; }'),1)
        self.assertEqual(result.count('proxy_set_header Authorization $http_authorization;'),8)
        self.assertIn('auth_request /_editorlm_admission;',result)
        self.assertEqual(dedicated_billing_configuration(result),result)
        for bad in (old+wildcard,control+source,result.replace('proxy_read_timeout 35s;','proxy_read_timeout 60s;',1),
                source.replace('    location / {','    location = /api/editorlm/workspace/storage-status { return 200; }\n    location / {',1)):
            with self.assertRaises(ValueError):dedicated_billing_configuration(bad)

    def test_test_maintenance_gate_covers_all_new_editor_requests_without_old_host_changes(self):
        from workspace_nginx import dedicated_test_maintenance
        control = '''server {
    listen 443 ssl;
    server_name test-cloud.editorlm.com;
    location / { proxy_pass http://127.0.0.1:3000; }
}
'''
        wildcard = '''server {
    listen 443 ssl;
    server_name *.test-workspaces.editorlm.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
    }
}
'''
        other = wildcard.replace('test-workspaces.editorlm.com','workspaces.editorlm.com')
        source = control + wildcard + other
        result = dedicated_test_maintenance(source)
        self.assertTrue(result.startswith(control));self.assertTrue(result.endswith(other))
        self.assertEqual(result.count('auth_request /_editorlm_admission;'),1)
        self.assertIn('    location / {\n        auth_request /_editorlm_admission;',result)
        self.assertIn('internal;',result);self.assertIn('proxy_set_header X-EditorLM-Host $host;',result)
        self.assertIn('return 503 "Your workspace is preparing.',result)
        self.assertEqual(result.count('proxy_set_header Upgrade $http_upgrade;'),2)
        self.assertEqual(dedicated_test_maintenance(result),result)
        with self.assertRaises(ValueError):
            dedicated_test_maintenance(result.replace('    # editorlm-test-maintenance',
                '  location /bypass { proxy_pass http://127.0.0.1:3000; }\n    # editorlm-test-maintenance'))
        for wrong in [other, source.replace('    location / {\n','    location = / {\n',1),
                      source.replace('    server_name *.test-workspaces.editorlm.com;',
                                     '    server_name *.test-workspaces.editorlm.com;\n    location /bypass { return 200; }')]:
            with self.assertRaises(ValueError):dedicated_test_maintenance(wrong)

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
