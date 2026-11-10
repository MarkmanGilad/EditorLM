"""Operator-only control operations. No Supabase/Azure credential is accepted.

Executed over the already authenticated Azure RunCommand channel. Uses only the
existing local Coder operator token. Returns bounded identity/health metadata,
never account/agent credentials, project files or chat content.
"""
import json
import os
from pathlib import Path
import subprocess
import sqlite3
import sys
import time

sys.path.insert(0, '/opt/editorlm-control')
from workspace_control import Coder, Azure, checked_uuid

EMAILS = {
    'markman.gilad@gmail.com', 'markman@mt-law.co.il', 'gilad.markman@weizmann.ac.il',
    'gal@markman.co.il', 'mazor@mt-law.co.il', 'hadad@mt-law.co.il',
    'morancohen1590@gmail.com', 'tomer1972@gmail.com', 'nivh@taniv.com',
    'orly@markman.co.il',
}
ROOT = Path('/srv/editorlm/control-workspaces')
PROOFS = Path('/root/editorlm-local-reset-bindings')
UNIT = 'editorlm-workspace-control'
OCR_CONFIG = Path('/etc/editorlm-ocr-trial/config.json')
OCR_STATE = Path('/srv/editorlm/ocr-trial')


def ocr_account_data(ids, delete=False):
    """Remove only reviewed, settled OCR identities; never contact the provider."""
    for account in ids: checked_uuid(account)
    slots = ','.join('?' for _ in ids)
    if not OCR_CONFIG.exists():
        check(not OCR_STATE.exists(), 'ocr_configuration_missing_review_required')
        return
    config = read(OCR_CONFIG)
    check(Path(config['stateDirectory']).resolve() == OCR_STATE.resolve()
          and not OCR_STATE.is_symlink(), 'ocr_state_path_invalid')
    remaining_accounts = [account for account in config['accounts'] if account not in ids]
    check(remaining_accounts, 'ocr_last_account_requires_operator_shutdown')
    databases = [('jobs.sqlite', [('jobs', "state not in ('acknowledged','delivered','failed')")]),
                 ('trial.sqlite', [('trial_pages', "state not in ('completed','released')"), ('trial_consent', None)])]
    # Preflight both databases before any write. Recheck under each write lock.
    for mutate in ([False, True] if delete else [False]):
        for filename, tables in databases:
            path = OCR_STATE / filename
            if not path.exists():
                continue
            check(not path.is_symlink(), 'ocr_state_path_invalid')
            db = sqlite3.connect('file:' + str(path) + ('?mode=rw' if mutate else '?mode=ro'), uri=True, timeout=10)
            try:
                db.execute('BEGIN IMMEDIATE' if mutate else 'BEGIN')
                for table, unsettled in tables:
                    if unsettled:
                        check(not db.execute(f'SELECT 1 FROM {table} WHERE owner IN ({slots}) AND ({unsettled}) LIMIT 1',ids).fetchone(),
                              'ocr_work_unsettled_no_reset')
                if mutate:
                    for table, _ in tables:
                        db.execute(f'DELETE FROM {table} WHERE owner IN ({slots})',ids)
                        check(not db.execute(f'SELECT 1 FROM {table} WHERE owner IN ({slots}) LIMIT 1',ids).fetchone(),
                              'ocr_cleanup_not_verified')
                db.commit()
            finally: db.close()
    if delete:
        limits = {key:value for key,value in config.get('accountPageLimits', {}).items() if key not in ids}
        changed = remaining_accounts != config['accounts'] or limits != config.get('accountPageLimits', {})
        if changed:
            check(read(OCR_CONFIG) == config, 'ocr_configuration_changed_retry_review')
            info = OCR_CONFIG.stat(); config['accounts'] = remaining_accounts
            if 'accountPageLimits' in config: config['accountPageLimits'] = limits
            temp = OCR_CONFIG.with_suffix('.reset-new')
            with temp.open('x') as stream:
                os.fchmod(stream.fileno(), info.st_mode & 0o777)
                os.fchown(stream.fileno(), info.st_uid, info.st_gid)
                json.dump(config,stream); stream.flush(); os.fsync(stream.fileno())
            os.replace(temp,OCR_CONFIG)
        # Retry the reload after an uncertain response even if config was saved.
        if subprocess.run(['systemctl','is-active','--quiet','editorlm-ocr-trial'],capture_output=True).returncode == 0:
            check(subprocess.run(['systemctl','kill','--kill-who=main','--signal=HUP','editorlm-ocr-trial'],capture_output=True).returncode == 0,
                  'ocr_configuration_reload_pending')


def check(value, message):
    if not value:
        raise RuntimeError(message)


def read(path):
    check(not path.is_symlink(), 'private_path_invalid')
    return json.loads(path.read_text())


def save(path, value):
    check(not path.is_symlink() and not path.parent.is_symlink(), 'private_path_invalid')
    temporary = path.with_suffix('.local-reset-new')
    check(not temporary.exists(), 'private_write_conflict')
    with temporary.open('x') as stream:
        os.chmod(temporary, 0o600)
        json.dump(value, stream)
        stream.flush(); os.fsync(stream.fileno())
    os.replace(temporary, path)


def active():
    return subprocess.run(['systemctl', 'is-active', '--quiet', UNIT], capture_output=True).returncode == 0


def stable(uid):
    for path in ROOT.glob('*.json'):
        item = read(path)
        legacy_ready = item.get('lifecycle') is None and item.get('status') == 'ready' and item.get('bootstrapped') is True
        check(legacy_ready or item.get('lifecycle') in ('active', 'sleeping') and item.get('status') in ('ready', 'pending')
              and (item['userId'] == uid or item['lifecycle'] == 'sleeping' or item['status'] == 'ready'),
              'fleet_operation_in_progress_no_reset')


def workspace_summary(value):
    return {key: value[key] for key in ('id', 'name', 'owner_id', 'template_id')} | {
        'latest_build': {'id': value['latest_build']['id'], 'status': value['latest_build']['status'],
                         'job': {'status': value['latest_build']['job']['status']}}}


def ordinary(owner, email):
    return (owner['email'].casefold() == email and owner['login_type'] == 'oidc'
            and not owner.get('is_service_account', False)
            and all(role['name'] in ('member', 'organization-member') for role in owner['roles']))


def call(coder, method, route, body=None):
    status, _, value = coder.http.call(method, 'http://127.0.0.1:3000/api/v2' + route,
                                      headers={'Coder-Session-Token': coder.token}, body=body)
    return status, value


def user_absent(coder, user_id):
    # Pinned Coder retains deleted users in direct-ID lookup; its complete live
    # member list excludes them. Do not infer absence from an incomplete page.
    value = coder.call('GET', '/users?limit=0')
    check(value.get('count') == len(value['users']), 'coder_user_inventory_incomplete')
    return all(user['id'] != user_id for user in value['users'])


def metadata(uid, email):
    peer_states = [{key: item.get(key) for key in ('userId', 'status', 'lifecycle', 'bootstrapped')}
                   for item in (read(path) for path in ROOT.glob('*.json')) if item['userId'] != uid]
    try:
        stable(uid); fleet_stable = True
    except RuntimeError:
        fleet_stable = False
    coder = Coder()
    matches = [user for user in coder.call('GET', '/users')['users'] if user['email'].casefold() == email]
    check(len(matches) <= 1, 'coder_email_ambiguous')
    owner = matches[0] if matches else None
    check(owner is None or ordinary(owner, email), 'coder_owner_privileged_or_invalid')
    spaces = [item for item in coder.call('GET', '/workspaces')['workspaces']
              if owner is not None and item['owner_id'] == owner['id']]
    path = ROOT / (uid + '.json')
    record = read(path) if path.exists() else None
    existing_proof = read(PROOFS / (uid + '.json')) if (PROOFS / (uid + '.json')).exists() else None
    if owner is None and existing_proof and existing_proof.get('userDeletionStarted'):
        check(user_absent(coder, existing_proof['coderUser']), 'coder_user_delete_not_verified')
        existing_proof['userAbsent'] = True; save(PROOFS / (uid + '.json'), existing_proof)
    if record:
        check(record['userId'] == uid and record['email'] == email, 'binding_identity_invalid')
        check(owner is not None or existing_proof and (existing_proof.get('userAbsent') or existing_proof.get('userDeletionStarted')),
              'binding_identity_invalid')
        status, workspace = call(coder, 'GET', '/workspaces/' + checked_uuid(record['workspaceId']))
        if status in (404, 410) and existing_proof and existing_proof['workspace'] == record['workspaceId']:
            check(owner is None or existing_proof['coderUser'] == owner['id'], 'coder_identity_replaced')
            existing_proof['workspaceAbsent'] = True
            save(PROOFS / (uid + '.json'), existing_proof)
        check(status == 200 and workspace['owner_id'] == (owner['id'] if owner else existing_proof['coderUser'])
              and workspace['name'] == 'my-workspace' or status in (404, 410) and existing_proof and existing_proof.get('workspaceAbsent'),
              'workspace_identity_invalid')
        safe = {key: record.get(key) for key in ('userId', 'email', 'workspaceId', 'vmName',
                                                'computeOwnerId', 'bootstrapped', 'status', 'lifecycle')}
        if safe['computeOwnerId'] is None:
            safe.pop('computeOwnerId')
        workspace = workspace_summary(workspace) if status == 200 else None
    else:
        safe, workspace = None, None
    safe_owner = ({key: owner.get(key) for key in ('id', 'email', 'username', 'login_type', 'roles', 'is_service_account')}
                  if owner is not None else None)
    result = {'record': safe, 'owner': safe_owner, 'workspace': workspace,
              'workspaces': [workspace_summary(item) for item in spaces], 'active': active(),
              'stable': fleet_stable, 'peerStates': peer_states}
    proof_path = PROOFS / (uid + '.json')
    if not proof_path.exists():
        save(proof_path, {'account': uid, 'email': email, 'workspace': record['workspaceId'] if record else None,
                          'coderUser': owner['id'] if owner else None})
    else:
        proof = read(proof_path)
        check(proof['account'] == uid and proof['email'] == email, 'operator_binding_changed')
        if owner is not None:
            check(proof['coderUser'] == owner['id'], 'coder_identity_replaced')
    return result


def verified_history(ids, email, *, allow_forgotten=False):
    for account in ids:
        checked_uuid(account)
        check(not (ROOT / (account + '.json')).exists(), 'historical_workspace_still_bound')
        path = PROOFS / (account + '.json')
        if allow_forgotten and not path.exists():
            continue
        proof = read(path)
        check(proof['account'] == account and proof['email'] == email, 'historical_binding_identity_invalid')
        check((proof['workspace'] is None or proof.get('workspaceAbsent'))
              and (proof['coderUser'] is None or proof.get('userAbsent')), 'historical_cloud_cleanup_unverified')


def run(operation, uid, email, previous=None):
    checked_uuid(uid); check(email in EMAILS, 'email_not_approved')
    previous = previous or []
    check(isinstance(previous, list) and len(previous) < 100 and len(set(previous)) == len(previous)
          and uid not in previous, 'historical_identity_scope_invalid')
    for account in previous: checked_uuid(account)
    check(os.getuid() == 0, 'private_control_operator_required')
    os.umask(0o077)
    PROOFS.mkdir(mode=0o700, exist_ok=True); check(not PROOFS.is_symlink(), 'private_path_invalid')
    if operation == 'verify-history':
        verified_history(previous, email)
        ocr_account_data([uid, *previous])
        return {'verified': True}
    if operation == 'purge-history-data':
        verified_history([uid, *previous], email)
        ocr_account_data([uid, *previous], delete=True)
        return {'purged': True}
    if operation == 'forget-history':
        check(active() and not (PROOFS / 'maintenance.json').exists(), 'controller_restore_required')
        ids = [uid, *previous]
        verified_history(ids, email, allow_forgotten=True)
        for account in ids:
            path = PROOFS / (account + '.json')
            check(not path.is_symlink(), 'private_path_invalid')
            path.unlink(missing_ok=True)
        return {'forgotten': True}
    if operation == 'metadata':
        return metadata(uid, email)
    proof = read(PROOFS / (uid + '.json'))
    check(proof['account'] == uid and proof['email'] == email, 'operator_binding_changed')
    if operation == 'stop-controller':
        stable(uid)
        lease = PROOFS / 'maintenance.json'
        if lease.exists():
            check(read(lease).get('account') == uid, 'another_reset_owns_maintenance')
        else:
            with lease.open('x') as stream:
                os.chmod(lease, 0o600); json.dump({'account': uid, 'email': email}, stream)
        check(subprocess.run(['systemctl', 'stop', UNIT], capture_output=True, timeout=40).returncode == 0,
              'controller_stop_failed')
        check(not active(), 'controller_not_stopped')
        return metadata(uid, email)
    if operation == 'start-controller':
        lease = PROOFS / 'maintenance.json'
        check(not lease.exists() or read(lease).get('account') == uid, 'another_reset_owns_maintenance')
        check(subprocess.run(['systemctl', 'start', UNIT], capture_output=True, timeout=40).returncode == 0,
              'controller_start_failed')
        lease.unlink(missing_ok=True)
        return {'active': active()}
    check(not active(), 'controller_must_be_stopped')
    check(read(PROOFS / 'maintenance.json').get('account') == uid, 'reset_maintenance_owner_mismatch')
    if operation == 'mark-sleeping':
        path = ROOT / (uid + '.json')
        if path.exists():
            record = read(path)
            check(record['userId'] == uid and record['workspaceId'] == proof['workspace'], 'binding_identity_invalid')
            azure = Azure()
            status = azure.vm(record['vmName'])[0]
            check(status == 404 or status == 200 and azure.power(record) == 'deallocated', 'compute_not_released')
            record.update(status='pending', lifecycle='sleeping', computeReserved=False)
            save(path, record)
        return {'released': True}
    if operation == 'cleanup-binding':
        check((proof['workspace'] is None or proof.get('workspaceAbsent'))
              and (proof['coderUser'] is None or proof.get('userAbsent')), 'coder_cleanup_not_verified')
        path = ROOT / (uid + '.json')
        if path.exists():
            value = read(path)
            check(value['userId'] == uid and value['workspaceId'] == proof['workspace'], 'binding_identity_invalid')
            path.unlink()
        for path in (ROOT / 'downloads').glob('*.json'):
            if read(path).get('userId') == uid:
                path.unlink()
        return {'bindingRemoved': True}
    check(operation in ('delete-workspace', 'delete-coder-user'), 'operation_not_allowed')
    coder = Coder()
    owner_id, workspace_id = proof['coderUser'], proof['workspace']
    check(owner_id is not None, 'no_reviewed_coder_owner')
    status, owner = call(coder, 'GET', '/users/' + checked_uuid(owner_id))
    if status in (404, 410):
        check(operation == 'delete-coder-user', 'owner_absent_before_workspace_cleanup')
        proof['userAbsent'] = True; save(PROOFS / (uid + '.json'), proof)
        return {'userAbsent': True}
    check(status == 200 and ordinary(owner, email), 'coder_owner_changed')
    spaces = [item for item in coder.call('GET', '/workspaces')['workspaces'] if item['owner_id'] == owner_id]
    check(all(item['id'] == workspace_id for item in spaces) and len(spaces) <= 1, 'unexpected_owned_workspaces')
    if operation == 'delete-workspace':
        status, value = call(coder, 'GET', '/workspaces/' + checked_uuid(workspace_id))
        check(status in (200, 404, 410), 'workspace_check_failed')
        if status == 200:
            check(value['owner_id'] == owner_id, 'workspace_owner_changed')
            if value['latest_build']['status'] not in ('deleted', 'deleting'):
                check(call(coder, 'POST', '/workspaces/' + workspace_id + '/builds', {'transition': 'delete'})[0] in (200, 201, 202),
                      'workspace_delete_failed')
            for _ in range(90):
                status, value = call(coder, 'GET', '/workspaces/' + workspace_id)
                if status in (404, 410) or status == 200 and value['latest_build']['status'] == 'deleted':
                    proof['workspaceAbsent'] = True; save(PROOFS / (uid + '.json'), proof)
                    return {'workspaceAbsent': True}
                check(status == 200 and value['latest_build']['job']['status'] not in ('failed', 'canceled'),
                      'workspace_delete_failed')
                time.sleep(2)
            raise RuntimeError('workspace_delete_pending')
        proof['workspaceAbsent'] = True; save(PROOFS / (uid + '.json'), proof)
        return {'workspaceAbsent': True}
    check(not spaces, 'owned_workspace_still_exists')
    proof['userDeletionStarted'] = True; save(PROOFS / (uid + '.json'), proof)
    check(call(coder, 'DELETE', '/users/' + owner_id)[0] == 200, 'coder_user_delete_failed')
    check(user_absent(coder, owner_id), 'coder_user_delete_not_verified')
    proof['userAbsent'] = True; save(PROOFS / (uid + '.json'), proof)
    return {'userAbsent': True}
