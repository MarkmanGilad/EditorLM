"""Real website/store/trial acceptance on the suite's disposable localhost DB.

External email/Auth and cloud-controller boundaries are synthetic. The account
HTTP transport dispatches the real authenticated snapshot function on localhost.
No real mail, captcha,
Paddle, Supabase HTTP, Azure, account credentials or existing database is used.
"""
from datetime import datetime, timezone
from contextlib import contextmanager
import html
import hashlib
import json
from pathlib import Path
import re
import secrets
import sys
from unittest.mock import patch
from tempfile import TemporaryDirectory
from uuid import uuid4

import psycopg
import httpx
from psycopg import sql
from psycopg.conninfo import make_conninfo
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'gateway' / 'account-service'))
from auth_provider import AuthSession, pkce_challenge
from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN, NEW_WORKSPACE_DOMAIN
from account_gateway import AccountGateway
from cloud_access import CloudConfiguration
from cloud_workspace_client import prepare_workspace
from email_signin import EmailSignIn
from flow_store import FlowStore
from secret_records import RecordCipher, record_id
from trial_identity import TrialFault, TrialIdentity
from trial_service import TrialService
from web_app import create_app
from ocr_billing import OcrBillingService, ocr_configuration
sys.path.append(str(Path(__file__).resolve().parents[1] / 'gateway' / 'ocr-service'))
from billing import Billing
from service import Fault as OcrFault, Service as OcrService
from provider_accounting import ProviderAccounting
from reconciliation import Reconciliation
from operator_actions import OperatorActions


class SyntheticAuth:
    def __init__(self, admin, user, email):
        self.admin, self.user, self.email = admin, user, email
        self.sent = []

    def send_website_email(self, email, state, challenge, captcha, *, create_user, send_allowed=True):
        assert email == self.email and create_user is True and send_allowed is True and captcha
        self.sent.append((state, challenge))

    def exchange_desktop(self, code, verifier, email):
        assert code == 'synthetic-verified-code' and email == self.email
        assert pkce_challenge(verifier) == self.sent[-1][1]
        # Supabase normally creates/verifies this row. Its HTTP/email service is
        # the sole substituted boundary; the actual baseline trigger runs here.
        self.admin.execute('insert into auth.users values(%s,%s,now())', (self.user, self.email))
        return AuthSession('synthetic-access', 'synthetic-refresh', 3600, self.user)

    def verified_user(self, token):
        assert token == 'synthetic-access'
        return {'id': self.user, 'email': self.email, 'email_confirmed_at': datetime.now(timezone.utc).isoformat(), 'factors': []}

    def create_browser_session(self, access):
        assert access == 'synthetic-access'
        return AuthSession('synthetic-access', 'synthetic-browser-refresh', 3600, self.user)

    def logout_local(self, access):
        assert access == 'synthetic-access'

    def close(self):
        pass


class LostActivationReply(TrialService):
    lose_once = True

    def activate(self, *args, **kwargs):
        result = super().activate(*args, **kwargs)
        if self.lose_once:
            self.lose_once = False
            raise TrialFault('trial_service_unavailable')
        return result


class LostOcrCaptureReply(OcrBillingService):
    lose_once = True
    lose_release_once = False

    def execute(self, service, action, payload):
        result = super().execute(service, action, payload)
        if action == 'capture' and result[0] == 200 and self.lose_once:
            self.lose_once = False
            raise RuntimeError('Synthetic lost OCR settlement response after commit')
        if action == 'release' and result[0] == 200 and self.lose_release_once:
            self.lose_release_once = False
            raise RuntimeError('Synthetic lost OCR release response after commit')
        return result


class ProbeStore(FlowStore):
    """Keep SQL failure diagnostics visible in this synthetic local probe only."""
    @contextmanager
    def transaction(self):
        try:
            with super().transaction() as tx:
                yield tx
        except psycopg.Error as error:
            # No DSN, credentials, SQL payload or provider data enters output.
            print('Local probe SQL failure: ' + type(error).__name__ + ' / ' + str(error.sqlstate), file=sys.stderr)
            raise


def hidden(page):
    return {key: html.unescape(value) for key, value in re.findall(
        r'<input type="hidden" name="([^"]+)" value="([^"]*)"', page.text)}


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError('disposable_local_database_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=port, dbname=database,
                  sslmode='disable', password='', connect_timeout='5')
    role = 'signup_probe_' + database.split('_')[-2]
    user, track, plan = (str(uuid4()) for _ in range(3))
    email = 'signup-' + user + '@example.invalid'
    origin = 'https://test-account.editorlm.com'
    legal = {kind: {'version': f'credit-{kind}-v1', 'url': origin + f'/legal/credit-{kind}-v1',
                    'balance_unit': 'microcredits'} for kind in ('terms', 'privacy')}
    with psycopg.connect(**params, user='postgres', autocommit=True) as admin:
        assert admin.execute('select unit from editorlm_private.accounting_contract').fetchone() == ('microcredits',)
        assert admin.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (False,)

        def manage(statement, values):
            with admin.transaction():
                admin.execute('set local role authenticated')
                admin.execute("select set_config('request.jwt.claims',%s,true)",
                              (json.dumps({'sub': 'bd000000-0000-4000-8000-000000000001', 'role': 'authenticated', 'aal': 'aal2'}),))
                return admin.execute(statement, values).fetchone()[0]

        manage('select public.admin_put_editorlm_track(%s,%s,true,true,0,%s,%s)',
               (track, 'Synthetic signup track', str(uuid4()), 'Local signup acceptance'))
        manage("select public.admin_put_editorlm_credit_rate('machine','signup-test-machine','40',true,0,%s,%s)",
               (str(uuid4()), 'Local signup machine rate'))
        manage("select public.admin_put_editorlm_credit_rate('ocr','signup-test-ocr','300',true,0,%s,%s)",
               (str(uuid4()), 'Synthetic local OCR policy rate'))
        ocr_service = str(uuid4())
        ocr_deployment = 'credits-new-azure:' + 'z' * 20 + ':' + origin
        admin.execute('select editorlm_private.configure_ocr_service(%s,1,%s,%s,%s,%s,%s,true)',
                      (ocr_service, ocr_deployment, 'signup-test-ocr', 'credit-terms-v1', 'credit-privacy-v1', 'northeurope'))
        def configure(amount, revision):
            return manage("select public.admin_put_editorlm_credit_plan(%s,%s,%s,'trial',%s,'day',14,array[]::text[],true,true,%s,%s,%s,'cloud','signup-test-machine',16)",
                          (plan, track, 'Synthetic signup trial', amount, revision, str(uuid4()), 'Local signup acceptance'))
        configure('400.125001', 0)
        manage('select public.admin_set_editorlm_default_trial(%s,%s,%s)', (plan, str(uuid4()), 'Local signup acceptance'))
        manage('select public.admin_enable_editorlm_credit_trials(%s,%s,%s,%s)',
               ('credit-terms-v1', 'credit-privacy-v1', str(uuid4()), 'Local signup acceptance'))
        admin.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
        try:
            admin.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(role)))
            admin.execute(sql.SQL('revoke create on database {} from public').format(sql.Identifier(database)))
            store = ProbeStore(make_conninfo(**params, user=role), RecordCipher('test', {'test': secrets.token_bytes(32)}),
                              ledger_unit='microcredits')
            provider = SyntheticAuth(admin, user, email)
            flow = EmailSignIn(store, provider, secrets.token_bytes(32))
            trials = LostActivationReply(store, provider, TrialIdentity('credit-test', {'credit-test': bytes([7]) * 32}),
                                         ledger_unit='microcredits')
            # Keep the actual account parser and SQL snapshot. Only PostgREST's
            # transport is replaced; the SQL runs with authenticated user scope.
            deployment = AccountDeployment('credits-new-azure', 'z' * 20, origin, 'microcredits')
            admin_mfa = [False]
            def snapshot_http(request):
                name=request.url.path.rsplit('/',1)[-1]
                assert name in {'get_current_editorlm_credit_billing','get_editorlm_admin_context'}
                assert str(request.url) == deployment.supabase_origin + '/rest/v1/rpc/' + name
                assert request.method == 'POST' and json.loads(request.content) == {}
                assert request.headers['authorization'] == 'Bearer synthetic-access'
                try:
                    with admin.transaction():
                        admin.execute('set local role authenticated')
                        admin.execute("select set_config('request.jwt.claims',%s,true)",
                                      (json.dumps({'sub': user, 'role': 'authenticated', 'aal': 'aal2' if admin_mfa[0] else 'aal1'}),))
                        value = admin.execute(sql.SQL('select public.{}()').format(sql.Identifier(name))).fetchone()[0]
                except psycopg.Error as error:
                    if error.diag.message_primary not in {'admin_required','admin_mfa_required'}:raise
                    return httpx.Response(400,json={'message':error.diag.message_primary})
                return httpx.Response(200, json=value)

            gateway = AccountGateway(deployment.supabase_origin+'/rest/v1', 'sb_publishable_synthetic', deployment=deployment,
                                     ledger_unit='microcredits', transport=httpx.MockTransport(snapshot_http))
            cloud = CloudConfiguration(NEW_CLOUD_ORIGIN, str(uuid4()), frozenset(),
                                       automatic_workspaces=True, deployment=deployment)
            bridge_key = secrets.token_urlsafe(32)
            workspace_url = 'https://editorlm--integration-workspace--signup.' + NEW_WORKSPACE_DOMAIN
            controller_calls = []
            controller_state = {'mode': 'pending'}

            def controller_http(request):
                assert str(request.url) == NEW_CLOUD_ORIGIN + '/api/editorlm/workspace'
                assert request.method == 'POST' and json.loads(request.content) == {}
                assert request.headers['authorization'] == 'Bearer synthetic-access'
                controller_calls.append(controller_state['mode'])
                mode = controller_state['mode']
                if mode in {'denied', 'outage'}:
                    return httpx.Response(403 if mode == 'denied' else 503, json={'error': 'synthetic'})
                value = {'schemaVersion': 1, 'userId': user, 'status': 'pending', 'bridgeKeyHash': record_id(bridge_key)}
                if mode != 'pending':
                    value.update(status='ready', url=workspace_url)
                if mode == 'wrong-owner': value['userId'] = str(uuid4())
                if mode == 'old-target': value['url'] = workspace_url.replace(NEW_WORKSPACE_DOMAIN, 'workspaces.editorlm.com')
                return httpx.Response(200, json=value)

            def local_prepare(token, owner, **options):
                assert options == {'deployment': deployment}
                return prepare_workspace(token, owner, transport=httpx.MockTransport(controller_http), **options)

            ocr_token = secrets.token_urlsafe(32)
            ocr_config = ocr_configuration({'EDITORLM_OCR_SERVICES': json.dumps([
                {'service_id': ocr_service, 'token_sha256': hashlib.sha256(ocr_token.encode()).hexdigest()}])}, deployment)
            ocr_billing = LostOcrCaptureReply(store, provider, ocr_config, gateway=gateway)
            app = create_app(flow, origin, gateway, trials=trials, cloud_options=cloud, ocr_billing=ocr_billing,
                             website_options={'site_key': '0xValidSiteKey', 'legal': legal})
            def rows():
                return admin.execute('select count(*),coalesce(sum(delta_tokens),0) from public.credit_ledger where account_id=%s', (user,)).fetchone()
            with patch('httpx.HTTPTransport.handle_request', side_effect=AssertionError('External HTTP forbidden')), \
                    patch('cloud_access.prepare_workspace', side_effect=local_prepare), \
                    TestClient(app, base_url=origin, follow_redirects=False, client=('203.0.113.7', 34567)) as client:
                # Startup verifies the real least-privilege DB role. No signin
                # policy, website session, trial preview or SQL call is mocked.
                assert client.get('/register').status_code == 303
                page = client.get('/auth/website')
                assert page.status_code == 200
                csrf = hidden(page)['csrf']
                assert rows() == (0, 0)
                response = client.post('/auth/website/send', headers={'origin': origin}, data={
                    'csrf': csrf, 'email': email, 'group': '', 'cf-turnstile-response': secrets.token_urlsafe(64)})
                assert response.status_code == 303, response.status_code
                assert rows() == (0, 0)
                assert client.get('/auth/website-complete', params={
                    'state': provider.sent[-1][0], 'code': 'synthetic-verified-code'}).status_code == 303
                assert client.post('/auth/website/finish', headers={'origin': origin}, data={'csrf': csrf}).status_code == 303
                page = client.get('/register/trial')
                assert page.status_code == 200, page.status_code
                assert '400.125001 credits; 14 days' in page.text and 'tokens' not in page.text
                fields = hidden(page) | {'selection': 'default', 'consent': 'yes', 'tools_consent': 'yes', 'costs_consent': 'yes'}
                assert rows() == (0, 0), 'Email verification or preview granted credits without consent'
                # Failed CSRF and missing consent must not grant anything.
                for changes in ({'csrf': 'invalid'}, {'consent': ''}, {'tools_consent': ''}, {'costs_consent': ''}):
                    assert client.post('/register/trial', headers={'origin': origin}, data=fields | changes).status_code >= 400
                    assert rows() == (0, 0)
                # Commit succeeded but the service reply was lost. Retry keeps
                # the exact approved operation even after an admin plan update.
                assert client.post('/register/trial', headers={'origin': origin}, data=fields).status_code == 503
                assert rows() == (1, 400125001)
                configure('800', 1)
                pending = client.get('/register/trial')
                assert pending.status_code == 200 and '400.125001' in pending.text
                retry = hidden(pending) | {'selection': 'default', 'consent': 'yes', 'tools_consent': 'yes', 'costs_consent': 'yes'}
                assert retry['review_id'] == fields['review_id']
                for _ in range(2):
                    activated = client.post('/register/trial', headers={'origin': origin}, data=retry)
                    assert activated.status_code == 303 and activated.headers['location'] == '/register/trial'
                    continuation = client.get(activated.headers['location'])
                    assert continuation.status_code == 303 and continuation.headers['location'] == '/cloud/workspaces'
                assert rows() == (1, 400125001)
                receipt = admin.execute('select terms_version,privacy_version from public.editorlm_trial_activations where account_id=%s', (user,)).fetchone()
                assert receipt == ('credit-terms-v1', 'credit-privacy-v1')
                # Derive metadata admission from the receipt committed by the
                # real website/SQL activation, not a fabricated consent flag.
                # No OCR payload, runtime grant or provider call is involved.
                admission = admin.execute('select editorlm_private.admit_ocr_service(%s,%s,%s)',
                                          (ocr_service, ocr_deployment, user)).fetchone()[0]
                activation_id = admin.execute('select action_id from public.editorlm_trial_activations where account_id=%s',
                                              (user,)).fetchone()[0]
                assert admission['consent_action_id'] == str(activation_id)
                assert admission['consent_source'] == 'trial_activation'
                assert admission['region'] == 'northeurope' and admission['policy_revision'] == 1
                assert admission['deployment_id'] == ocr_deployment
                assert admin.execute('select allowance_tokens from public.embedding_entitlements where account_id=%s', (user,)).fetchone() == (400125001,)
                assert admin.execute('select checkout_enabled from public.embedding_service_config').fetchone() == (False,)
                assert controller_calls == [], 'Trial activation itself must not claim a provisioned workspace'
                pending_cloud = client.get('/cloud/workspaces')
                assert pending_cloud.status_code == 200 and 'Opening your project' in pending_cloud.text
                assert 'id="project-wait"' in pending_cloud.text
                assert 'cloud-continue' not in pending_cloud.text
                count = len(controller_calls)
                assert client.get('/cloud/workspaces', params={'owner': str(uuid4())}).status_code == 403
                assert len(controller_calls) == count
                controller_state['mode'] = 'ready'
                ready = client.get('/cloud/workspaces')
                assert ready.status_code == 200 and 'cloud-continue' in ready.text and NEW_CLOUD_ORIGIN in ready.text
                assert NEW_WORKSPACE_DOMAIN in ready.text and 'synthetic-access' not in ready.text
                # The browser-to-extension handoff uses the actual encrypted
                # store and verified session and is redeemable only once.
                redemption = client.post('/api/cloud/account/redeem', headers={'authorization': 'Bearer ' + bridge_key})
                assert redemption.status_code == 200 and redemption.json()['userId'] == user
                assert client.post('/api/cloud/account/redeem', headers={'authorization': 'Bearer ' + bridge_key}).status_code == 202
                for mode, status in [('wrong-owner', 503), ('old-target', 503), ('denied', 403), ('outage', 200)]:
                    controller_state['mode'] = mode
                    rejected = client.get('/cloud/workspaces')
                    assert rejected.status_code == status, (mode, rejected.status_code)
                    assert 'cloud-continue' not in rejected.text, 'Cached ready URL bypassed controller refusal'
                # Account suspension is read from the real DB on every entry;
                # a previous successful launch never bypasses it.
                admin.execute("update public.editorlm_accounts set status='suspended' where id=%s", (user,))
                count = len(controller_calls)
                assert client.get('/cloud/workspaces').status_code == 403
                assert len(controller_calls) == count
                assert rows() == (1, 400125001)
                # Exercise the server-only metadata route after the user-facing
                # checks. Its SQL uses the actual narrow web-store role. No
                # document body or provider endpoint is involved.
                client.cookies.clear()
                headers = {'authorization': 'Bearer ' + ocr_token}
                def ocr(action, payload):
                    return client.post('/internal/ocr-billing/' + action, json=payload, headers=headers)
                identity = ocr('identity', {'access_token': 'synthetic-access'})
                assert identity.status_code == 200 and identity.json() == {'account_id': user}
                assert ocr('admit', {'account_id': user}).status_code == 402  # currently suspended
                admin.execute("update public.editorlm_accounts set status='active' where id=%s", (user,))
                assert ocr('admit', {'account_id': user}).status_code == 200
                key = {'account_id': user, 'id': str(uuid4())}
                intent = key | {'payload_sha256': 'a' * 64, 'pages': 2, 'locale': 'auto'}
                reserved = ocr('reserve', intent)
                assert reserved.status_code == 200, reserved.text
                assert ocr('reserve', intent).json() == reserved.json()
                assert reserved.json()['receipt']['reserved_credit_units'] == '600000'
                first_attempt = str(uuid4())
                dispatch = ocr('dispatch', key | {'attempt_id': first_attempt, 'uncertain': False})
                assert dispatch.status_code == 200 and dispatch.json()['receipt']['dispatch_permitted'] is True
                assert ocr('dispatch', key | {'attempt_id': first_attempt, 'uncertain': False}).json()['receipt']['dispatch_permitted'] is False
                assert ocr('capture', key | {'result_sha256': 'b' * 64}).status_code == 403
                delivery = ocr('delivery', key | {'pages': 1, 'result_sha256': 'b' * 64})
                assert delivery.status_code == 200, delivery.text
                assert ocr('delivery', key | {'pages': 2, 'result_sha256': 'b' * 64}).status_code == 403
                capture = key | {'result_sha256': 'b' * 64}
                assert ocr('capture', capture).status_code == 503  # committed, response lost
                admin.execute("update public.editorlm_accounts set status='suspended' where id=%s", (user,))
                settled = ocr('capture', capture)
                assert settled.status_code == 200, settled.text
                assert settled.json()['receipt']['charged_credit_units'] == '300000'
                assert ocr('capture', capture).json() == settled.json()
                assert ocr('receipt', key).json()['receipt'] == settled.json()['receipt']
                assert ocr('receipt', key | {'account_id': str(uuid4())}).status_code == 403
                assert admin.execute("select count(*) from public.credit_ledger where operation_key=%s", ('ocr-usage:' + key['id'],)).fetchone() == (1,)
                assert admin.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s', (user,)).fetchone() == (300000, 0)
                # Run the actual OCR-side client through an in-memory HTTPS
                # connection adapter into the real account routes/DB. The
                # production target/parser/credential/receipt code is retained;
                # only the socket is replaced. No provider/document IO exists.
                class LocalAccountConnection:
                    def __init__(self, host, **options):
                        assert host == 'test-account.editorlm.com' and options == {'timeout': 20}
                    def request(self, method, path, *, body, headers):
                        assert method == 'POST' and path.startswith('/internal/ocr-billing/')
                        self.response = client.post(path, content=body, headers=headers)
                    def getresponse(self):
                        return self
                    @property
                    def status(self):
                        return self.response.status_code
                    def read(self, size):
                        return self.response.content[:size]
                    def getheader(self, key, default=None):
                        return self.response.headers.get(key, default)
                    def close(self):
                        pass
                billing = Billing(ocr_deployment, ocr_service, lambda: ocr_token, connection=LocalAccountConnection)
                assert billing.authenticate('synthetic-access') == user
                try:
                    billing.admit(user)
                    raise AssertionError('Suspended account admitted')
                except OcrFault as error:
                    assert error.code == 'azure_ocr_allowance_required'
                admin.execute("update public.editorlm_accounts set status='active' where id=%s", (user,))
                assert billing.admit(user)['consent_action_id'] == str(activation_id)
                second_job = str(uuid4())
                reserved = billing.reserve(user, second_job, 'c' * 64, 2, 'auto')
                assert billing.reserve(user, second_job, 'c' * 64, 2, 'auto') == reserved
                second_attempt, retry_attempt = str(uuid4()), str(uuid4())
                assert billing.dispatch(user, second_job, second_attempt)['dispatch_permitted'] is True
                assert billing.dispatch(user, second_job, second_attempt)['dispatch_permitted'] is False
                # A definitive rejection retains the same hold and price. The
                # rejection receipt may be replayed after the new attempt, but
                # it must never reset that newer dispatch or regrant its permit.
                rejected = billing.reject(user, second_job, second_attempt, 429, 'f' * 64)
                assert billing.receipt(user, second_job)['state'] == 'reserved'
                assert billing.dispatch(user, second_job, retry_attempt)['dispatch_permitted'] is True
                assert billing.reject(user, second_job, second_attempt, 429, 'f' * 64) == rejected
                assert billing.receipt(user, second_job)['state'] == 'dispatched'
                assert billing.dispatch(user, second_job, retry_attempt)['dispatch_permitted'] is False
                assert billing.delivery(user, second_job, 'd' * 64, 1)['recorded'] is True
                ocr_billing.lose_once = True
                try:
                    billing.capture(user, second_job, 'd' * 64)
                    raise AssertionError('Expected lost capture response')
                except OcrFault as error:
                    assert (error.code, error.status) == ('azure_ocr_unavailable', 503)
                admin.execute("update public.editorlm_accounts set status='suspended' where id=%s", (user,))
                settled = billing.capture(user, second_job, 'd' * 64)
                assert settled['charged_credit_units'] == '300000' and billing.receipt(user, second_job) == settled
                assert admin.execute("select count(*) from public.credit_ledger where operation_key=%s", ('ocr-usage:' + second_job,)).fetchone() == (1,)
                admin.execute("update public.editorlm_accounts set status='active' where id=%s", (user,))
                cancelled_job = str(uuid4())
                billing.reserve(user, cancelled_job, 'e' * 64, 2, 'auto')
                cancelled = billing.release(user, cancelled_job, 'not_submitted')
                assert cancelled['charged_credit_units'] == '0'
                assert billing.release(user, cancelled_job, 'not_submitted') == cancelled
                assert admin.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s', (user,)).fetchone() == (600000, 0)
                # Real SQLite journal + actual metadata client/account SQL,
                # with only the OCR provider replaced by an inert fixture.
                class SyntheticOcrProvider:
                    host = 'synthetic.cognitiveservices.azure.com'
                    calls = 0
                    lose_submission = False
                    def submit(self, data, media, locale):
                        assert data == b'synthetic-ocr-payload' and media == 'application/pdf' and locale is None
                        self.calls += 1
                        if self.lose_submission:
                            raise TimeoutError('Synthetic submission response loss')
                        if self.calls == 1:
                            raise OcrFault('azure_ocr_unavailable', 429, 20)
                        return str(uuid4())
                    def poll(self, provider_id):
                        return {'status': 'succeeded', 'analyzeResult': {'modelId': 'prebuilt-read', 'apiVersion': '2024-11-30',
                            'pages': [{'pageNumber': 1, 'lines': [{'content': 'Synthetic OCR result'}]}]}}
                    def delete(self, provider_id):
                        pass
                with TemporaryDirectory(prefix='editorlm_ocr_journal_') as journal_folder:
                    journal_path = Path(journal_folder) / 'jobs.sqlite'
                    now = [1000]
                    ocr_provider = SyntheticOcrProvider()
                    job = str(uuid4())
                    data = b'synthetic-ocr-payload'
                    payload_hash = hashlib.sha256(data).hexdigest()
                    billing.admit(user, job)
                    journal = OcrService(journal_path, ocr_provider, billing, clock=lambda: now[0])
                    try:
                        journal.submit(user, job, data, payload_hash, 1, 'application/pdf')
                        raise AssertionError('Expected synthetic provider rejection')
                    except OcrFault as error:
                        assert error.status == 429
                    original_attempt = journal.owned(user, job)['attempt_id']
                    billing.admit(user, job)  # existing reserved upload admission
                    now[0] += 20
                    journal = OcrService(journal_path, ocr_provider, billing, clock=lambda: now[0])
                    journal.submit(user, job, data, payload_hash, 1, 'application/pdf')
                    assert journal.owned(user, job)['attempt_id'] != original_attempt
                    result = journal.poll(user, job)
                    assert result['status'] == 'succeeded'
                    ocr_billing.lose_once = True
                    try:
                        journal.acknowledge(user, job, result['resultSha256'])
                        raise AssertionError('Expected capture response loss')
                    except OcrFault as error:
                        assert error.status == 503
                    journal = OcrService(journal_path, ocr_provider, billing, clock=lambda: now[0])
                    assert journal.acknowledge(user, job, result['resultSha256']) == {'status': 'acknowledged'}
                    assert journal.poll(user, job) == {'status': 'acknowledged'}
                    assert ocr_provider.calls == 2  # one rejected POST, one accepted POST
                    expenses = ProviderAccounting(journal)
                    operations = expenses.operations()
                    assert {item['state'] for item in operations} == {'rejected', 'succeeded'}
                    assert expenses.totals() == {'unknown_attempts': 2, 'amount_micros_by_currency': {}}
                    for item in operations:
                        receipt = dict(receipt_id=str(uuid4()), attempt_id=item['attempt_id'], currency='USD',
                                       amount_micros=0 if item['state'] == 'rejected' else 1500,
                                       billed_pages=0 if item['state'] == 'rejected' else 1,
                                       evidence_sha256=hashlib.sha256(item['attempt_id'].encode()).hexdigest(),
                                       operator_id=str(uuid4()))
                        assert expenses.record_cost(**receipt) == expenses.record_cost(**receipt)
                    assert expenses.totals() == {'unknown_attempts': 0, 'amount_micros_by_currency': {'USD': '1500'}}
                    # Operator expense receipts never change customer credit.
                    assert admin.execute("select count(*) from public.credit_ledger where operation_key=%s", ('ocr-usage:' + job,)).fetchone() == (1,)
                    assert admin.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s', (user,)).fetchone() == (900000, 0)
                    # Operator recovery binds existing operations or confirmed
                    # failure to the exact durable attempt; never another POST.
                    for decision in ('operation_found', 'not_accepted'):
                        recovery_job = str(uuid4())
                        ocr_provider.lose_submission = True
                        try:
                            journal.submit(user, recovery_job, data, payload_hash, 1, 'application/pdf')
                            raise AssertionError('Expected uncertain submission')
                        except OcrFault as error:
                            assert error.code == 'azure_ocr_submission_unknown'
                        finally:
                            ocr_provider.lose_submission = False
                        attempt = journal.owned(user, recovery_job)['attempt_id']
                        assert billing.receipt(user, recovery_job)['state'] == 'uncertain'
                        recovery = Reconciliation(journal)
                        proposal = dict(receipt_id=str(uuid4()), owner=user, job_id=recovery_job, attempt_id=attempt,
                                        payload_sha256=payload_hash, pages=1, operator_id=str(uuid4()),
                                        evidence_sha256=hashlib.sha256(attempt.encode()).hexdigest(), decision=decision,
                                        provider_id=str(uuid4()) if decision == 'operation_found' else None)
                        recorded = recovery.decide(**proposal)
                        assert recovery.decide(**proposal) == recorded
                        if decision == 'operation_found':
                            recovered = journal.poll(user, recovery_job)
                            assert billing.receipt(user, recovery_job)['state'] == 'uncertain'
                            assert journal.acknowledge(user, recovery_job, recovered['resultSha256']) == {'status': 'acknowledged'}
                            assert billing.receipt(user, recovery_job)['charged_credit_units'] == '300000'
                        else:
                            ocr_billing.lose_release_once = True
                            try:
                                recovery.resume(user, recovery_job)
                                raise AssertionError('Expected lost release response')
                            except OcrFault as error:
                                assert error.status == 503
                            assert not ocr_billing.lose_release_once, 'Release failed before the intended post-commit reply loss'
                            journal = OcrService(journal_path, ocr_provider, billing, clock=lambda: now[0])
                            assert Reconciliation(journal).resume(user, recovery_job)['status'] == 'failed'
                            assert billing.receipt(user, recovery_job)['charged_credit_units'] == '0'
                            assert billing.receipt(user, recovery_job)['outcome'] == 'reconciled_failure'
                            assert admin.execute("select count(*) from public.credit_ledger where operation_key=%s",
                                                 ('ocr-usage:' + recovery_job,)).fetchone() == (0,)
                    unsent = str(uuid4())
                    with patch.object(billing, 'dispatch', side_effect=OcrFault('azure_ocr_unavailable', 503)):
                        try:
                            journal.submit(user, unsent, data, payload_hash, 1, 'application/pdf')
                            raise AssertionError('Expected stalled financial authorization')
                        except OcrFault as error:
                            assert error.status == 503
                    attempt = journal.owned(user, unsent)['attempt_id']
                    recovery = Reconciliation(journal)
                    recovery.decide(receipt_id=str(uuid4()), owner=user, job_id=unsent, attempt_id=attempt,
                                    payload_sha256=payload_hash, pages=1, operator_id=str(uuid4()),
                                    evidence_sha256=hashlib.sha256(attempt.encode()).hexdigest(), decision='not_accepted')
                    assert recovery.resume(user, unsent)['status'] == 'failed'
                    assert billing.receipt(user, unsent)['outcome'] == 'not_submitted'
                    assert ocr_provider.calls == 4
                    assert admin.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                                         (user,)).fetchone() == (1200000, 0)
                    # The real existing SQL admin role/MFA gate protects both
                    # preview and confirmation, including receipt replays.
                    try:
                        billing.authenticate_operator('synthetic-access')
                        raise AssertionError('Ordinary user became operator')
                    except OcrFault as error:
                        assert error.code == 'azure_ocr_operator_required'
                    admin.execute('insert into public.editorlm_admins(account_id) values(%s)',(user,))
                    try:
                        try:
                            billing.authenticate_operator('synthetic-access')
                            raise AssertionError('Administrator without MFA became operator')
                        except OcrFault as error:
                            assert error.code == 'azure_ocr_operator_required'
                        admin_mfa[0]=True
                        assert billing.authenticate_operator('synthetic-access') == user
                        operator_job=str(uuid4());ocr_provider.lose_submission=True
                        try:
                            journal.submit(user,operator_job,data,payload_hash,1,'application/pdf')
                            raise AssertionError('Expected synthetic uncertain submission')
                        except OcrFault as error:
                            assert error.code == 'azure_ocr_submission_unknown'
                        finally:ocr_provider.lose_submission=False
                        actions=OperatorActions(journal,confirmation_seconds=60)
                        preview=actions.preview('synthetic-access',job_id=operator_job,decision='not_accepted',provider_id=None,
                                                evidence_sha256=hashlib.sha256(operator_job.encode()).hexdigest(),evidence_verified=True)
                        admin_mfa[0]=False
                        try:
                            actions.apply('synthetic-access',preview_id=preview['id'],confirmed_digest=preview['digest'])
                            raise AssertionError('Confirmation bypassed revoked MFA')
                        except OcrFault as error:
                            assert error.code == 'azure_ocr_operator_required'
                        assert billing.receipt(user,operator_job)['state']=='uncertain'
                        admin_mfa[0]=True
                        applied=actions.apply('synthetic-access',preview_id=preview['id'],confirmed_digest=preview['digest'])
                        assert applied['status']=='failed' and billing.receipt(user,operator_job)['state']=='released'
                        admin.execute('update public.editorlm_admins set enabled=false where account_id=%s',(user,))
                        try:
                            actions.apply('synthetic-access',preview_id=preview['id'],confirmed_digest=preview['digest'])
                            raise AssertionError('Receipt replay bypassed revoked administrator')
                        except OcrFault as error:
                            assert error.code == 'azure_ocr_operator_required'
                    finally:
                        admin.execute('delete from public.editorlm_admins where account_id=%s',(user,));admin_mfa[0]=False
                    assert ocr_provider.calls==5
                    assert admin.execute('select used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s',
                                         (user,)).fetchone() == (1200000,0)
                    assert b'synthetic-access' not in journal_path.read_bytes()
                    assert b'synthetic-ocr-payload' not in journal_path.read_bytes()
                    assert b'Synthetic OCR result' not in journal_path.read_bytes()
        finally:
            admin.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
            admin.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))
    print('PASS local website registration and credit trial: consent, configured grant, lost reply, single redemption, cloud entry and handoff, metadata-only OCR consent admission, no Paddle')


if __name__ == '__main__':
    from local_postgres_test import disposable_connection_budget
    with disposable_connection_budget(sys.argv[2]):
        main()
