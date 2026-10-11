"""Authenticated HTTP receipts on a disposable database; no resource deletion."""
from contextlib import contextmanager
from datetime import datetime,timezone
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import psycopg

from machine_closure_resources import resources_proof_request
from machine_provisioning import MachineProvisioningService,register_machine_provisioning
from verify_subscription_upgrade import owner_call


def verify_closure_resources(db,service,client,headers,identity,inventory_payload):
    route='/internal/cloud-provisioning/closure-resources'
    owner=identity.account_id
    def scalar(sql,args=()):return db.execute(sql,args).fetchone()[0]
    stamp=lambda:datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')
    inventory_payload=inventory_payload|dict(inventory_id=str(uuid4()),observed_at=stamp())
    response=client.post('/internal/cloud-provisioning/closure-inventory',json=inventory_payload,headers=headers)
    assert response.status_code==200,response.text
    inventory=response.json();action=str(uuid4())
    payload=dict(action_id=action,inventory_id=inventory['id'],manifest_sha256=inventory['manifest_sha256'],
        results=[item|dict(state='preserved' if item['kind']=='documents_disk' else 'deleted') for item in inventory_payload['resources']],
        observed_at=stamp(),evidence_sha256='e'*64)
    def post(value=payload,expected=409):
        response=client.post(route,json=value,headers=headers)
        assert response.status_code==expected,(response.status_code,response.text)
        return response
    post() # A controller receipt cannot create owner consent.
    balance=str(scalar('select allowance_tokens-used_tokens from public.embedding_entitlements where account_id=%s',(owner,)))
    owner_call(db,owner,'select public.request_editorlm_credit_account_closure(%s,%s,%s,%s,%s,%s,%s,true,false)',
        (action,inventory['id'],inventory['manifest_sha256'],'retain_documents','Synthetic receipt acceptance',balance,'credit-cloud-closure-v1'))
    db.execute('reset role')
    payload['observed_at']=stamp()
    count=lambda:scalar('select count(*) from editorlm_private.credit_closure_resources where account_id=%s',(owner,))
    for patch in (dict(action_id=str(uuid4())),dict(inventory_id=str(uuid4())),dict(manifest_sha256='0'*64),
                  dict(results=payload['results'][:-1]),dict(observed_at='2020-01-01T00:00:00.000000Z')):
        post(payload|patch)
    rows=[item|dict(state='deleted') for item in payload['results']]
    post(payload|dict(results=rows)) # Retain-documents consent cannot report their deletion.
    for malformed in (payload|dict(account_id=owner),payload|dict(results=[{}])):post(malformed,400)
    assert client.post(route,json=payload,headers=headers|{'Origin':'https://foreign.invalid'}).status_code==403
    assert count()==0
    # A failure at the final insert must leave no completion receipt.
    db.execute("create function editorlm_private.fail_resource_receipt_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_resource_failure'; end $$")
    db.execute('create trigger zz_resource_receipt_test after insert on editorlm_private.credit_closure_resources for each row execute function editorlm_private.fail_resource_receipt_test()')
    try:post(expected=503);assert count()==0
    finally:
        db.execute('drop trigger zz_resource_receipt_test on editorlm_private.credit_closure_resources')
        db.execute('drop function editorlm_private.fail_resource_receipt_test()')
    class LostStore:
        ledger_unit='microcredits'
        lost=False
        @contextmanager
        def transaction(self):
            touched=False
            with service.store.transaction() as tx:
                original=tx.connection
                class Connection:
                    def execute(self,query,args=None):
                        nonlocal touched
                        if 'editorlm_web.record_credit_closure_resources' in str(query):touched=True
                        return original.execute(query,args)
                tx.connection=Connection()
                yield tx
            if touched and not self.lost:
                self.lost=True;raise RuntimeError('synthetic committed resource reply lost')
    app=FastAPI();lost=LostStore()
    register_machine_provisioning(app,MachineProvisioningService(lost,service.auth,service.proof))
    with TestClient(app) as recovering:
        reply=recovering.post(route,json=payload,headers=headers)
        assert reply.status_code==503 and count()==1,reply.text
        reply=recovering.post(route,json=payload,headers=headers)
        assert reply.status_code==200 and count()==1,reply.text
        assert reply.json()==dict(recorded=True,account_id=owner,controller_id=identity.controller_id,
            action_id=action,inventory_id=inventory['id'])
    post(payload|dict(evidence_sha256='f'*64))
    proof,body=resources_proof_request(payload);signed=service.proof.sign(identity,'closure-resources',proof)
    statement='select editorlm_web.record_credit_closure_resources(%s,%s,%s)'
    for args in ((*signed,body+' '),(signed[0],'0'*64,body),
                 (*service.proof.sign(identity,'closure-inventory',proof),body)):
        try:
            with service.store.transaction() as tx:tx.connection.execute(statement,args)
        except psycopg.Error as error:
            assert error.diag.message_primary in {'machine_provisioning_proof_invalid','closure_resource_receipt_invalid'}
        else:raise AssertionError('altered resource proof accepted')
    assert scalar('select status from public.editorlm_accounts where id=%s',(owner,))=='closing'
    assert scalar('select count(*) from public.credit_ledger where account_id=%s',(owner,))==0
    assert count()==1
    print('PASS authenticated closure resource receipts require owner consent and exact retained inventory, roll back late failure and recover lost committed replies without deleting resources or closing accounts')
    # A separate owner call can finish after the receipt committed but before
    # the controller saved its acknowledgement. Deleted-state recovery must
    # return only that exact receipt; it cannot issue a new resource command.
    finished=owner_call(db,owner,'select public.finish_editorlm_credit_account_closure(%s)',(action,))
    assert finished['state']=='closed_auth_cleanup_pending',finished
    current=owner_call(db,owner,'select public.get_current_editorlm_credit_billing()')
    assert current['overview']['status']=='deleted',current
    assert current['balance_unit']=='microcredits' and current['units_per_credit']=='1000000'
    db.execute('reset role')
    ledger_count=scalar('select count(*) from public.credit_ledger where account_id=%s',(owner,))
    assert post(expected=200).json()==dict(recorded=True,account_id=owner,controller_id=identity.controller_id,
        action_id=action,inventory_id=inventory['id'])
    for changed in (payload|dict(action_id=str(uuid4())),payload|dict(evidence_sha256='f'*64),
                    payload|dict(observed_at=stamp()),payload|dict(results=[])):
        post(changed)
    assert count()==1
    assert scalar('select count(*) from public.credit_ledger where account_id=%s',(owner,))==ledger_count
    assert owner_call(db,owner,'select public.finish_editorlm_credit_account_closure(%s)',(action,))==finished
    db.execute('reset role')
    print('PASS financially closed owner recovers only the exact committed resource receipt without new ledger or resource results')
