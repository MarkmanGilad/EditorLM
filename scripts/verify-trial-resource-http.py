"""Signed controller HTTP to restricted SQL; no physical-resource provider."""
from contextlib import contextmanager
from datetime import timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import time
from types import SimpleNamespace
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'gateway/account-service'))
from account_deployment import AccountDeployment
from machine_billing import MachineControllers
from machine_provisioning_proof import ProvisioningProof
from trial_resource_routes import TrialResourceService, register_trial_resources, validate
sys.path.insert(0, str(ROOT/'infrastructure/azure'))
from workspace_billing import BillingUnavailable, BillingConflict
from workspace_billing_client import MachineBillingClient
from workspace_trial_resource_client import TrialResourceClient


def verify(db, account, history, plan, advance, claim, accept, at, current, controller):
    target = AccountDeployment('credits-new-azure', 'a'*20, 'https://billing-test.editorlm.com', 'microcredits')
    proof = ProvisioningProof(target, 'trial-controller-test', 'ab'*32)
    foreign = str(uuid4())
    db.execute('insert into editorlm_private.machine_provisioning_keys values(%s,%s,%s,%s,true)',
               (proof.key_id, bytes.fromhex('ab'*32), proof.audience, [controller, foreign]))
    controllers = MachineControllers(tuple((hashlib.sha256(token.encode()).hexdigest(), identity)
        for token, identity in (('a'*43,controller), ('b'*43,foreign))))
    @contextmanager
    def transaction():
        with db.transaction():
            db.execute('set local role editorlm_account_web')
            yield SimpleNamespace(connection=db, allow=lambda *args: True)
    store = SimpleNamespace(ledger_unit='microcredits', transaction=transaction)
    service = TrialResourceService(store, controllers, proof)
    actual_execute = service.execute; lose = {'operation': None}
    def lost_reply(controller_id, payload):
        result = actual_execute(controller_id, payload)
        if result[0] == 200 and lose['operation'] == payload['operation']:
            lose['operation'] = None
            raise RuntimeError('synthetic committed response lost')
        return result
    service.execute = lost_reply
    app = FastAPI(); register_trial_resources(app, service)
    original = db.execute("select pg_get_functiondef('editorlm_private.record_credit_closure_inventory(uuid,uuid,jsonb,text,timestamptz)'::regprocedure)").fetchone()[0]
    assert 'clock_timestamp()' in original and 'editorlm.test_retention_time' not in original
    # Align inventory and retention clocks only in this disposable database.
    # The product function stays server-owned; no runtime caller clock exists.
    timed = re.sub(r'(?<![A-Za-z0-9_.])(?:pg_catalog\.)?clock_timestamp\(\)', 'editorlm_private.trial_retention_now()', original)
    assert 'clock_timestamp()' not in timed, timed
    db.execute(timed)
    try:
        at(6); owner = account(); case = plan(owner, history(owner))['case']
        notice = advance(case['id'])['notice']; claim(notice['id']); accept(notice['id']); at(7)
        history(owner)
        scope = dict(account_id=owner[0], workspace_id=owner[1], instance_id=owner[2], binding_revision=1)
        inventory, action, request = str(uuid4()), str(uuid4()), str(uuid4())
        disk = '/subscriptions/'+str(uuid4())+'/resourceGroups/test/providers/Microsoft.Compute/disks/docs'
        resources = [dict(id=disk,kind='documents_disk'), dict(id=owner[1],kind='workspace')]
        payload = scope | dict(operation='inventory',inventory_id=inventory,resources=resources,evidence_sha256='b'*64,
                               observed_at=current[0].astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
        with TestClient(app) as client:
            path = '/internal/cloud-billing/trial-resources'
            class LocalHTTP:
                def call(self, method, url, *, headers, body):
                    assert method=='POST' and url==target.web_origin+path
                    reply=client.post(path,json=body,headers=headers)
                    return reply.status_code,dict(reply.headers),reply.json()
            root=TrialResourceClient(MachineBillingClient(target.web_origin,'a'*43,target='dedicated-test',http=LocalHTTP()),controller)
            def post(body, token='a'*43): return client.post(path,json=body,headers={'Authorization':'Bearer '+token})
            assert post(scope | dict(operation='status'),'b'*43).status_code == 403
            assert post(scope | dict(operation='status',workspace_id=str(uuid4()))).status_code == 403
            status = post(scope | dict(operation='status'))
            assert status.status_code == 200, status.text
            assert status.json()['result']['state'] == 'ready_for_resource_verification'
            assert root.status(scope)==status.json()['result']
            recorded = post(payload)
            if recorded.status_code != 200:
                diagnostic, text = validate(payload)
                with transaction() as tx:
                    raw = tx.connection.execute('select editorlm_web.trial_resource_operation(%s,%s,%s)',
                        (*proof._signed_request(controller,owner[0],'trial-resource',diagnostic),text)).fetchone()[0]
                raise AssertionError(('HTTP rejected valid SQL response',raw))
            assert recorded.json()['result']['id'] == inventory
            assert post(payload).json() == recorded.json()
            assert root.inventory(scope,inventory,resources,'b'*64,payload['observed_at'])==recorded.json()['result']
            request_body, document = validate(payload)
            signed = proof._signed_request(controller, owner[0], 'trial-resource', request_body)
            def denied(signed, body, code):
                try:
                    with transaction() as tx:
                        tx.connection.execute('select editorlm_web.trial_resource_operation(%s,%s,%s)', (*signed,body))
                except psycopg.Error as error: assert error.diag.message_primary == code, error.diag.message_primary
                else: raise AssertionError('expected '+code)
            denied((signed[0], '00'*32), document, 'machine_provisioning_proof_invalid')
            denied(proof._signed_request(controller, owner[0], 'bind', request_body), document, 'machine_provisioning_proof_invalid')
            stale = ProvisioningProof(target, proof.key_id, 'ab'*32, clock=lambda: time.time()-120)
            denied(stale._signed_request(controller,owner[0],'trial-resource',request_body),document,'machine_provisioning_proof_invalid')
            denied(signed, document+' ', 'trial_resource_document_invalid')
            start = scope | dict(operation='begin',case_id=case['id'],action_id=action,inventory_id=inventory,plan_sha256='c'*64)
            lose['operation'] = 'begin'
            try: root.begin(scope,case['id'],action,inventory,'c'*64)
            except BillingUnavailable: pass
            else: raise AssertionError('lost begin exposed success')
            started = post(start); assert started.status_code == 200, started.text
            assert started.json()['result']['completed'] is False
            assert root.begin(scope,case['id'],action,inventory,'c'*64)==started.json()['result']
            assert db.execute('select count(*) from editorlm_private.trial_resource_removals where action_id=%s',(action,)).fetchone() == (1,)
            command = scope | dict(operation='claim',action_id=action,request_id=request,resource_id=disk)
            lose['operation'] = 'claim'
            try: root.claim(scope,action,request,disk,'c'*64)
            except BillingUnavailable: pass
            else: raise AssertionError('lost claim exposed send permission')
            replay = post(command); assert replay.status_code == 200, replay.text
            assert replay.json()['result']['send_allowed'] is False
            assert root.claim(scope,action,request,disk,'c'*64)==replay.json()['result']
            assert db.execute('select count(*) from editorlm_private.trial_resource_permits where action_id=%s',(action,)).fetchone() == (1,)
            assert post(scope | dict(operation='cancel',action_id=action)).json()['result'] == {'cancelled':False}
            assert root.cancel(scope,action)=={'cancelled':False}
            results = [dict(row,state='deleted') for row in resources]
            finish = scope | dict(operation='finish',action_id=action,plan_sha256='c'*64,results=results,evidence_sha256='d'*64)
            lose['operation'] = 'finish'
            try: root.complete(scope,action,case['id'],'c'*64,results,'d'*64)
            except BillingUnavailable: pass
            else: raise AssertionError('lost completion exposed success')
            assert db.execute('select state from editorlm_private.trial_retention_cases where id=%s',(case['id'],)).fetchone() == ('deleted',)
            # A completed receipt is recoverable for its exact old identity
            # even if an authorized later registration has already advanced.
            db.execute('update editorlm_private.machine_billing_bindings set instance_id=%s,revision=revision+1 where account_id=%s',
                       (str(uuid4()),owner[0]))
            finished = post(finish); assert finished.status_code == 200, finished.text
            assert finished.json()['result'] == dict(recorded=True,action_id=action,case_id=case['id'])
            assert root.complete(scope,action,case['id'],'c'*64,results,'d'*64)==finished.json()['result']
            assert post(scope | dict(operation='status')).status_code == 403
            assert post(finish,'b'*43).status_code == 403
            assert db.execute('select count(*) from auth.users where id=%s',(owner[0],)).fetchone() == (1,)
            # Abort a preparation whose inventory was never committed. The
            # durable receipt blocks a begin arriving late, even after rebind.
            at(6); other = account(); other_case = plan(other, history(other))['case']
            notice = advance(other_case['id'])['notice']; claim(notice['id']); accept(notice['id']); at(7)
            other_scope = dict(account_id=other[0], workspace_id=other[1], instance_id=other[2], binding_revision=1)
            other_action, other_inventory = str(uuid4()), str(uuid4())
            lose['operation'] = 'abort'
            try: root.abort(other_scope, other_case['id'], other_action, other_inventory, 'e'*64)
            except BillingUnavailable: pass
            else: raise AssertionError('lost abort exposed success')
            receipt = root.abort(other_scope, other_case['id'], other_action, other_inventory, 'e'*64)
            assert receipt['aborted'] is True
            db.execute('update editorlm_private.machine_billing_bindings set instance_id=%s,revision=revision+1 where account_id=%s',
                       (str(uuid4()),other[0]))
            assert root.abort(other_scope, other_case['id'], other_action, other_inventory, 'e'*64) == receipt
            try: root.begin(other_scope, other_case['id'], other_action, other_inventory, 'e'*64)
            except BillingConflict: pass
            else: raise AssertionError('aborted preparation accepted late begin')
            foreign_abort = other_scope | dict(operation='abort',case_id=other_case['id'],action_id=other_action,
                inventory_id=other_inventory,plan_sha256='e'*64)
            assert post(foreign_abort, 'b'*43).status_code == 403
            at(6); not_sent = account(); no_case = plan(not_sent, history(not_sent))['case']
            notice = advance(no_case['id'])['notice']; claim(notice['id']); accept(notice['id']); at(7)
            history(not_sent)
            no_scope = dict(account_id=not_sent[0],workspace_id=not_sent[1],instance_id=not_sent[2],binding_revision=1)
            no_action, no_inventory, no_request = (str(uuid4()) for _ in range(3))
            no_resources = [dict(id=disk,kind='documents_disk'),dict(id=not_sent[1],kind='workspace')]
            root.inventory(no_scope,no_inventory,no_resources,'b'*64,current[0].astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
            root.begin(no_scope,no_case['id'],no_action,no_inventory,'c'*64)
            lose['operation'] = 'claim'
            try: root.claim(no_scope,no_action,no_request,disk,'c'*64)
            except BillingUnavailable: pass
            else: raise AssertionError('lost claim exposed permit')
            assert root.abort(no_scope,no_case['id'],no_action,no_inventory,'c'*64)['aborted'] is False
            lose['operation'] = 'unsent'
            try: root.unsent(no_scope,no_action,no_request,disk,'c'*64,'f'*64)
            except BillingUnavailable: pass
            else: raise AssertionError('lost non-dispatch receipt exposed success')
            assert root.unsent(no_scope,no_action,no_request,disk,'c'*64,'f'*64)['recorded'] is True
            assert root.claim(no_scope,no_action,no_request,disk,'c'*64)['send_allowed'] is False
            assert root.abort(no_scope,no_case['id'],no_action,no_inventory,'c'*64)['aborted'] is True
            # History is a controller-only immutable receipt. Selecting the
            # shorter schedule and each deletion permission use that evidence.
            at(6); tracked=account()
            tracked_scope=dict(account_id=tracked[0],workspace_id=tracked[1],instance_id=tracked[2],binding_revision=1)
            old_case=root.status(tracked_scope); assert old_case['mode']=='standard'
            def evidence(*, complete=True, project=False, source=False):
                return dict(history_id=str(uuid4()),project_created=project,source_added=source,
                    complete_history=complete,evidence_sha256='9'*64,
                    observed_at=current[0].astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
            first_history=evidence()
            db.execute("create function editorlm_private.fail_history_test() returns trigger language plpgsql as $$ begin raise exception 'synthetic_history_failure'; end $$")
            db.execute('create trigger zz_history_test after insert on editorlm_private.trial_workspace_history for each row execute function editorlm_private.fail_history_test()')
            try:
                assert post(tracked_scope|dict(operation='history')|first_history).status_code==503
                assert db.execute('select count(*) from editorlm_private.trial_workspace_history where id=%s',
                    (first_history['history_id'],)).fetchone()==(0,)
            finally:
                db.execute('drop trigger zz_history_test on editorlm_private.trial_workspace_history')
                db.execute('drop function editorlm_private.fail_history_test()')
            lose['operation']='history'
            try:root.history(tracked_scope,**first_history)
            except BillingUnavailable:pass
            else:raise AssertionError('lost history response exposed success')
            receipt=root.history(tracked_scope,**first_history)
            assert receipt==first_history|{'recorded':True}
            assert db.execute('select count(*) from editorlm_private.trial_workspace_history where id=%s',
                (first_history['history_id'],)).fetchone()==(1,)
            assert post(tracked_scope|dict(operation='history')|first_history|{'project_created':True}).status_code==403
            assert post(tracked_scope|dict(operation='history')|first_history,'b'*43).status_code==403
            assert post(tracked_scope|dict(operation='history')|first_history|{'history_id':str(uuid4()),'observed_at':'2020-01-01T00:00:00.000000Z'}).status_code==503
            empty_case=root.status(tracked_scope)
            assert empty_case['mode']=='empty' and empty_case['case_id']!=old_case['case_id']
            assert db.execute('select state from editorlm_private.trial_retention_cases where id=%s',
                (old_case['case_id'],)).fetchone()==('cancelled',)
            notice=advance(empty_case['case_id'])['notice']; claim(notice['id']); accept(notice['id']); at(7)
            assert root.history(tracked_scope,**first_history)==receipt # Recover, never freshen old evidence.
            tracked_inventory,tracked_action=str(uuid4()),str(uuid4())
            resources=[dict(id=disk,kind='documents_disk'),dict(id=tracked[1],kind='workspace')]
            root.inventory(tracked_scope,tracked_inventory,resources,'b'*64,evidence()['observed_at'])
            try:root.begin(tracked_scope,empty_case['case_id'],tracked_action,tracked_inventory,'c'*64)
            except BillingUnavailable:pass
            else:raise AssertionError('stale empty history began physical deletion')
            root.history(tracked_scope,**evidence())
            root.begin(tracked_scope,empty_case['case_id'],tracked_action,tracked_inventory,'c'*64)
            at(7+91/86400)
            assert root.claim(tracked_scope,tracked_action,str(uuid4()),disk,'c'*64)=={'send_allowed':False,'state':'protected'}
            root.history(tracked_scope,**evidence())
            assert root.claim(tracked_scope,tracked_action,str(uuid4()),disk,'c'*64)['send_allowed'] is True
            root.history(tracked_scope,**evidence(complete=False))
            root.history(tracked_scope,**evidence()) # A later successful observation cannot repair lost history.
            assert root.claim(tracked_scope,tracked_action,str(uuid4()),tracked[1],'c'*64)=={'send_allowed':False,'state':'protected'}
            assert db.execute('select state from editorlm_private.trial_retention_cases where id=%s',
                (empty_case['case_id'],)).fetchone()==('deleting',) # No invented cancellation of the prior permit.
            # A gap before dispatch cancels the short schedule and keeps all
            # notices and policy history; later empty snapshots stay standard.
            at(6); gap=account()
            gap_scope=dict(account_id=gap[0],workspace_id=gap[1],instance_id=gap[2],binding_revision=1)
            root.history(gap_scope,**evidence()); short=root.status(gap_scope)
            root.history(gap_scope,**evidence(complete=False))
            root.history(gap_scope,**evidence())
            assert root.status(gap_scope)['mode']=='standard'
            assert db.execute('select state from editorlm_private.trial_retention_cases where id=%s',
                (short['case_id'],)).fetchone()==('cancelled',)
            for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_trial_notifier'):
                for signature in ('trial_history_protected(uuid)','trial_empty_history_current(uuid,uuid,uuid,uuid)',
                                  'record_trial_workspace_history(uuid,uuid,uuid,uuid,jsonb)'):
                    assert db.execute("select has_function_privilege(%s,%s,'execute')",(role,'editorlm_private.'+signature)).fetchone()==(False,)
            print('PASS signed history survives lost commits without refreshing old evidence; gaps and activity cannot be erased and every empty-trial deletion requires fresh complete history')
            specification=importlib.util.spec_from_file_location('trial_history_publication_probe',ROOT/'scripts/verify-trial-history-publication.py')
            publication=importlib.util.module_from_spec(specification);specification.loader.exec_module(publication)
            publication.verify(db,root,account,at,advance,claim,accept,current,controller,lose)
        print('PASS signed trial-resource HTTP and restricted SQL reject foreign/stale/tampered proofs, recover committed begin/finish after response loss and never resend a committed claim')
    finally:
        db.execute(original)
