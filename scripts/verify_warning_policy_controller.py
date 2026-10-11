"""Local controller -> actual HTTP -> narrow SQL warning-policy read."""
from contextlib import contextmanager
from pathlib import Path
from threading import RLock
from types import SimpleNamespace
from uuid import uuid4
import hashlib
import sys

from fastapi import FastAPI
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb
from machine_billing import MachineBillingService,MachineControllers,register_machine_billing


def verify(db,manage,owner):
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'infrastructure/azure'))
    from workspace_billing_client import MachineBillingClient
    from workspace_billing_warning_policy import read
    controller,workspace,instance=db.execute('select controller_id,workspace_id,instance_id from editorlm_private.machine_billing_bindings where account_id=%s',(owner,)).fetchone()
    controller,workspace,instance=map(str,(controller,workspace,instance))
    @contextmanager
    def transaction():
        with db.transaction():
            db.execute('set local role editorlm_account_web')
            yield SimpleNamespace(connection=db,allow=lambda *args:True)
    service=MachineBillingService(SimpleNamespace(ledger_unit='microcredits',transaction=transaction),
        MachineControllers(((hashlib.sha256(('a'*43).encode()).hexdigest(),controller),)))
    app=FastAPI();register_machine_billing(app,service)
    record=dict(userId=owner,workspaceId=workspace,billingCompute=dict(instanceId=instance))
    control=SimpleNamespace(lock=RLock(),configuration={'billingControllerId':controller},read=lambda user:record)
    with TestClient(app) as http:
        class Bridge:
            def call(self,method,url,*,headers,body):
                assert method=='POST' and url=='https://test-account.editorlm.com/internal/cloud-billing/credit-warning-policy'
                response=http.post('/internal/cloud-billing/credit-warning-policy',headers=headers,json=body)
                return response.status_code,dict(response.headers),response.json()
        client=MachineBillingClient('https://test-account.editorlm.com','a'*43,target='dedicated-test',http=Bridge())
        current=manage('select public.admin_get_editorlm_credit_warning_policy()')['current']
        assert read(control,client,owner)==dict(revision=current['revision'],intervalMs=current['definition']['inactive_minutes']*60000)
        updated=manage('select public.admin_put_editorlm_credit_warning_policy(%s,%s,%s,%s)',
                       (current['revision'],Jsonb(current['definition']|dict(inactive_minutes=7)),str(uuid4()),'Local idle-warning delivery'))
        assert read(control,client,owner)==dict(revision=updated['revision'],intervalMs=420000)
        body=dict(account_id=owner,workspace_id=workspace,instance_id=instance)
        for field in body:
            response=http.post('/internal/cloud-billing/credit-warning-policy',headers={'Authorization':'Bearer '+'a'*43},
                               json=body|{field:str(uuid4())})
            assert response.status_code==403,response.status_code
        response=http.post('/internal/cloud-billing/credit-warning-policy',json=body)
        assert response.status_code==403,response.status_code
        for role in ('anon','authenticated','service_role','editorlm_payment_worker','editorlm_payment_monitor'):
            assert db.execute("select has_function_privilege(%s,'editorlm_web.machine_credit_warning_policy(uuid,uuid,uuid,uuid)','execute')",(role,)).fetchone()[0] is False
    print('PASS controller warning policy: current admin threshold through scoped HTTP and restricted SQL')
