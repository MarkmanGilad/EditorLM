"""Shared guarded reset sequence and SQL. Use Reset-Cloud-Test-User.ps1.

The local launcher keeps Supabase/Azure credentials on the operator computer.
This module has no standalone credential-reading or host credential-storage mode.
Apply requires the reviewed fingerprint, identity, data-deletion and brief
controller-maintenance confirmations. Apply blocks the account and releases
only its reviewed VM before deleting it; this explicit reset interrupts test work.
Accounting/audit history is retained; only this email's trial eligibility is reset.
"""
import argparse
import fnmatch
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
from uuid import UUID, uuid4

EMAIL = 'markman.gilad@gmail.com'
TEST_EMAIL = EMAIL
APPROVED_EMAILS = frozenset((TEST_EMAIL, 'markman@mt-law.co.il'))
PROJECT = 'kggaqypblwbpttlovtns'
AUTH = f'https://{PROJECT}.supabase.co/auth/v1/admin/users/'
SCOPE = '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot'
RECORDS = Path('/srv/editorlm/control-workspaces')
JOURNALS = Path('/root/editorlm-test-resets')
SERVICE = 'editorlm-workspace-control'


class Refused(Exception):
    pass


def require(condition, code):
    if not condition:
        raise Refused(code)


def uuid(value):
    try:
        require(isinstance(value, str) and str(UUID(value)) == value, 'identity_invalid')
    except (ValueError, TypeError):
        raise Refused('identity_invalid') from None
    return value


def protected_json(path):
    require(path.exists(), 'private_operator_file_missing_setup_required')
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and stat.S_IMODE(info.st_mode) == 0o600,
            'private_file_permissions_invalid')
    return json.loads(path.read_text())


def private_save(path, value):
    require(not path.is_symlink() and not path.parent.is_symlink(), 'private_path_invalid')
    temp = path.with_suffix('.new')
    require(not temp.exists() and not temp.is_symlink(), 'private_write_conflict')
    with temp.open('x') as stream:
        os.chmod(temp, 0o600)
        json.dump(value, stream, sort_keys=True)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)


def fingerprint(plan):
    return hashlib.sha256(json.dumps(plan, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def ordinary_coder(owner):
    return (owner.get('login_type') == 'oidc' and not owner.get('is_service_account', False)
            and all(role.get('name') in ('member', 'organization-member') for role in owner.get('roles', [])))


def stable_record(row, target=None):
    # The current ready contract also accepts an operator-prepared record without
    # a lifecycle field. Read that valid state without rewriting/migrating it.
    if row.get('lifecycle') is None:
        return row.get('status') == 'ready' and row.get('bootstrapped') is True
    return (row.get('lifecycle') in ('active', 'sleeping') and row.get('status') in ('ready', 'pending')
            and (row.get('userId') == target or row['lifecycle'] == 'sleeping' or row['status'] == 'ready'))


def resource_path(value, kind, name):
    expected = f'{SCOPE}/providers/{kind}/{name}'
    require(isinstance(value, str) and value.casefold() == expected.casefold(), 'resource_outside_reviewed_scope')
    return expected  # Azure resource IDs are case-insensitive; retain one canonical form.


def guarded_sql(target, actor):
    target, actor = uuid(target), uuid(actor)
    return f"""
set local lock_timeout='5s'; set local statement_timeout='30s';
do $guard$ declare a public.editorlm_accounts%rowtype; begin
 if current_user<>session_user or current_user not in ('postgres','supabase_admin') then
  raise exception 'test_reset_operator_required'; end if;
 if not exists(select 1 from public.editorlm_admins d join public.editorlm_accounts o on o.id=d.account_id
  where d.account_id='{actor}' and d.enabled and o.status='active') then
  raise exception 'test_reset_operator_required'; end if;
 select * into strict a from public.editorlm_accounts where id='{target}' for update;
 if (a.auth_user_id is distinct from '{target}'::uuid and not (a.status='deleted' and a.auth_user_id is null))
  or a.ever_paid or a.billing_customer_id is not null
  or exists(select 1 from public.editorlm_admins where account_id=a.id)
  or exists(select 1 from public.editorlm_legal_holds where account_id=a.id and released_at is null)
  or exists(select 1 from public.editorlm_incidents where (account_id=a.id or trigger_account_id=a.id) and resolved_at is null)
 or exists(select 1 from public.embedding_requests where account_id=a.id
      and state in ('reserved','dispatched','reconciliation_pending'))
  or not exists(select 1 from public.embedding_entitlements where account_id=a.id and reserved_tokens=0)
  or exists(select 1 from auth.users where id=a.auth_user_id and lower(email)<>'{EMAIL}') then
   raise exception 'test_reset_account_unsafe'; end if;
 if a.status<>'deleted' and not exists(select 1 from auth.users where id=a.auth_user_id and lower(email)='{EMAIL}') then
  raise exception 'test_reset_identity_changed'; end if;
end $guard$;
"""


def account_query():
    return f"""begin read only;
select json_build_object('id',a.id,'authId',a.auth_user_id,'email',lower(u.email),
 'status',a.status,'everPaid',a.ever_paid,'customer',a.billing_customer_id,
 'admins',(select count(*) from public.editorlm_admins where account_id=a.id),
 'holds',(select count(*) from public.editorlm_legal_holds where account_id=a.id and released_at is null),
 'incidents',(select count(*) from public.editorlm_incidents where (account_id=a.id or trigger_account_id=a.id) and resolved_at is null),
 'pending',(select count(*) from public.embedding_requests where account_id=a.id
   and state in ('reserved','dispatched','reconciliation_pending')),
 'reserved',e.reserved_tokens,'balance',e.allowance_tokens-e.used_tokens,
 'licenses',(select count(*) from public.editorlm_plan_assignments where account_id=a.id and revoked_at is null))
from auth.users u join public.editorlm_accounts a on a.auth_user_id=u.id
join public.embedding_entitlements e on e.account_id=a.id where lower(u.email)='{EMAIL}';
commit;"""


def validate_account(row):
    require(row['id'] == uuid(row['authId']) and row['email'] == EMAIL, 'identity_mismatch')
    require(row['status'] == 'active' and row['everPaid'] is False and row['customer'] is None
            and all(row[name] == 0 for name in ('admins', 'holds', 'incidents', 'pending', 'reserved')),
            'account_not_resettable')


class Backend:
    def __init__(self, config):
        raise Refused('use_local_operator_launcher_credentials_must_stay_local')

    def sql(self, text):
        raise Refused('use_local_operator_launcher_credentials_must_stay_local')

    def http(self, method, url, headers, body=None):
        try:
            response = self.session.request(method, url, headers=headers, json=body,
                                            timeout=(5, 40), allow_redirects=False)
            return response.status_code, response.json() if response.content else None
        except Exception:
            raise Refused('provider_result_unknown_check_before_retry') from None

    def azure_token(self):
        raise Refused('use_local_operator_launcher_credentials_must_stay_local')

    def require_delete_authority(self, plan):
        # Prove disk-delete permission before removing the VM. Existing MI lacks it.
        token = self.azure_token()
        for item in plan['resources']:
            if item['kind'] != 'disk':
                continue
            current_status, current = self.azure('GET', item['id'])
            if current_status == 404:
                continue  # A positively absent reviewed disk needs no further delete permission.
            require(current_status == 200 and current['properties'].get('uniqueId') == item['instance'],
                    'disk_changed_before_authority_check')
            status, value = self.http('GET', 'https://management.azure.com' + item['id']
                                     + '/providers/Microsoft.Authorization/permissions?api-version=2022-04-01',
                                     {'Authorization': 'Bearer ' + token})
            require(status == 200 and isinstance(value, dict), 'disk_delete_authority_not_verified_no_reset')
            action = 'microsoft.compute/disks/delete'
            granted = any(any(fnmatch.fnmatchcase(action, pattern.lower()) for pattern in entry.get('actions', []))
                          and not any(fnmatch.fnmatchcase(action, pattern.lower()) for pattern in entry.get('notActions', []))
                          for entry in value.get('value', []))
            require(granted, 'disk_delete_authority_missing_no_reset')

    def azure(self, method, resource):
        require(resource.startswith(SCOPE + '/providers/') and '?' not in resource,
                'azure_scope_invalid')
        token = self.azure_token()
        version = ('2023-10-02' if '/Microsoft.Compute/disks/' in resource
                   else '2024-03-01' if '/Microsoft.Compute/' in resource else '2023-09-01')
        query = '?api-version=' + version
        if method == 'GET' and '/virtualMachines/' in resource:
            query += '&$expand=instanceView'
        return self.http(method, 'https://management.azure.com' + resource + query,
                         {'Authorization': 'Bearer ' + token})

    def auth(self, method, uid):
        key = self.config['authAdminKey']
        return self.http(method, AUTH + uuid(uid), {'apikey': key, 'Authorization': 'Bearer ' + key})

    def coder_status(self, method, route, body=None):
        # Native Coder API, including a verified 404 for resumable deletion.
        require(route.startswith('/') and not route.startswith('//'), 'coder_route_invalid')
        return self.http(method, 'http://127.0.0.1:3000/api/v2' + route,
                         {'Coder-Session-Token': self.coder.token}, body)

    def verify_coder(self, plan):
        if plan['coderUser'] is None:
            require(not any(user['email'].casefold() == EMAIL for user in self.coder.call('GET', '/users')['users']),
                    'unbound_coder_identity_found_operator_review_required')
            return
        status, owner = self.coder_status('GET', '/users/' + plan['coderUser'])
        if status == 404:
            require(plan.get('coderDeletionStarted') is True, 'coder_owner_missing_unreviewed')
            return
        require(status == 200 and owner['id'] == plan['coderUser'] and owner['email'].casefold() == EMAIL
                and ordinary_coder(owner), 'coder_identity_changed')
        require(re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', owner['username']), 'coder_username_invalid')
        owned = self.coder.call('GET', '/workspaces?limit=0&q=owner:' + owner['username'])['workspaces']
        require(all(item['id'] == plan['workspace'] for item in owned) and len(owned) <= 1,
                'unexpected_owned_workspaces')

    def service(self, action):
        result = subprocess.run(['systemctl', action, SERVICE], capture_output=True, timeout=40)
        if action == 'is-active':
            return result.returncode == 0
        require(result.returncode == 0, 'controller_maintenance_failed')

    def record(self, uid):
        return protected_json(RECORDS / (uuid(uid) + '.json'))

    def has_record(self, uid):
        return (RECORDS / (uuid(uid) + '.json')).exists()

    def stable_fleet(self, target=None):
        for path in RECORDS.glob('*.json'):
            row = protected_json(path)
            require(stable_record(row, target),
                    'fleet_operation_in_progress_no_reset')

    def inventory(self, uid):
        if not self.has_record(uid):
            require(not any(user['email'].casefold() == EMAIL for user in self.coder.call('GET', '/users')['users']),
                    'unbound_coder_identity_found_operator_review_required')
            status, value = self.azure('GET', SCOPE + '/providers/Microsoft.Compute/virtualMachines')
            require(status == 200 and isinstance(value, dict) and isinstance(value.get('value'), list)
                    and not value.get('nextLink'), 'azure_inventory_incomplete')
            require(not any(vm.get('tags', {}).get('ownerId') == uid for vm in value['value']),
                    'unbound_vm_found_operator_review_required')
            return {'account':uid,'email':EMAIL,'workspace':None,'coderUser':None,'template':None,'resources':[]}
        row = self.record(uid)
        require(row['userId'] == uid and row['email'] == EMAIL and row.get('bootstrapped') is True,
                'workspace_binding_invalid')
        workspace = self.coder.call('GET', '/workspaces/' + uuid(row['workspaceId']))
        owner = self.coder.call('GET', '/users/' + uuid(workspace['owner_id']))
        require(re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', owner['username']), 'coder_username_invalid')
        owned = self.coder.call('GET', '/workspaces?limit=0&q=owner:' + owner['username'])['workspaces']
        require(len(owned) == 1 and owned[0]['id'] == workspace['id'], 'unexpected_owned_workspaces')
        require(owner['id'] == workspace['owner_id'] and owner['email'].casefold() == EMAIL
                and ordinary_coder(owner)
                and workspace['id'] == row['workspaceId'] and workspace['name'] == 'my-workspace'
                and workspace['latest_build']['status'] not in ('starting', 'stopping', 'deleting'),
                'coder_identity_or_operation_unsafe')
        name = row['vmName']
        require(name == 'editorlm-ws-' + workspace['id'][:8], 'vm_name_mismatch')
        vm_id = resource_path(SCOPE + '/providers/Microsoft.Compute/virtualMachines/' + name,
                              'Microsoft.Compute/virtualMachines', name)
        status, vm = self.azure('GET', vm_id)
        require(status == 200 and vm.get('identity') is None and vm['tags'].get('product') == 'EditorLM'
                and vm['tags'].get('workspaceId') == workspace['id']
                and vm['tags'].get('ownerId') in (uid, owner['id'])
                and row.get('computeOwnerId', vm['tags']['ownerId']) == vm['tags']['ownerId'], 'vm_owner_invalid')
        powers = [item['code'] for item in vm['properties']['instanceView']['statuses'] if item['code'].startswith('PowerState/')]
        require(len(powers) == 1 and powers[0] in ('PowerState/running', 'PowerState/stopped', 'PowerState/deallocated'),
                'vm_power_unknown_or_transitioning')
        require(vm['properties']['provisioningState'] == 'Succeeded', 'vm_operation_in_progress')
        storage = vm['properties']['storageProfile']
        require(len(storage['dataDisks']) == 1 and storage['dataDisks'][0]['lun'] == 0, 'disk_layout_unknown')
        disks = [storage['osDisk']['managedDisk']['id'], storage['dataDisks'][0]['managedDisk']['id']]
        nics = vm['properties']['networkProfile']['networkInterfaces']
        require(len(nics) == 1, 'network_layout_unknown')
        resources = [{'id': vm_id, 'instance': vm['properties']['vmId'], 'kind': 'vm',
                      'owner': vm['tags']['ownerId'], 'workspace': workspace['id']}]
        for disk, suffix in zip(disks, ('-os', '-data')):
            disk = resource_path(disk, 'Microsoft.Compute/disks', name + suffix)
            status, value = self.azure('GET', disk)
            require(status == 200 and value.get('managedBy', '').casefold() == vm_id.casefold()
                    and value['properties'].get('uniqueId'), 'disk_ownership_invalid')
            resources.append({'id': disk, 'instance': value['properties']['uniqueId'], 'kind': 'disk'})
        nic = resource_path(nics[0]['id'], 'Microsoft.Network/networkInterfaces', name + '-nic')
        status, value = self.azure('GET', nic)
        require(status == 200 and value['properties']['virtualMachine']['id'].casefold() == vm_id.casefold()
                and value['properties'].get('resourceGuid'), 'nic_ownership_invalid')
        resources.append({'id': nic, 'instance': value['properties']['resourceGuid'], 'kind': 'nic'})
        return {'account': uid, 'email': EMAIL, 'workspace': workspace['id'], 'coderUser': owner['id'],
                'template': workspace['template_id'], 'resources': resources}

    def park(self, plan):
        machines = [item for item in plan['resources'] if item['kind'] == 'vm']
        require(len(machines) <= 1, 'unexpected_machine_count')
        for item in machines:
            status, value = self.azure('GET', item['id'])
            if status == 404:
                continue
            require(status == 200 and value['properties']['vmId'] == item['instance']
                    and value.get('tags', {}).get('ownerId') == item['owner']
                    and value.get('tags', {}).get('workspaceId') == item['workspace']
                    and not value.get('identity'), 'vm_owner_changed')
            states = [x['code'] for x in value['properties']['instanceView']['statuses'] if x['code'].startswith('PowerState/')]
            if states != ['PowerState/deallocated']:
                require(states in (['PowerState/running'], ['PowerState/stopped']), 'vm_power_unknown_or_transitioning')
                status, _ = self.azure('POST', item['id'] + '/deallocate')
                require(status in (200, 202), 'reviewed_test_vm_stop_failed')
                for _ in range(90):
                    status, value = self.azure('GET', item['id'])
                    require(status == 200 and value['properties']['vmId'] == item['instance'], 'vm_changed_during_stop')
                    if any(x['code'] == 'PowerState/deallocated' for x in value['properties']['instanceView']['statuses']):
                        break
                    time.sleep(2)
                require(any(x['code'] == 'PowerState/deallocated' for x in value['properties']['instanceView']['statuses']),
                        'reviewed_test_vm_stop_pending')
        path = RECORDS / (plan['account'] + '.json')
        if path.exists():
            row = protected_json(path)
            require(row['userId'] == plan['account'] and row.get('workspaceId') == plan['workspace'], 'binding_changed')
            row.update(lifecycle='sleeping', status='pending', computeReserved=False)
            private_save(path, row)

    def delete_resource(self, item):
        status, value = self.azure('GET', item['id'])
        if status == 404:
            return
        require(status == 200, 'resource_check_failed')
        field = {'vm': 'vmId', 'disk': 'uniqueId', 'nic': 'resourceGuid'}[item['kind']]
        require(value['properties'].get(field) == item['instance'], 'resource_replaced_do_not_delete')
        if item['kind'] == 'vm':
            require(value.get('tags', {}).get('ownerId') == item['owner']
                    and value.get('tags', {}).get('workspaceId') == item['workspace']
                    and not value.get('identity'), 'vm_owner_changed')
            require(any(x['code'] == 'PowerState/deallocated' for x in value['properties']['instanceView']['statuses']),
                    'vm_woke_do_not_delete')
        elif item['kind'] == 'disk':
            require(not value.get('managedBy') and not value.get('managedByExtended'), 'disk_attached_do_not_delete')
        else:
            require(not value['properties'].get('virtualMachine'), 'nic_attached_do_not_delete')
        status, _ = self.azure('DELETE', item['id'])
        require(status in (200, 202, 204, 404), 'resource_delete_denied_or_failed')
        for _ in range(90):
            status, _ = self.azure('GET', item['id'])
            if status == 404:
                return
            require(status == 200, 'resource_delete_result_unknown')
            time.sleep(2)
        raise Refused('resource_delete_pending_retry_same_receipt')


def audit_sql(uid, actor, event):
    require(event in ('blocked', 'closed', 'auth-cleaned'), 'audit_event_invalid')
    return f"""insert into public.editorlm_admin_audit(actor_id,target_id,operation_key,action,reason,result)
values('{uuid(actor)}','{uuid(uid)}','test-cloud-reset:{uid}:{event}','operator_test_cloud_reset',
 'Owner-approved designated test identity reset','{event}') on conflict(operation_key) do nothing;
"""


def freeze_sql(uid, actor):
    return 'begin;' + guarded_sql(uid, actor) + f"""
update public.editorlm_accounts set status='suspended',updated_at=now()
 where id='{uid}' and status='active';
""" + audit_sql(uid, actor, 'blocked') + 'commit;'


def close_sql(uid, actor, action):
    return 'begin;' + guarded_sql(uid, actor) + f"""
do $close$ declare balance bigint; result jsonb; begin
 if (select status from public.editorlm_accounts where id='{uid}')<>'deleted' then
  update public.editorlm_accounts set status='active' where id='{uid}' and status='suspended';
  perform set_config('request.jwt.claim.sub','{uid}',true);
  perform set_config('request.jwt.claims','{{"sub":"{uid}","role":"authenticated"}}',true);
  select allowance_tokens-used_tokens into strict balance from public.embedding_entitlements where account_id='{uid}' for update;
  result:=public.request_editorlm_account_closure('{action}','credit-cancellation-v1',true,balance);
  if result->>'state' not in ('closed','closed_auth_cleanup_pending') then raise exception 'test_reset_closure_not_complete'; end if;
 end if;
 update public.editorlm_plan_assignments set revoked_at=coalesce(revoked_at,now()) where account_id='{uid}';
 update public.editorlm_capability_grants set revoked_at=coalesce(revoked_at,now()) where account_id='{uid}';
end $close$;
""" + audit_sql(uid, actor, 'closed') + 'commit;'


def finalize_sql(uid, actor):
    trial_cleanup = (f"delete from editorlm_private.trial_redemptions where account_id='{uuid(uid)}';"
                     if EMAIL == TEST_EMAIL else '-- Normal repeat-trial protection is retained for the second approved account.')
    return 'begin;' + guarded_sql(uid, actor) + f"""
do $final$ begin
 if exists(select 1 from auth.users where id='{uid}') or
  (select status from public.editorlm_accounts where id='{uid}')<>'deleted' then
  raise exception 'test_reset_auth_cleanup_pending'; end if;
 -- Designated test-only exception: permit another fresh signup/trial for this identity.
 {trial_cleanup}
 delete from editorlm_web.records where account_id='{uid}';
 delete from public.editorlm_invites where redeemed_by='{uid}';
 update public.editorlm_account_closures set auth_cleanup_pending=false where account_id='{uid}';
end $final$;
""" + audit_sql(uid, actor, 'auth-cleaned') + 'commit;'


def reset(backend, receipt, persist):
    """Resume only immutable reviewed identifiers; never rediscover by email."""
    plan, uid = receipt['plan'], receipt['plan']['account']
    require(plan['email'] == EMAIL and uid == uuid(uid), 'receipt_identity_invalid')
    was_active = backend.service('is-active')
    require(was_active, 'controller_not_active_operator_review_required')
    backend.require_delete_authority(plan)
    backend.stable_fleet(uid)
    try:
        backend.service('stop')
        require(not backend.service('is-active'), 'controller_not_stopped')
        backend.stable_fleet(uid)  # A raced provision in another account blocks reset.
        if receipt['state'] == 'reviewed':
            rows = backend.sql(account_query())
            require(len(rows) == 1, 'test_identity_absent_or_ambiguous')
            validate_account(rows[0])
            current = backend.inventory(uid)
            current.update(balance=rows[0]['balance'], licenses=rows[0]['licenses'], operator=backend.actor)
            require(current == plan, 'reviewed_plan_changed_request_new_review')
        backend.verify_coder({**plan, 'coderDeletionStarted': receipt.get('coderDeletionStarted', False)})
        # All cloud creation/wake/idle jobs are stopped; existing user VMs are not stopped.
        backend.sql(freeze_sql(uid, backend.actor))
        receipt['state'] = 'blocked'
        persist(receipt)
        backend.park(plan)
        for item in plan['resources']:
            backend.delete_resource(item)
            receipt.setdefault('deletedResources', [])
            if item['id'] not in receipt['deletedResources']:
                receipt['deletedResources'].append(item['id'])
            persist(receipt)
        if plan['workspace'] is not None:
            status, workspace = backend.coder_status('GET', '/workspaces/' + plan['workspace'])
            require(status in (200, 404), 'coder_workspace_check_failed')
            if status == 200:
                require(workspace['owner_id'] == plan['coderUser'] and workspace['template_id'] == plan['template'],
                        'coder_workspace_changed')
            if status == 200 and workspace['latest_build']['status'] != 'deleted':
                if workspace['latest_build']['status'] != 'deleting':
                    backend.coder.call('POST', '/workspaces/' + plan['workspace'] + '/builds', {'transition': 'delete'})
                for _ in range(90):
                    status, workspace = backend.coder_status('GET', '/workspaces/' + plan['workspace'])
                    require(status in (200, 404), 'coder_workspace_check_failed')
                    if status == 404 or workspace['latest_build']['status'] == 'deleted':
                        break
                    require(workspace['latest_build']['job']['status'] not in ('failed', 'canceled'), 'coder_delete_failed')
                    time.sleep(2)
                require(status == 404 or workspace['latest_build']['status'] == 'deleted', 'coder_delete_pending')
        backend.sql(close_sql(uid, backend.actor, receipt['action']))
        status, user = backend.auth('GET', uid)
        if status == 200:
            require(user['id'] == uid and user['email'].casefold() == EMAIL, 'auth_identity_changed')
            status, _ = backend.auth('DELETE', uid)
            require(status in (200, 204), 'auth_delete_failed')
        status, _ = backend.auth('GET', uid)
        require(status == 404, 'auth_delete_not_verified')
        backend.sql(finalize_sql(uid, backend.actor))
        # Remove old Coder browser/API sessions; a fresh Auth identity gets a fresh member.
        backend.verify_coder({**plan, 'coderDeletionStarted': receipt.get('coderDeletionStarted', False)})
        if plan['coderUser'] is not None:
            receipt['coderDeletionStarted'] = True
            persist(receipt)
            status, _ = backend.coder_status('GET', '/users/' + plan['coderUser'])
            if status == 200:
                status, _ = backend.coder_status('DELETE', '/users/' + plan['coderUser'])
                require(status == 200, 'coder_user_delete_failed')
            status, _ = backend.coder_status('GET', '/users/' + plan['coderUser'])
            require(status == 404, 'coder_user_delete_not_verified')
        path = RECORDS / (uid + '.json')
        if path.exists():
            row = protected_json(path)
            require(row['userId'] == uid and row['workspaceId'] == plan['workspace'], 'binding_changed')
            path.unlink()
        downloads = RECORDS / 'downloads'
        if downloads.exists():
            require(not downloads.is_symlink(), 'private_path_invalid')
            for grant in downloads.glob('*.json'):
                if protected_json(grant).get('userId') == uid:
                    grant.unlink()
        receipt['state'] = 'complete'
        persist(receipt)
    finally:
        # Other accounts regain normal entry; the test account remains blocked/closed on failure.
        backend.service('start')


def main(argv=None):
    raise Refused('use_Reset_Cloud_Test_User_ps1_or_local_python_launcher')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Reset stopped: ' + (str(error) if isinstance(error, Refused)
                                  else 'private_operation_failed_diagnostics_withheld'), file=sys.stderr)
        sys.exit(1)
