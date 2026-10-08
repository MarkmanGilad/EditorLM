#!/usr/bin/python3
"""Run once on the private control VM before exposing Coder. Never logs secrets."""
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import time
import requests

os.umask(0o077)
incoming = Path('/root/editorlm-oidc-config.json')
configuration = json.loads(incoming.read_text())
assert re.fullmatch(r'[0-9a-f-]{36}', configuration['client_id'])
assert re.fullmatch(r'[A-Za-z0-9_-]{24,200}', configuration['client_secret'])
operator = Path('/root/editorlm-coder-operator.json')
session = requests.Session()
session.trust_env = False
base = 'http://127.0.0.1:3000/api/v2'
first = session.get(base + '/users/first', timeout=20)
if first.status_code == 404:
    assert not operator.exists(), 'Operator recovery requires review'
    credentials = {'email': 'editorlm-operator@editorlm.invalid', 'password': secrets.token_urlsafe(48)}
    operator.write_text(json.dumps(credentials))
    response = session.post(base + '/users/first', json={**credentials, 'username': 'editorlm-operator',
        'name': 'EditorLM operator', 'trial': False, 'onboarding_info': {
            'newsletter_marketing': False, 'newsletter_releases': False}}, timeout=30)
    response.raise_for_status()
elif first.status_code != 200:
    raise SystemExit('Coder bootstrap status unavailable')
credentials = json.loads(operator.read_text())
if 'token' not in credentials:
    response = session.post(base + '/users/login', json={'email': credentials['email'], 'password': credentials['password']}, timeout=30)
    response.raise_for_status()
    credentials['token'] = response.json()['session_token']
    operator.write_text(json.dumps(credentials))
values = {
    'CODER_OIDC_ISSUER_URL': 'https://kggaqypblwbpttlovtns.supabase.co/auth/v1',
    'CODER_OIDC_CLIENT_ID': configuration['client_id'],
    'CODER_OIDC_CLIENT_SECRET': configuration['client_secret'],
    'CODER_OIDC_SCOPES': 'openid,profile,email',
    'CODER_OIDC_AUTH_URL_PARAMS': '{"prompt":"consent"}',
    'CODER_OIDC_SIGN_IN_TEXT': 'Sign in with EditorLM',
    'CODER_DISABLE_PASSWORD_AUTH': 'true',
    'CODER_OAUTH2_GITHUB_DEFAULT_PROVIDER_ENABLE': 'false',
    'CODER_OIDC_ALLOW_SIGNUPS': 'true',
}
envfile = Path('/etc/coder/editorlm.env')
lines = [line for line in envfile.read_text().splitlines() if line.partition('=')[0] not in values]
# systemd EnvironmentFile quoting; no shell evaluation or expansion.
lines += [key + "='" + value + "'" for key, value in values.items()]
envfile.write_text('\n'.join(lines) + '\n')
envfile.chmod(0o640)
incoming.unlink()
subprocess.run(['systemctl', 'restart', 'coder'], check=True)
for _ in range(30):
    try:
        response = session.get(base + '/users/authmethods', timeout=5)
        methods = response.json()
        if response.status_code == 200 and methods['oidc']['enabled'] and not methods['password']['enabled'] and not methods['github']['enabled']:
            print('Coder OIDC enabled; public password sign-in disabled; first operator initialized privately.')
            break
    except (requests.RequestException, ValueError, KeyError):
        pass
    time.sleep(2)
else:
    raise SystemExit('Coder authentication readiness failed; public exposure must remain closed')
