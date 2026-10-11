"""Offline deployment boundary checks; native systemd syntax runs only on Linux."""
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'infrastructure/azure/accounts'


class AccountDeploymentAssetsTests(unittest.TestCase):
    def test_operator_template_cannot_start_and_only_accepts_isolated_target(self):
        env = dict(line.split('=', 1) for line in shlex.split(
            (ASSETS / 'site.env.example').read_text(encoding='utf-8'), comments=True))
        # Use the real application validator in isolation without loading main,
        # opening a database connection, or consulting process credentials.
        script = '''
import json, sys
from account_deployment import deployment_configuration
from website_configuration import website_configuration
from website_routes import source_address
from starlette.requests import Request
env=json.loads(sys.stdin.read())
try: deployment_configuration(env)
except ValueError: pass
else: raise AssertionError('unfilled template must fail closed')
env['EDITORLM_ACCOUNT_ORIGIN']='https://isolated-accounts.editorlm.com'
env['EDITORLM_ACCOUNT_DATABASE_URL']='host=db.yjpsfrrhmjhaxqwjakgr.supabase.co port=5432 dbname=postgres user=editorlm_account_web password=synthetic sslmode=verify-full'
target=deployment_configuration(env)
assert target.name=='credits-new-azure' and target.ledger_unit=='microcredits'
_, options=website_configuration(env, deployment=target)
assert options['client_ip_mode']=='proxy-chain'
request=Request({'type':'http','client':('127.0.0.1',5000), 'headers':[(b'x-forwarded-for',b'203.0.113.9'),(b'cf-connecting-ip',b'192.0.2.99')]})
assert source_address(request, options['trusted_proxies'])=='203.0.113.9'
request=Request({'type':'http','client':('203.0.113.10',5000), 'headers':[(b'x-forwarded-for',b'192.0.2.99')]})
assert source_address(request, options['trusted_proxies'])=='203.0.113.10'
env['SUPABASE_URL']='https://kggaqypblwbpttlovtns.supabase.co'
try: deployment_configuration(env)
except ValueError: pass
else: raise AssertionError('legacy target must fail closed')
'''
        import json
        result = subprocess.run([sys.executable, '-B', '-c', script], input=json.dumps(env),
                                cwd=ROOT / 'gateway/account-service', capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(env['EDITORLM_CLOUD_ENABLED'], 'false')
        service = (ASSETS / 'editorlm-account-site.service').read_text(encoding='utf-8')
        self.assertIn('--no-proxy-headers', service)
        self.assertIn('--host 127.0.0.1', service)
        self.assertIn('--no-access-log', service)
        proxy = (ASSETS / 'nginx-site.conf.example').read_text(encoding='utf-8')
        self.assertIn('proxy_set_header X-Forwarded-For $remote_addr;', proxy)
        self.assertNotIn('$proxy_add_x_forwarded_for', proxy)
        self.assertIn('proxy_next_upstream off;', proxy)
        self.assertIn('access_log off;', proxy)

    @unittest.skipUnless(sys.platform == 'linux' and shutil.which('systemd-analyze'),
                         'native systemd validation requires Linux')
    def test_service_native_parse_without_starting(self):
        with tempfile.TemporaryDirectory(prefix='editorlm-account-service-') as folder:
            path = Path(folder) / 'editorlm-account-site.service'
            content = (ASSETS / path.name).read_text(encoding='utf-8')
            path.write_text(content.replace('/opt/editorlm-accounts/venv/bin/python', sys.executable), encoding='utf-8')
            result = subprocess.run(['systemd-analyze', 'verify', '--man=no', str(path)],
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__': unittest.main()
