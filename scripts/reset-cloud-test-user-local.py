"""Windows operator reset: Supabase/Azure credentials stay on this computer.

Only scoped metadata and Coder/controller operations use Azure RunCommand. Uses
the shared tested reset guards/sequence; no credentials are copied to the host.
"""
import argparse
import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('reset_common', ROOT / 'scripts/reset-cloud-test-user.py')
r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)


def child(args, *, env=None, timeout=180):
    result = subprocess.run(args, cwd=ROOT, env=env, capture_output=True, text=True,
                            timeout=timeout, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    r.require(result.returncode == 0, 'operator_command_failed_sensitive_diagnostics_withheld')
    return result.stdout


def previous_accounts(folder, email, uid, actor):
    """Closed registration identities are proved by operator receipts, not guesses.

    Never infer account IDs from e-mail fragments, audit prose, or unrelated data.
    In-progress receipts must be resumed before resetting another registration.
    """
    found = []
    for path in sorted(folder.glob('*.json')):
        r.require(not path.is_symlink(), 'private_path_invalid')
        value = json.loads(path.read_text())
        plan = value.get('plan', {})
        if plan.get('email') != email or plan.get('account') == uid:
            continue
        account = r.uuid(plan['account'])
        r.require(path.stem == account and plan.get('operator') == actor
                  and value.get('review') == r.fingerprint(plan), 'historical_receipt_invalid')
        r.require(value.get('state') == 'complete'
                  and set(value.get('deletedResources', [])) == {item['id'] for item in plan['resources']}
                  and (plan['coderUser'] is None or value.get('coderDeletionStarted') is True),
                  'historical_reset_incomplete_resume_first')
        found.append(account)
        found.extend(plan.get('previousAccounts', []))
    return sorted(r.reset_account_ids(uid, sorted(set(found)))[1:])


class LocalCoder:
    def __init__(self, backend): self.backend = backend
    def call(self, method, route, body=None):
        status, value = self.backend.coder_status(method, route, body)
        r.require(200 <= status < 300, 'coder_request_failed')
        return value


class LocalBackend(r.Backend):
    def __init__(self, email, uid, actor):
        import requests
        self.actor, self.uid, self.email = r.uuid(actor), r.uuid(uid), email
        self.session = requests.Session(); self.session.trust_env = False
        self.cli = ROOT / '.test-runtime/supabase-cli-2.116.0/supabase.exe'
        self.azpython = ROOT / '.test-runtime/azure-cli/Scripts/python.exe'
        r.require(self.cli.is_file() and self.azpython.is_file(), 'existing_operator_runtimes_required')
        self.env = {**os.environ, 'AZURE_CONFIG_DIR': str(Path(os.environ['LOCALAPPDATA']) / 'EditorLM/cloud-operator/azure-admin'),
                    'AZURE_CORE_COLLECT_TELEMETRY': 'no', 'SUPABASE_TELEMETRY_DISABLED': 'true'}
        token = json.loads(child([str(self.azpython), '-m', 'azure.cli', 'account', 'get-access-token',
                                 '--resource', 'https://management.azure.com/', '--output', 'json'], env=self.env))
        self.arm_token = token['accessToken']; self.arm_expires = float(token['expires_on'])
        keys = json.loads(child([str(self.cli), 'projects', 'api-keys', '--project-ref', r.PROJECT, '--output', 'json']))
        key = next((item['api_key'] for item in keys if item.get('name') == 'service_role'), None)
        r.require(key is not None, 'existing_auth_administrator_key_missing')
        self.config = {'authAdminKey': key}
        self.coder = LocalCoder(self)
        self.meta = self.remote('metadata')

    def azure_token(self):
        r.require(self.arm_expires > time.time() + 90, 'azure_operator_token_expired_or_expiring')
        return self.arm_token

    def remote(self, operation, previous=None):
        source = base64.b64encode((ROOT / 'scripts/cloud-test-reset-control.py').read_bytes()).decode()
        args = base64.b64encode(json.dumps([operation, self.uid, self.email, previous or []]).encode()).decode()
        script = f"""set -eu
/usr/bin/python3 - <<'PY'
import base64,contextlib,io,json
ns={{'__name__':'private_reset_control'}}
try:
 with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):
  exec(compile(base64.b64decode('{source}'),'private-reset-control','exec'),ns)
  result=ns['run'](*json.loads(base64.b64decode('{args}')))
 value={{'ok':True,'result':result}}
except BaseException as error:
 message=str(error)
 value={{'ok':False,'error':message if message.replace('_','').isalnum() and len(message)<120 else 'private_control_operation_failed'}}
print('EDITORLM_LOCAL_RESET:'+base64.b64encode(json.dumps(value).encode()).decode())
PY
"""
        # Contains code and approved identities only. No access token/key/password.
        folder = ROOT / '.test-runtime'; folder.mkdir(exist_ok=True)
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', suffix='.sh', prefix='local-reset-', dir=folder,
                                         delete=False) as stream:
            stream.write(script); path = Path(stream.name)
        try:
            raw = child([str(self.azpython), '-m', 'azure.cli', 'vm', 'run-command', 'invoke',
                         '--subscription', '0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce', '--resource-group', 'rg-editorlm-cloud-pilot',
                         '--name', 'editorlm-control', '--command-id', 'RunShellScript', '--scripts', '@' + str(path),
                         '--output', 'json', '--only-show-errors'], env=self.env, timeout=330)
            messages = '\n'.join(item['message'] for item in json.loads(raw)['value'])
            import re
            matches = re.findall(r'EDITORLM_LOCAL_RESET:([A-Za-z0-9+/=]+)', messages)
            r.require(len(matches) == 1, 'control_result_unknown_check_receipt_before_retry')
            value = json.loads(base64.b64decode(matches[0]))
            r.require(value['ok'], value.get('error', 'private_control_operation_failed'))
            return value['result']
        finally:
            path.unlink(missing_ok=True)

    def refresh(self): self.meta = self.remote('metadata')
    def has_record(self, uid): return self.meta['record'] is not None
    def record(self, uid):
        r.require(uid == self.uid and self.meta['record'] is not None, 'binding_identity_invalid')
        return self.meta['record']

    def sql(self, text):
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', suffix='.sql', prefix='local-reset-',
                                         dir=ROOT / '.test-runtime', delete=False) as stream:
            stream.write(text); path = Path(stream.name)
        try:
            raw = child([str(self.cli), 'db', 'query', '--linked', '--project-ref', r.PROJECT,
                         '--workdir', str(ROOT / 'gateway'), '--output', 'json', '--file', str(path)])
            value = json.loads(raw); rows = value.get('rows') if isinstance(value, dict) else value
            if rows is None: return []
            r.require(isinstance(rows, list), 'database_response_invalid')
            return [row['json_build_object'] if set(row) == {'json_build_object'} else row for row in rows]
        finally: path.unlink(missing_ok=True)

    def service(self, action):
        if action == 'is-active': return self.meta['active']
        if action == 'stop': self.meta = self.remote('stop-controller')
        elif action == 'start': self.meta['active'] = self.remote('start-controller')['active']
        else: raise r.Refused('service_action_invalid')

    def stable_fleet(self, target=None): r.require(self.meta['stable'], 'fleet_operation_in_progress_no_reset')

    def verify_history(self, previous):
        r.require(self.remote('verify-history', previous)['verified'], 'historical_cloud_cleanup_unverified')

    def purge_history_data(self, previous):
        r.require(self.remote('purge-history-data', previous)['purged'], 'historical_data_cleanup_pending')

    def verify_coder(self, plan):
        owner = self.meta['owner']
        if owner is None:
            r.require(plan['coderUser'] is None or plan.get('coderDeletionStarted') is True, 'coder_owner_missing_unreviewed')
            return
        r.require(owner['id'] == plan['coderUser'] and owner['email'].casefold() == self.email
                  and r.ordinary_coder(owner), 'coder_identity_changed')
        r.require(all(item['id'] == plan['workspace'] for item in self.meta['workspaces'])
                  and len(self.meta['workspaces']) <= 1, 'unexpected_owned_workspaces')

    def park(self, plan):
        super().park(plan)
        self.remote('mark-sleeping')

    def coder_status(self, method, route, body=None):
        owner, space = self.meta['owner'], self.meta['workspace']
        if method == 'GET':
            if route == '/users': return 200, {'users': [owner] if owner else []}
            if route.startswith('/workspaces?'): return 200, {'workspaces': self.meta['workspaces']}
            if route.startswith('/users/'):
                return (200, owner) if owner and route == '/users/' + owner['id'] else (404, None)
            if route.startswith('/workspaces/'):
                return (200, space) if space and route == '/workspaces/' + space['id'] else (404, None)
        if method == 'POST' and space and route == '/workspaces/' + space['id'] + '/builds' and body == {'transition':'delete'}:
            r.require(self.remote('delete-workspace')['workspaceAbsent'], 'workspace_delete_not_verified')
            self.meta.update(workspace=None, workspaces=[])
            return 201, {}
        if method == 'DELETE' and owner and route == '/users/' + owner['id']:
            r.require(self.remote('delete-coder-user')['userAbsent'], 'coder_user_delete_not_verified')
            self.meta['owner'] = None
            return 200, None
        raise r.Refused('coder_route_not_in_reviewed_scope')


def main(argv=None):
    selected = list(sys.argv[1:] if argv is None else argv)
    if '--credit-sandbox' in selected:
        from credit_sandbox_reset import main as credit_reset, shared as credit_shared
        selected.remove('--credit-sandbox')
        try:
            return credit_reset(selected)
        except credit_shared.Refused as error:
            raise r.Refused(str(error)) from None
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--email', choices=sorted(r.APPROVED_EMAILS), default=r.TEST_EMAIL)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--account'); parser.add_argument('--review'); parser.add_argument('--confirm-email')
    parser.add_argument('--confirm-data-deletion', action='store_true')
    parser.add_argument('--confirm-controller-maintenance', action='store_true')
    args = parser.parse_args(argv); r.EMAIL = args.email
    folder = Path(os.environ['LOCALAPPDATA']) / 'EditorLM/cloud-operator/reset-receipts'
    folder.mkdir(parents=True, exist_ok=True)
    actor = 'bdc39d60-675c-44b1-9963-f98e9b89a52a'
    # Read-only identity lookup, no new secret storage or host credential export.
    cli = ROOT / '.test-runtime/supabase-cli-2.116.0/supabase.exe'
    if args.apply:
        r.require(args.confirm_email == args.email and args.confirm_data_deletion and args.confirm_controller_maintenance,
                  'explicit_reset_confirmations_required')
        uid = r.uuid(args.account); path = folder / (uid + '.json')
        receipt = json.loads(path.read_text())
        r.require(receipt['plan']['email'] == args.email and receipt['plan']['operator'] == actor
                  and args.review == receipt['review'] == r.fingerprint(receipt['plan']), 'review_fingerprint_mismatch')
        r.require(receipt['plan'].get('resetContract') == r.RESET_CONTRACT, 'full_reset_requires_new_preview')
    else:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', suffix='.sql', dir=ROOT / '.test-runtime', delete=False) as stream:
            stream.write(r.account_query()); query = Path(stream.name)
        try:
            result = json.loads(child([str(cli), 'db', 'query', '--linked', '--project-ref', r.PROJECT,
                                       '--workdir', str(ROOT / 'gateway'), '--output', 'json', '--file', str(query)]))
            rows = result.get('rows') if isinstance(result,dict) else result
            r.require(isinstance(rows,list) and len(rows)==1,'test_identity_absent_or_ambiguous')
            row=rows[0]['json_build_object'];r.validate_account(row);uid=row['id'];path=folder/(uid+'.json')
        finally: query.unlink(missing_ok=True)
    backend=LocalBackend(args.email,uid,actor)
    if not args.apply:
        previous_ids=previous_accounts(folder,args.email,uid,actor)
        backend.verify_history(previous_ids)
        backend.sql('begin;' + r.purge_guard_sql(uid,actor,previous_ids) + 'commit;')
        plan=backend.inventory(uid);plan.update(balance=row['balance'],licenses=row['licenses'],operator=actor,
                                               resetContract=r.RESET_CONTRACT,previousAccounts=previous_ids)
        if path.exists():
            previous=json.loads(path.read_text());r.require(previous['state']=='reviewed' and not previous.get('deletedResources'),
                                                         'existing_receipt_resume_or_operator_review_required')
        receipt={'plan':plan,'review':r.fingerprint(plan),'action':str(uuid4()),'state':'reviewed'}
        r.private_save(path,receipt);print(json.dumps(receipt,indent=2));return
    def persist(value):
        if value['state']=='cloud-cleaned': backend.remote('cleanup-binding')
        r.private_save(path,value)
    r.reset(backend,receipt,persist)
    # Keep the resumable identity journal until both purge and service restoration
    # succeeded. Completion evidence contains no e-mail or account/resource IDs.
    r.require(backend.remote('forget-history',receipt['plan']['previousAccounts'])['forgotten'],
              'reset_binding_cleanup_pending')
    completed = folder / 'completed'; completed.mkdir(exist_ok=True)
    r.private_save(completed / (r.uuid(receipt['action']) + '.json'),
                   {'state':'complete','resetContract':r.RESET_CONTRACT,'review':receipt['review']})
    for account in r.reset_account_ids(uid,receipt['plan']['previousAccounts']):
        old = folder / (account + '.json')
        r.require(old.parent.resolve() == folder.resolve() and not old.is_symlink(), 'private_path_invalid')
        old.unlink(missing_ok=True)
    print(json.dumps({'state':receipt['state'],'account':uid,'email':args.email,'credentialsStayedLocal':True}))


if __name__=='__main__':
    try: main()
    except Exception as error:
        print('Reset stopped: '+(str(error) if isinstance(error,r.Refused) else 'private_operation_failed_diagnostics_withheld'),file=sys.stderr)
        sys.exit(1)
