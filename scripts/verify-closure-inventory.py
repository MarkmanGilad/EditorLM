"""Actual controller HTTP gate -> narrow web role -> disposable localhost SQL.

Auth answers and resource inventories are synthetic. No Azure observation,
deletion, provider call or deployment is performed by this acceptance probe.
"""
import hashlib
import json
from datetime import datetime, timezone, timedelta
from pathlib import Path
import re
import sys
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'gateway' / 'account-service'))
from auth_provider import AuthProvider
from flow_store import FlowStore
from machine_billing import MachineControllers
from machine_closure_inventory import inventory_proof_request
from machine_provisioning import MachineProvisioningService, register_machine_provisioning, OWNER_HEADER
from machine_provisioning_auth import MachineProvisioningAuth, VerifiedProvisioningIdentity
from machine_provisioning_proof import ProvisioningProof
from test_account_deployment import TARGET


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError('disposable_local_database_required')
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=port, dbname=database,
                  sslmode='disable', password='', connect_timeout='5')
    role = 'closure_probe_' + database.split('_')[-2]
    controller, owner, other, workspace = (str(uuid4()) for _ in range(4))
    token, owner_token = 'a' * 43, 'synthetic_owner_' + 'b' * 40
    identity = VerifiedProvisioningIdentity(controller, owner)
    requests = []
    auth_state = {'status': 200, 'owner': owner}

    def auth_transport(request):
        assert str(request.url) == TARGET.supabase_origin + '/auth/v1/user'
        assert request.headers['authorization'] == 'Bearer ' + owner_token
        requests.append(request)
        return httpx.Response(auth_state['status'], json={'id': auth_state['owner'],
            'email': 'closure-owner@example.invalid', 'email_confirmed_at': '2026-10-10T00:00:00Z'})

    with psycopg.connect(**params, user='postgres', autocommit=True) as db:
        db.execute(sql.SQL('create role {} login inherit').format(sql.Identifier(role)))
        provider = AuthProvider(TARGET.supabase_origin + '/auth/v1', 'sb_publishable_fixture', TARGET.web_origin,
                               owner, 'synthetic-secret', deployment=TARGET, transport=httpx.MockTransport(auth_transport))
        try:
            db.execute(sql.SQL('grant editorlm_account_web to {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('revoke create on database {} from public').format(sql.Identifier(database)))
            store = FlowStore(make_conninfo(**params, user=role), None, ledger_unit='microcredits')
            store.verify_authority()
            for user in (owner, other):
                db.execute('insert into auth.users values(%s,%s,clock_timestamp())', (user, user + '@example.invalid'))
                db.execute("update public.editorlm_accounts set status='active' where id=%s", (user,))
            key_id = 'closure-' + database.split('_')[-2]
            signer = ProvisioningProof(TARGET, key_id, 'ab' * 32)
            db.execute('insert into editorlm_private.machine_provisioning_keys values(%s,%s,%s,%s,true)',
                       (key_id, bytes.fromhex('ab' * 32), signer.audience, [controller]))
            controllers = MachineControllers(((hashlib.sha256(token.encode()).hexdigest(), controller),))
            app = FastAPI()
            service=MachineProvisioningService(store,MachineProvisioningAuth(controllers,provider,TARGET),signer)
            register_machine_provisioning(app,service)
            headers = {'Authorization': 'Bearer ' + token, OWNER_HEADER: 'Bearer ' + owner_token}
            route = '/internal/cloud-provisioning/closure-inventory'
            payload = {'inventory_id': str(uuid4()), 'workspace_id': None, 'resources': [],
                       'binding_revision': 0, 'evidence_sha256': 'c' * 64,
                       'observed_at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')}
            count = lambda: db.execute('select count(*) from editorlm_private.credit_closure_inventories where account_id=%s', (owner,)).fetchone()[0]
            with TestClient(app) as client:
                for bad_headers in ({'Authorization': headers['Authorization']}, headers | {'Origin': TARGET.web_origin},
                                    headers | {'Cookie': 'session=fake'}, headers | {'Authorization': 'Bearer ' + 'z' * 43},
                                    list(headers.items()) + [(OWNER_HEADER, headers[OWNER_HEADER])]):
                    assert client.post(route, json=payload, headers=bad_headers).status_code == 403
                for bad in (payload | {'account_id': other}, payload | {'binding_revision': True},
                            payload | {'resources': [{'kind': [], 'id': 'a'}]}, payload | {'evidence_sha256': 'secret'}):
                    assert client.post(route, json=bad, headers=headers).status_code == 400
                assert not requests and count() == 0
                assert client.post(route, content=b' ' * 49153, headers=headers | {'Content-Type': 'application/json'}).status_code == 413
                for status, expected in ((401, 403), (503, 503)):
                    auth_state['status'] = status
                    assert client.post(route, json=payload, headers=headers).status_code == expected
                assert count() == 0
                auth_state['status'] = 200
                reply = client.post(route, json=payload, headers=headers)
                assert reply.status_code == 200, reply.text
                first = reply.json()
                assert first['account_id'] == owner and first['controller_id'] == controller
                assert first['id'] == payload['inventory_id'] and first['binding_revision'] == 0
                assert client.post(route, json=payload, headers=headers).json() == first and count() == 1
                assert client.post(route, json=payload | {'evidence_sha256': 'd' * 64}, headers=headers).status_code == 409
                auth_state['owner'] = other
                assert client.post(route, json=payload, headers=headers).status_code == 409
                auth_state['owner'] = owner
                # Exact lost-response recovery while closing must not mint a new inventory.
                db.execute("update public.editorlm_accounts set status='closing' where id=%s", (owner,))
                assert client.post(route, json=payload, headers=headers).json() == first
                assert client.post(route, json=payload | {'inventory_id': str(uuid4())}, headers=headers).status_code == 402
                db.execute("update public.editorlm_accounts set status='active' where id=%s", (owner,))
                # Approved partial setup: exact Coder row, no registered machine.
                partial = payload | {'inventory_id': str(uuid4()), 'workspace_id': workspace,
                    'resources': [{'id': workspace, 'kind': 'workspace'}]}
                partial_reply = client.post(route, json=partial, headers=headers)
                assert partial_reply.status_code == 200, partial_reply.text
                assert partial_reply.json()['binding_revision'] == 0
                assert client.post(route, json=partial, headers=headers).json() == partial_reply.json()
                for resources in ([], [{'id': str(uuid4()), 'kind': 'workspace'}],
                                  partial['resources'] + [{'id': '/subscriptions/'+str(uuid4())+
                                      '/resourceGroups/test/providers/Microsoft.Compute/disks/unknown', 'kind':'documents_disk'}]):
                    bad = partial | {'inventory_id':str(uuid4()), 'resources':resources}
                    assert client.post(route, json=bad, headers=headers).status_code == 409
                db.execute("insert into editorlm_private.machine_billing_bindings values(%s,%s,%s,%s,'standard',16,'dedicated-test',true,1,now())",
                           (workspace, owner, controller, str(uuid4())))
                assert client.post(route, json=payload, headers=headers).status_code == 409
                prefix = '/subscriptions/' + str(uuid4()) + '/resourceGroups/test/providers/Microsoft.Compute/disks/'
                large = {'inventory_id': str(uuid4()), 'workspace_id': workspace, 'binding_revision': 1,
                         'evidence_sha256': 'd' * 64, 'observed_at': payload['observed_at'],
                         'resources': [{'id': workspace, 'kind': 'workspace'}] +
                         [{'id': prefix + 'synthetic-' + str(n) + '-' + 'x' * 180, 'kind': 'documents_disk'} for n in range(18)]}
                assert len(json.dumps(large)) > 4096
                reply = client.post(route, json=large, headers=headers)
                assert reply.status_code == 200, reply.text
                assert client.post(route, json=large, headers=headers).json() == reply.json()
                db.execute('update editorlm_private.machine_billing_bindings set revision=2 where account_id=%s', (owner,))
                assert client.post(route, json=large, headers=headers).status_code == 409
                db.execute('update editorlm_private.machine_billing_bindings set revision=1 where account_id=%s', (owner,))
                intent, manifest = inventory_proof_request(identity, large)
                signed = signer.sign(identity, 'closure-inventory', intent)
                assert len(signed[0]) <= 4096
                statement = 'select editorlm_web.record_credit_closure_inventory(%s,%s,%s)'
                for args in ((*signed, manifest + ' '), (signed[0], '0' * 64, manifest),
                             (*signer.sign(identity, 'offer', intent), manifest),
                             (*ProvisioningProof(TARGET, key_id, 'ab' * 32, clock=lambda: 1).sign(identity, 'closure-inventory', intent), manifest)):
                    try:
                        with store.transaction() as tx:
                            tx.connection.execute(statement, args)
                    except psycopg.Error as error:
                        assert error.diag.message_primary in {'closure_inventory_mismatch', 'machine_provisioning_proof_invalid'}
                    else:
                        raise AssertionError('tampered proof accepted')
                for caller in ('anon', 'authenticated', 'service_role'):
                    try:
                        with db.transaction():
                            db.execute(sql.SQL('set local role {}').format(sql.Identifier(caller)))
                            db.execute(statement, (*signed, manifest))
                    except psycopg.errors.InsufficientPrivilege:
                        pass
                    else:
                        raise AssertionError('untrusted caller accepted')
                try:
                    with store.transaction() as tx:
                        tx.connection.execute('select * from editorlm_private.machine_provisioning_keys')
                except psycopg.errors.InsufficientPrivilege:
                    pass
                else:
                    raise AssertionError('web role can mint proofs')
                assert count() == 3
                for seconds in (-601, 30):
                    changed = large | {'inventory_id': str(uuid4()), 'observed_at':
                        (datetime.now(timezone.utc) + timedelta(seconds=seconds)).strftime('%Y-%m-%dT%H:%M:%S.%fZ')}
                    assert client.post(route, json=changed, headers=headers).status_code == 409
                changed = large | {'observed_at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')}
                assert client.post(route, json=changed, headers=headers).status_code == 409
                expiring = large | {'inventory_id': str(uuid4()), 'observed_at':
                    (datetime.now(timezone.utc) - timedelta(seconds=599)).strftime('%Y-%m-%dT%H:%M:%S.%fZ')}
                expires = client.post(route, json=expiring, headers=headers)
                assert expires.status_code == 200, expires.text
                expected = datetime.fromisoformat(expiring['observed_at'].replace('Z', '+00:00')) + timedelta(minutes=10)
                assert datetime.fromisoformat(expires.json()['expires_at']) == expected
                db.execute('select pg_sleep(2)')
                replay = client.post(route, json=expiring, headers=headers)
                assert replay.status_code == 200, replay.text
                assert replay.json() == expires.json(), (replay.json(), expires.json())
                assert count() == 4
                assert db.execute('select count(*) from public.credit_ledger where account_id=%s', (owner,)).fetchone() == (0,)
                from verify_closure_resources import verify_closure_resources
                verify_closure_resources(db,service,client,headers,identity,large)
        finally:
            provider.close()
            db.execute(sql.SQL('drop owned by {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('drop role {}').format(sql.Identifier(role)))
    print('PASS local closure inventory HTTP and authenticated SQL')


if __name__ == '__main__':
    from local_postgres_test import disposable_connection_budget
    with disposable_connection_budget(sys.argv[2]):
        main()
