import unittest
from pathlib import Path
import tempfile
from unittest.mock import Mock, patch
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
        self.assertEqual(result.count('limit_except POST { deny all; }'),8)
        self.assertEqual(result.count('limit_except GET { deny all; }'),1)
        self.assertEqual(result.count('proxy_set_header Authorization $http_authorization;'),9)
        self.assertEqual(result.count('location ^~ /api/editorlm/transfers/ {'),1)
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

    def test_dedicated_routes_preserve_coder_and_other_hosts(self):
        from workspace_nginx import dedicated_test_configuration
        source='''server {
    listen 443 ssl;
    server_name test-cloud.editorlm.com;
    location / { proxy_pass http://127.0.0.1:3000; }
}
server {
    server_name *.test-workspaces.editorlm.com;
    location / { proxy_pass http://127.0.0.1:3000; }
}
'''
        result=dedicated_test_configuration(source)
        self.assertEqual(result[result.index('\nserver {', result.index('test-cloud')):], source[source.index('\nserver {', source.index('test-cloud')):])
        self.assertEqual(result.count('proxy_pass http://127.0.0.1:3901;'),7)
        self.assertEqual(result.count('proxy_pass http://127.0.0.1:3000;'),2)
        self.assertNotIn('proxy_set_header Origin',result)
        self.assertEqual(dedicated_test_configuration(result),result)
        start=result.index('    location = /api/editorlm/workspace/update-delivery {')
        end=result.index('\n    }\n',start)+len('\n    }\n')
        self.assertEqual(dedicated_test_configuration(result[:start]+result[end:]),result)
        start=result.index('    location = /api/editorlm/workspace/update-check {')
        end=result.index('\n    }\n',start)+len('\n    }\n')
        self.assertEqual(dedicated_test_configuration(result[:start]+result[end:]),result)
        with self.assertRaises(ValueError):
            dedicated_test_configuration(source.replace('test-cloud.editorlm.com','cloud.editorlm.com'))
        with self.assertRaises(ValueError):
            dedicated_test_configuration(source.replace('    location / {', '    # /api/editorlm/conflict\n    location / {',1))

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
        self.assertEqual(result.count('location ^~ /api/editorlm/transfers/'), 1)
        self.assertIn('client_max_body_size 4k;', result)
        self.assertLess(result.index('location ^~ /api/editorlm/transfers/'), result.index('server_name *.workspaces.editorlm.com;'))
        # An existing lifecycle configuration still receives the new route once.
        from workspace_nginx import transfer_configuration
        already_installed = source.replace('# editorlm-workspace-api', '# editorlm-lifecycle-gate\n    # editorlm-workspace-api')
        self.assertEqual(configuration(already_installed), transfer_configuration(already_installed))
        with self.assertRaises(ValueError):configuration('unrelated deployment')

    def test_route_only_rollout_rolls_back_invalid_nginx_without_reloading(self):
        from test_automation import load
        installer = load('install-workspace-control')
        source = '''# editorlm-authenticated-cloud
# editorlm-workspace-api
server {
 listen 443 ssl;
    server_name cloud.editorlm.com;
    location / { proxy_pass http://127.0.0.1:3000; }
}
'''
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'editorlm'
            target.write_text(source)
            with patch.object(installer.os, 'getuid', return_value=0, create=True), \
                    patch.object(installer.subprocess, 'check_output', return_value='editorlm-control'), \
                    patch.object(installer, 'Path', return_value=target), \
                    patch.object(installer.subprocess, 'run', return_value=Mock(returncode=1)) as run:
                with self.assertRaises(RuntimeError):
                    installer.install_transfer_route()
                self.assertEqual(target.read_text(), source)
                self.assertEqual(run.call_count, 1)
                self.assertEqual(run.call_args.args[0], ['nginx', '-t'])
            with patch.object(installer.os, 'getuid', return_value=0, create=True), \
                    patch.object(installer.subprocess, 'check_output', return_value='editorlm-control'), \
                    patch.object(installer, 'Path', return_value=target), \
                    patch.object(installer.subprocess, 'run', return_value=Mock(returncode=0)) as run:
                installer.install_transfer_route()
                self.assertIn('location ^~ /api/editorlm/transfers/', target.read_text())
                self.assertEqual(run.call_args.args[0], ['systemctl', 'reload', 'nginx'])
                run.reset_mock()
                installer.install_transfer_route()
                run.assert_not_called()
