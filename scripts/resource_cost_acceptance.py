"""Physical-sample acceptance inside the disposable localhost credit fixture."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import deepcopy
from datetime import timezone
import json
from pathlib import Path
import sys
from types import SimpleNamespace
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb


def verify(call, db, admin, other, deny):
    from test_resource_observations import sample
    from test_cost_catalog import quote
    import test_machine_billing as boundary
    controller = boundary.CONTROLLER
    workspace, instance = str(uuid4()), str(uuid4())
    binding = dict(controller_id=controller, account_id=admin, workspace_id=workspace, instance_id=instance,
                   revision=1, target='dedicated-test', resource='observed-vm', disk_gib=16)
    db.execute('insert into editorlm_private.machine_binding_operations(controller_id,operation_id,account_id,request,receipt) values(%s,%s,%s,%s,%s)',
               (controller, str(uuid4()), admin, Jsonb({}), Jsonb(binding)))
    costs = [quote('machine', resource='observed-vm', provider_sku='Synthetic_Observed_VM'),
             quote('disk', resource='observed-os', provider_sku='Synthetic_Observed_OS', capacity_gib=64),
             quote('disk', resource='observed-data', provider_sku='Synthetic_Observed_Data', capacity_gib=16)]
    price_ids = [str(uuid4()) for _ in costs]
    for identity, value in zip(price_ids, costs):
        call('select public.admin_put_editorlm_cost_quote(%s,0,%s,%s,%s)', (identity, Jsonb(value), str(uuid4()), 'Synthetic observed cost'))

    def now(): return db.execute('select clock_timestamp()').fetchone()[0].astimezone(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')
    prototype = sample()
    def fresh(previous=None):
        value = sample(account_id=admin, workspace_id=workspace, instance_id=instance, sampled_at=now(), previous_id=previous)
        value['resources'] = deepcopy(prototype['resources'])
        for item, cost in zip(value['resources'], costs):
            item['provider_sku'] = cost['provider_sku']
            if item['role'] == 'machine': item['resource'] = cost['resource']
        return value

    sql_ = 'select editorlm_web.record_resource_cost_sample(%s,%s)'
    def send(value, **kwargs): return call(sql_, (controller, json.dumps(value)), role='editorlm_account_web', **kwargs)
    first = fresh()
    for role in ('authenticated', 'service_role', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
        deny(lambda role=role: call(sql_, (controller, json.dumps(first)), role=role), 'permission denied')
    deny(lambda: call(sql_, (other, json.dumps(first)), role='editorlm_account_web'), 'machine_binding_invalid')
    result = send(first)
    assert result['id'] == first['id'] and result['controller_id'] == controller
    assert send(first) == result
    stored = db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (first['id'],)).fetchone()[0]
    assert [v['status'] for v in stored] == ['priced'] * 3
    assert [v['quote']['quote_id'] for v in stored] == price_ids
    assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
    print('PASS resource samples require registered controller ownership and pin supplier evidence without charging credits')

    changed = deepcopy(first); changed['resources'][2]['used_bytes'] = '0'
    deny(lambda: send(changed), 'resource_observation_conflict')
    for mutate in [lambda v: v.update(binding_revision=True), lambda v: v.update(binding_revision=2),
                   lambda v: v['resources'][0].update(role=None), lambda v: v['resources'][2].update(used_bytes='17179869185'),
                   lambda v: v['resources'][2].update(state='absent'), lambda v: v.update(sampled_at='9999-01-01T00:00:00.000000Z')]:
        value = fresh(first['id']); mutate(value)
        deny(lambda: send(value), 'machine_binding_invalid' if value['binding_revision'] == 2 else 'resource_observation_invalid')
    deny(lambda: send(fresh()), 'resource_observation_conflict')
    for statement in ('update editorlm_private.resource_cost_samples set observation=observation',
                      'delete from editorlm_private.resource_cost_samples', 'truncate editorlm_private.resource_cost_samples'):
        deny(lambda: db.execute(statement), 'resource_cost_sample_immutable')
    print('PASS resource sample replay binds exact facts and rejects malformed time identity usage and mutable history')

    # Later prices do not rewrite the quote stored with an older observation.
    new_cost = costs[2] | {'cost_microusd': '9000000'}
    call('select public.admin_put_editorlm_cost_quote(%s,1,%s,%s,%s)', (price_ids[2], Jsonb(new_cost), str(uuid4()), 'Synthetic newer cost'))
    assert send(first) == result
    assert db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (first['id'],)).fetchone()[0] == stored
    second = fresh(first['id'])
    second['resources'][0]['power'] = 'deallocated'
    send(second)
    revised = db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (second['id'],)).fetchone()[0]
    assert revised[2]['quote']['revision'] == 2
    assert revised[2]['quote']['definition']['cost_microusd'] == '9000000'
    # Disabled/retired bindings remain valid history for queued cost facts.
    db.execute('insert into editorlm_private.machine_billing_bindings(workspace_id,account_id,controller_id,instance_id,resource,disk_gib,target,enabled,revision) values(%s,%s,%s,%s,%s,16,%s,false,2)',
               (workspace, admin, controller, str(uuid4()), 'new-instance', 'dedicated-test'))
    third = fresh(second['id']); send(third)
    print('PASS archived or replaced bindings retain cost history and later price versions never reprice previous samples')

    candidates = [fresh(third['id']), fresh(third['id'])]
    params = dict(host='127.0.0.1', port=db.info.port, user='postgres', password='', dbname=db.info.dbname, sslmode='disable')
    def concurrent(value):
        with psycopg.connect(**params, autocommit=True) as connection:
            try: return send(value, connection=connection)['id']
            except psycopg.Error as error: return error.diag.message_primary
    with ThreadPoolExecutor(max_workers=2) as executor: results = list(executor.map(concurrent, candidates))
    assert results.count('resource_observation_conflict') == 1, results
    winner = next(r for r in results if r != 'resource_observation_conflict')
    final = fresh(winner)
    db.execute("create function public.synthetic_resource_failure() returns trigger language plpgsql as $$ begin raise exception 'synthetic_resource_failure'; end $$; create trigger synthetic_resource_failure before insert on editorlm_private.resource_cost_samples for each row execute function public.synthetic_resource_failure();")
    deny(lambda: send(final), 'synthetic_resource_failure')
    assert db.execute('select count(*) from editorlm_private.resource_cost_samples where id=%s', (final['id'],)).fetchone()[0] == 0
    db.execute('drop trigger synthetic_resource_failure on editorlm_private.resource_cost_samples; drop function public.synthetic_resource_failure()')
    send(final)
    read = 'select public.admin_get_editorlm_resource_samples(%s,null,null)'
    deny(lambda: call(read, (admin,), actor=other), 'admin_required')
    deny(lambda: call(read, (admin,), aal='aal1'), 'admin_mfa_required')
    rows = call(read, (admin,))
    assert rows['account_id'] == admin and len(rows['rows']) == 5 and rows['rows'][0]['id'] == final['id'] and not rows['has_more']
    deny(lambda: call('select count(*) from editorlm_private.resource_cost_samples', role='editorlm_account_web'), 'permission denied')
    assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
    print('PASS concurrent samples append once and failed storage rolls back while administrator history requires MFA')

    # Use the actual controller client, internal HTTP boundary and SQL role.
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from machine_billing import MachineBillingService, machine_configuration, register_machine_billing
    from web_app import SafeRequests
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'infrastructure/azure'))
    from workspace_billing_client import MachineBillingClient
    from workspace_billing import BillingUnavailable
    @contextmanager
    def transaction():
        with db.transaction():
            db.execute('set local role editorlm_account_web')
            yield SimpleNamespace(connection=db, allow=lambda *_: True)
    service = MachineBillingService(SimpleNamespace(ledger_unit='microcredits', transaction=transaction),
                                    machine_configuration(boundary.CONFIG, boundary.TARGET))
    app = FastAPI(); app.add_middleware(SafeRequests, origin=boundary.TARGET.web_origin); register_machine_billing(app, service)
    origin = 'https://billing-test.editorlm.com'
    pending = fresh(final['id'])
    with TestClient(app, base_url=origin) as http:
        class Transport:
            lose = True
            def call(self, method, url, *, headers, body):
                assert method == 'POST' and url == origin + '/internal/cloud-billing/observe-resources'
                response = http.post('/internal/cloud-billing/observe-resources', json=body, headers=headers)
                if self.lose and response.status_code == 200:
                    self.lose = False
                    raise TimeoutError('Synthetic lost committed observation')
                return response.status_code, dict(response.headers), response.json()
        adapter = MachineBillingClient(origin, boundary.TOKEN, target='dedicated-test', http=Transport())
        try: adapter.observe_resources(controller, pending)
        except BillingUnavailable: pass
        else: raise AssertionError('lost response was not preserved')
        recovered = adapter.observe_resources(controller, pending)
        assert recovered['id'] == pending['id']
        assert db.execute('select count(*) from editorlm_private.resource_cost_samples where id=%s', (pending['id'],)).fetchone()[0] == 1
        assert http.post('/internal/cloud-billing/observe-resources', json=pending).status_code == 403
    # Preserve uncertainty about expenses instead of substituting a zero price.
    duplicate = costs[2] | {'resource': 'another-observed-data'}
    call('select public.admin_put_editorlm_cost_quote(%s,0,%s,%s,%s)', (str(uuid4()), Jsonb(duplicate), str(uuid4()), 'Synthetic ambiguous SKU'))
    from resource_observations import RESOURCE_FIELDS
    unknown = fresh(pending['id'])
    for index, state in ((0, 'unknown'), (1, 'absent')):
        unknown['resources'][index] = dict.fromkeys(RESOURCE_FIELDS) | dict(role=unknown['resources'][index]['role'], state=state)
    send(unknown)
    evidence = db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (unknown['id'],)).fetchone()[0]
    assert [r['status'] for r in evidence] == ['unknown', 'absent', 'ambiguous']
    assert all(r['quote'] is None for r in evidence)
    missing = fresh(unknown['id']); missing['resources'][2]['provider_sku'] = 'Synthetic_Unpriced'
    send(missing)
    evidence = db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (missing['id'],)).fetchone()[0]
    assert evidence[2]['status'] == 'missing' and evidence[2]['quote'] is None
    assert db.execute('select count(*) from public.credit_ledger').fetchone()[0] == 0
    print('PASS real resource client HTTP and SQL recover one sample after a lost receipt and retain unknown absent ambiguous and missing price evidence')

    from resource_cost_periods import read_period
    read_sql='select public.admin_get_editorlm_resource_cost_period(%s,%s,%s)'
    period_args=(admin,first['sampled_at'],missing['sampled_at'])
    for role in ('editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor','service_role'):
        deny(lambda role=role:call(read_sql,period_args,role=role),'permission denied')
    deny(lambda:call(read_sql,period_args,aal='aal1'),'admin_mfa_required')
    deny(lambda:call(read_sql,period_args,actor=other),'admin_required')
    value=call(read_sql,period_args)
    assert value['complete'] and value['samples'][0]==first and value['samples'][-1]==missing
    disk_versions=[q for q in value['quotes'] if q['quote_id']==price_ids[2]]
    assert [q['revision'] for q in disk_versions]==[1,2]
    class Reader:
        def _rpc(self,function,token,args):
            assert function=='admin_get_editorlm_resource_cost_period'
            return call(read_sql,(args['p_account'],args['p_start'],args['p_end']))
    estimate=read_period(Reader(),'synthetic',admin,first['sampled_at'],missing['sampled_at'])
    assert estimate['exact_microusd']>0 and not estimate['complete']
    assert any(q['quote_id']==price_ids[2] and q['revision']==2 for q in estimate['quotes'])
    assert db.execute('select count(*) from public.credit_ledger').fetchone()[0]==0
    print('PASS resource period snapshot retains historical price transitions and MFA authority with explicit incomplete coverage and no financial writes')

    # Read-only aggregation fixture, deliberately seeded as historical rows;
    # this is not an acceptance claim for the financial writer itself.
    for who,kind,amount,at in [(admin,'embedding_usage',-12,first['sampled_at']),
                              (admin,'machine_usage',-34,first['sampled_at']),
                              (admin,'ocr_usage',-56,first['sampled_at']),
                              (other,'ocr_usage',-900,first['sampled_at']),
                              (admin,'embedding_usage',-100,missing['sampled_at']),
                              (admin,'adjustment',100,first['sampled_at'])]:
        db.execute('insert into public.credit_ledger(account_id,kind,delta_tokens,operation_key,reason,created_at) values(%s,%s,%s,%s,%s,%s)',
                   (who,kind,amount,'synthetic-resource-report-'+str(uuid4()),'Synthetic read-only report fixture',at))
    rate=db.execute("select resource,revision from editorlm_private.credit_rate_versions where kind='machine' limit 1").fetchone()
    assert rate is not None
    for at in (first['sampled_at'],missing['sampled_at']):
        db.execute("""insert into editorlm_private.machine_credit_hours(id,account_id,workspace_id,instance_id,cycle_id,hour_number,
          resource,rate_revision,reserved_units,measured_microseconds,charged_units,state,completed_at)
          values(%s,%s,%s,%s,%s,0,%s,%s,1,3600000000,1,'settled',%s)""",
          (str(uuid4()),admin,workspace,instance,str(uuid4()),rate[0],rate[1],at))
    summary=read_period(Reader(),'synthetic',admin,first['sampled_at'],missing['sampled_at'])
    assert summary['credit_units']==dict(embedding='12',machine='34',ocr='56')
    assert summary['settled_machine_microseconds']=='3600000000'
    website_report(call,db,admin,first['sampled_at'],missing['sampled_at'])


def website_report(call,db,admin,start,end):
    import httpx,secrets
    from unittest.mock import patch
    from psycopg import sql
    from fastapi.testclient import TestClient
    from account_gateway import AccountGateway
    from auth_provider import AuthSession
    from browser_routes import SESSION_COOKIE
    from browser_sessions import BrowserSessions
    from email_signin import EmailSignIn
    from test_auth import MemoryStore
    from test_browser import BrowserProvider
    from web_app import create_app
    state={'aal':'aal2'};names=[]
    def rpc(request):
        assert request.url.host=='127.0.0.1'
        name=request.url.path.rsplit('/',1)[-1];names.append(name);args=json.loads(request.content)
        assert name in {'get_editorlm_admin_context','admin_get_editorlm_resource_cost_period'}
        statement=sql.SQL('select public.{}({})').format(sql.Identifier(name),sql.SQL(',').join(
            sql.SQL('{} => %s').format(sql.Identifier(k)) for k in args))
        try:return httpx.Response(200,json=call(statement,tuple(args.values()),aal=state['aal']))
        except psycopg.Error as error:return httpx.Response(400,json={'message':error.diag.message_primary})
    class Auth(BrowserProvider):
        def verified_user(self,token):return super().verified_user(token)|{'id':admin}
    store,provider=MemoryStore(lambda:1000000),Auth()
    sessions=BrowserSessions(store,provider,clock=store.clock)
    with store.transaction() as tx:cookie=sessions.issue(tx,AuthSession('browser-access','browser-refresh',3600,admin),'en')
    gateway=AccountGateway('http://127.0.0.1','sb_publishable_fixture',local_test=True,ledger_unit='microcredits',transport=httpx.MockTransport(rpc))
    before=db.execute('select count(*) from public.credit_ledger').fetchone()[0]
    try:
        origin='https://test-account.editorlm.com'
        with TestClient(create_app(EmailSignIn(store,provider,secrets.token_bytes(32),clock=store.clock),origin,gateway),
                        base_url=origin,follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE,cookie)
            # Calendar selection is separately unit-tested. Bind this HTTP/SQL
            # acceptance to the precise synthetic history's existing times.
            with patch('resource_cost_routes.period',return_value=(start,end)):
                response=client.get('/admin/resource-costs?account='+admin+'&month='+start[:7])
                assert response.status_code==200,response.text
                for text in ('Partial coverage','Documents disk','0.000012 credits','0.000034 credits','0.000056 credits',
                             'Settled measured machine hours: 1.000000','Price evidence used'):
                    assert text in response.text,text
                assert response.headers['cache-control']=='no-store'
                names.clear();state['aal']='aal1'
                assert client.get('/admin/resource-costs?account='+admin).headers['location']=='/admin/mfa'
                assert names==['get_editorlm_admin_context']
        assert db.execute('select count(*) from public.credit_ledger').fetchone()[0]==before
    finally:gateway.close()
    print('PASS real monthly resource website shows exact per-kind settled credits hours historical supplier sources and partial coverage behind MFA without financial writes')
