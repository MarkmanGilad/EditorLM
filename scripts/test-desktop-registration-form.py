# Called only inside the offline registration harness. The renderer returns synthetic HTML via a private pipe.
import json, secrets, socket, sys
from pathlib import Path
from urllib.parse import urlsplit

# ASGI TestClient uses in-memory transports. Any real socket is a test failure.
def guard(event,args):
    if event in {'socket.connect', 'socket.getaddrinfo', 'socket.bind'}: raise RuntimeError('unexpected network')
sys.addaudithook(guard)
from test_desktop_signup_download import DesktopSignupDownloadTests, CODE, hidden
from auth_provider import pkce_challenge

forms = {}
def browser(client, origin, entry, proof, provider, trials, platform, storage, file):
    def follow(response):
        for _ in range(8):
            if response.status_code == 200:
                return response
            assert response.status_code == 303
            where = response.headers['location']
            assert where.startswith('/') and not where.startswith('//')
            response = client.get(where)
        raise AssertionError('redirects')
    def post(path, fields):
        return client.post(path, data=fields, headers={'origin':origin})
    client.headers['user-agent'] = 'Windows NT 10.0'
    language = entry.split('=')[-1]
    state=secrets.token_hex(32)
    start=client.post('/api/desktop/start', json={
        'state':state, 'challenge':pkce_challenge(secrets.token_urlsafe(48)),
        'locale':language,'callback_uri':'editorlm://account/sign-in'})
    assert start.status_code==200
    link=urlsplit(start.json()['url'])
    assert link.path=='/auth/connect' and link.netloc==urlsplit(origin).netloc
    first = follow(client.get(link.path+'?'+link.query))
    csrf = hidden(first)['csrf']
    sent = post('/auth/website/send', {'csrf':csrf, 'email':'browser-form@example.invalid',
        'group':'', 'cf-turnstile-response':secrets.token_urlsafe(64)})
    assert sent.status_code == 303 and len(provider.sent)==1
    code = follow(sent)
    proof=hidden(code)
    assert proof.get('connect') and state[:8].upper() in code.text
    trial = follow(post('/auth/website/code', {'csrf':csrf, 'code':CODE,'connect':proof['connect']}))
    assert state[:8].upper() in trial.text and hidden(trial).get('connect')
    assert 'and connect EditorLM' in trial.text
    assert 'email-code' in code.text and 'name="consent"' in trial.text
    assert not trials.activations
    forms[language] = dict(mail=first.text, code=code.text, trial=trial.text)
    forms['policy'] = trial.headers['content-security-policy']
    forms['trialScript'] = '/assets/email-code.js?desktop-trial=1'
    assert forms['trialScript'] in trial.text and "script-src 'self'" in forms['policy']
    js = client.get(forms['trialScript'])
    assert js.status_code == 200 and js.headers['cache-control'] == 'no-store'
    assert js.text == Path('email-code.js').read_text()
    forms['script'] = js.text
    forms['style'] = Path('account.css').read_text()

for lang in ('he', 'en'):
    fixture = DesktopSignupDownloadTests('test_signup_acceptance_and_one_download')
    fixture.browser = browser
    fixture.exercise('windows', '/register?lang='+lang, 'code')
print(json.dumps(forms))
