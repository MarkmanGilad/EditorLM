"""Audited nonpayment resolution with genuine local roles, receipts and rollback."""
import json
from uuid import uuid4


def verify_addon_nonpayment(db,preparation,owner,snapshot):
    administrator='bd000000-0000-4000-8000-000000000001'
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    def admin(statement,args=(),actor=administrator,aal='aal2'):
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=actor,role='authenticated',aal=aal)),))
            result=scalar(statement,args)
            db.execute('reset role')
            return result
    def reject(fn,code):
        try:
            with db.transaction():
                fn()
        except Exception as error:
            assert code in str(error),str(error)
        else:
            raise AssertionError('invalid nonpayment resolution accepted: '+code)
    preview_sql='select public.admin_preview_editorlm_addon_nonpayment(%s)'
    apply_sql='select public.admin_resolve_editorlm_addon_nonpayment(%s,%s,%s,%s)'
    receipt_sql='select public.admin_get_editorlm_addon_nonpayment_operation(%s,%s,%s,%s)'
    quote=admin(preview_sql,(preparation,))
    args=(preparation,quote['preview_sha256'],str(uuid4()),'Verified canceled unpaid addon')
    with db.transaction(force_rollback=True):
        verify_website(admin,administrator,preparation)
    for actor,aal,code in ((owner,'aal2','admin_required'),(administrator,'aal1','admin_mfa_required')):
        for statement,values in ((preview_sql,(preparation,)),(apply_sql,args),(receipt_sql,args)):
            reject(lambda:admin(statement,values,actor,aal),code)
    before=snapshot()
    reject(lambda:admin(apply_sql,(preparation,'f'*64,*args[2:])),'addon_review_stale')
    with db.transaction(force_rollback=True):
        db.execute('alter table editorlm_private.addon_nonpayment_reads disable trigger addon_nonpayment_immutable')
        db.execute("update editorlm_private.addon_nonpayment_reads set recorded_at=recorded_at-interval '6 minutes' where id=%s",(quote['read_id'],))
        db.execute('alter table editorlm_private.addon_nonpayment_reads enable trigger addon_nonpayment_immutable')
        reject(lambda:admin(apply_sql,args),'addon_nonpayment_fresh_read_required')
    with db.transaction(force_rollback=True):
        db.execute("update editorlm_private.payment_subscriptions set lifecycle_revision=lifecycle_revision+1 where account_id=%s",(owner,))
        reject(lambda:admin(apply_sql,args),'addon_nonpayment_review_required')
    with db.transaction(force_rollback=True):
        scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'transaction.completed','transaction',%s,clock_timestamp())",
            ('evt_'+uuid4().hex[:26],'c'*64,quote['transaction_id']))
        reject(lambda:admin(apply_sql,args),'addon_nonpayment_review_required')
    with db.transaction(force_rollback=True):
        db.execute('alter table editorlm_private.subscription_addon_sends disable trigger addon_send_immutable')
        db.execute("update editorlm_private.subscription_addon_sends set send_before=clock_timestamp()+interval '30 seconds' where preparation_id=%s",(preparation,))
        db.execute('alter table editorlm_private.subscription_addon_sends enable trigger addon_send_immutable')
        reject(lambda:admin(apply_sql,args),'addon_nonpayment_review_required')
    db.execute("create function public.fail_nonpayment_audit_probe() returns trigger language plpgsql as $$ begin raise exception 'nonpayment_audit_failure'; end $$")
    db.execute('create trigger fail_nonpayment_audit_probe before insert on public.editorlm_admin_audit for each row execute function public.fail_nonpayment_audit_probe()')
    try:
        reject(lambda:admin(apply_sql,args),'nonpayment_audit_failure')
        assert snapshot()==before
        assert scalar('select count(*) from editorlm_private.addon_nonpayment_resolutions where preparation_id=%s',(preparation,))==0
        assert admin(receipt_sql,args)=={'state':'not_confirmed'}
    finally:
        db.execute('drop trigger fail_nonpayment_audit_probe on public.editorlm_admin_audit')
        db.execute('drop function public.fail_nonpayment_audit_probe()')
    result=admin(apply_sql,args)
    assert result['state']=='rejected' and result['read_id']==quote['read_id']
    assert snapshot()==before|{'state':'rejected'},'nonpayment resolution changed funds or financial proof'
    assert admin(apply_sql,args)==result
    assert admin(receipt_sql,args)==dict(state='committed',result=result)
    reject(lambda:admin(apply_sql,(*args[:-1],'Different scope')),'action_conflict')
    reject(lambda:db.execute('delete from editorlm_private.addon_nonpayment_resolutions'),'payment_evidence_immutable')
    context=scalar('select editorlm_private.addon_send_context(%s,%s)',(owner,preparation))
    assert context['should_send'] is False and context['state']=='rejected'
    queue=admin("select public.admin_get_editorlm_addon_queue('sandbox',0,50)")
    assert all(row['id']!=preparation for row in queue['rows'])
    current=scalar("select event_id from editorlm_private.payment_rechecks where kind='addon' and resource_id=%s",(preparation,))
    reviewed=admin('select public.admin_recheck_editorlm_addon(%s,%s,%s,%s)',
        (preparation,current,str(uuid4()),'Already resolved addon attempt'))
    assert reviewed['outcome']=='no_longer_pending' and reviewed['event_id']==current
    assert snapshot()==before|{'state':'rejected'}
    for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        for signature in ('admin_preview_editorlm_addon_nonpayment(uuid)',
            'admin_resolve_editorlm_addon_nonpayment(uuid,text,uuid,text)','admin_get_editorlm_addon_nonpayment_operation(uuid,text,uuid,text)'):
            assert not scalar("select has_function_privilege(%s,%s,'EXECUTE')",(role,'public.'+signature))
    print('PASS MFA nonpayment resolution requires fresh unchanged terms, rolls back late audit failure, releases only the addon barrier and recovers the same permanent receipt without money changes or another send permit')


def verify_website(admin,administrator,preparation):
    from contextlib import closing
    import html
    import secrets
    import httpx
    from fastapi.testclient import TestClient
    from account_gateway import AccountGateway
    from auth_provider import AuthSession
    from browser_routes import SESSION_COOKIE
    from browser_sessions import BrowserSessions
    from email_signin import EmailSignIn
    from test_auth import MemoryStore
    from test_browser import BrowserProvider
    from test_admin_web import hidden_fields
    PATH='/admin/payment-addons/nonpayment'
    from web_app import create_app
    routes={
        'get_editorlm_admin_context':('select public.get_editorlm_admin_context()',()),
        'admin_preview_editorlm_addon_nonpayment':('select public.admin_preview_editorlm_addon_nonpayment(%s)',('p_id',)),
        'admin_resolve_editorlm_addon_nonpayment':('select public.admin_resolve_editorlm_addon_nonpayment(%s,%s,%s,%s)',
            ('p_id','p_preview_sha256','p_action_id','p_reason')),
        'admin_get_editorlm_addon_nonpayment_operation':('select public.admin_get_editorlm_addon_nonpayment_operation(%s,%s,%s,%s)',
            ('p_id','p_preview_sha256','p_action_id','p_reason'))}
    calls=[]
    def transport(request):
        assert request.url.host=='127.0.0.1' and request.headers['authorization']=='Bearer nonpayment-admin-probe'
        name=request.url.path.rsplit('/',1)[-1];args=json.loads(request.content)
        statement,keys=routes[name]
        assert set(args)==set(keys)
        values=tuple(args[key] for key in keys);calls.append((name,values))
        result=admin(statement,values)
        if name=='admin_resolve_editorlm_addon_nonpayment':
            raise httpx.ReadTimeout('synthetic lost reply after real SQL resolution')
        return httpx.Response(200,json=result)
    now=1000000;origin='https://app.editorlm.com'
    class AdminProvider(BrowserProvider):
        def verified_user(self,token):
            assert token=='nonpayment-admin-probe'
            return super().verified_user(token)|{'id':administrator}
    store=MemoryStore(lambda:now);provider=AdminProvider();sessions=BrowserSessions(store,provider,clock=lambda:now)
    with store.transaction() as tx:
        cookie=sessions.issue(tx,AuthSession('nonpayment-admin-probe','refresh-probe',3600,administrator),'en')
    context=sessions.read(cookie)
    with closing(AccountGateway('http://127.0.0.1','sb_publishable_fixture',local_test=True,ledger_unit='microcredits',
            transport=httpx.MockTransport(transport))) as gateway:
        app=create_app(EmailSignIn(store,provider,secrets.token_bytes(32),clock=lambda:now),origin,gateway)
        with TestClient(app,base_url=origin,follow_redirects=False) as client:
            client.cookies.set(SESSION_COOKIE,cookie)
            fields=dict(csrf=context.csrf,preparation_id=preparation,reason='Verified <unpaid>')
            headers={'origin':origin}
            response=client.post(PATH+'/preview',data=fields,headers=headers)
            assert response.status_code==200 and 'Verified &lt;unpaid&gt;' in response.text,response.text
            consent={k:html.unescape(v) for k,v in hidden_fields(response).items()}|{'confirmed':'yes'}
            for _ in range(2):
                response=client.post(PATH,data=consent,headers=headers)
                assert response.status_code==200 and 'Unpaid subscription change closed' in response.text,response.text
                assert calls[-1][0]=='admin_get_editorlm_addon_nonpayment_operation'
                assert calls[-1][1]==next(args for name,args in reversed(calls) if name=='admin_resolve_editorlm_addon_nonpayment')
    print('PASS real nonpayment HTTP preview/consent uses MFA SQL and recovers a lost committed reply without resending the addon')
