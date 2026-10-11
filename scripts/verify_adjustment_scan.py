"""Real narrow SQL and synthetic Paddle: missed adjustment delivery recovery."""
from copy import deepcopy
import json
from uuid import uuid4

import httpx
from psycopg import sql
from psycopg.types.json import Jsonb

from paddle_api import PaddleAPI
from payment_store import PaymentStoreFault
from payment_worker import PaymentWorker
from test_paddle_adjustment import adjustment


def verify_adjustment_scan(db,configuration,transaction):
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    with db.transaction(force_rollback=True):
        original=adjustment()|dict(id='adj_'+'b'*26,transaction_id=transaction['id'],
            customer_id=transaction['customer_id'],subscription_id=transaction['subscription_id'],
            action='chargeback',type=None,status='approved',reason='private-scan-reason',updated_at='2026-10-10T02:00:00Z')
        original['items'][0]['item_id']=transaction['details']['line_items'][0]['id']
        unknown=deepcopy(original)|dict(id='adj_'+'a'*26,transaction_id='txn_'+'z'*26)
        calls=[]
        class Store:
            target=configuration.target
            lost=False
            job=None
            args=None
            error=None
            def call(self,method,*args):
                if method=='claim':
                    job,self.job=self.job,None
                    return job
                assert method in ('begin_adjustment_scan','finish_adjustment_scan','record_adjustment','finish')
                try:
                    with db.transaction():
                        db.execute('set local role editorlm_payment_worker')
                        values=[Jsonb(self.target)]+[Jsonb(v) if isinstance(v,dict) else v for v in args]
                        result=scalar(sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),sql.SQL(',').join(sql.Placeholder() for _ in values)),values)
                        db.execute('reset role')
                except Exception as error:
                    self.error=str(error)
                    raise PaymentStoreFault() from None
                if method=='finish_adjustment_scan':
                    self.args=deepcopy(args)
                    if self.lost:
                        self.lost=False
                        raise PaymentStoreFault()
                return result
        def provider(request):
            calls.append(request)
            assert request.method=='GET' and request.url.host=='sandbox-api.paddle.com' and request.url.path=='/adjustments'
            if 'id' in request.url.params:
                assert request.url.params['id']==original['id']
                rows,more=[original],False
            else:
                assert set(request.url.params)<= {'per_page','order_by','after'}
                after=request.url.params.get('after')
                rows,more=([unknown],True) if after is None else ([original],True) if after==unknown['id'] else ([],False)
            return httpx.Response(200,json={'data':rows,'meta':{'pagination':{'per_page':30,'has_more':more,
                'next':'https://sandbox-api.paddle.com/adjustments?after='+rows[-1]['id'] if more else ''}}})
        store=Store()
        api=PaddleAPI(configuration,transport=httpx.MockTransport(provider))
        worker=PaymentWorker(store,api)
        def pending():
            return scalar("select count(*) from editorlm_private.payment_events where event_type='adjustment.reconciled'")
        def ledger():
            return scalar('select count(*) from public.credit_ledger')
        def reset_due():
            db.execute("update editorlm_private.adjustment_scans set next_run_at=clock_timestamp()-interval '1 second' where environment='sandbox'")
        def process(event=None):
            if event is None:
                event=scalar("select event_id from editorlm_private.payment_events where event_type='adjustment.reconciled' and state='queued' order by first_received_at limit 1")
            jobs=db.execute("select to_jsonb(e) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e",(worker.worker_id,)).fetchall()
            store.job=next(row[0] for row in jobs if row[0]['event_id']==event)
            return worker.process_one()
        try:
            for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_monitor'):
                for signature in ('begin_adjustment_scan(jsonb,uuid)','finish_adjustment_scan(jsonb,uuid,uuid,jsonb)'):
                    assert not scalar('select has_function_privilege(%s,%s,\'EXECUTE\')',(role,'editorlm_payments.'+signature))
            reset_due()
            before=ledger()
            assert worker.reconcile_adjustments_one()=='adjustment_scan_page',store.error
            assert pending()==0 and ledger()==before  # foreign transaction ignored
            token=store.call('begin_adjustment_scan',worker.worker_id)['token']
            assert store.call('begin_adjustment_scan',str(uuid4())) is None
            bad={'after':None,'evidence_sha256':'a'*64,'items':[{'id':original['id'],'transaction_id':transaction['id'],
                'updated_at':'invalid','sha256':'a'*64}]}
            try:
                store.call('finish_adjustment_scan',worker.worker_id,token,bad)
            except PaymentStoreFault:
                assert 'payment_scan_page_invalid' in store.error
            else:
                raise AssertionError('invalid scan accepted')
            db.execute("update editorlm_private.adjustment_scans set lease_until=clock_timestamp()-interval '1 second'")
            pages=scalar('select count(*) from editorlm_private.adjustment_scan_pages')
            db.execute("create function public.fail_adjustment_scan_probe() returns trigger language plpgsql as $$begin raise exception 'adjustment_scan_failure';end$$")
            db.execute('create trigger adjustment_scan_probe after insert on editorlm_private.adjustment_scan_findings for each row execute function public.fail_adjustment_scan_probe()')
            try:
                assert worker.reconcile_adjustments_one()=='adjustment_scan_uncertain'
                assert 'adjustment_scan_failure' in store.error
                assert pending()==0 and scalar('select count(*) from editorlm_private.adjustment_scan_pages')==pages
                assert scalar('select after_id from editorlm_private.adjustment_scans')==unknown['id']
            finally:
                db.execute('drop trigger adjustment_scan_probe on editorlm_private.adjustment_scan_findings')
                db.execute('drop function public.fail_adjustment_scan_probe()')
            db.execute("update editorlm_private.adjustment_scans set lease_until=clock_timestamp()-interval '1 second'")
            store.lost=True
            assert worker.reconcile_adjustments_one()=='adjustment_scan_uncertain'
            assert pending()==1 and ledger()==before
            assert store.call('finish_adjustment_scan',*store.args)=={'complete':False,'items':1}
            assert PaymentWorker(store,api).reconcile_adjustments_one()=='adjustment_scan_completed'
            assert scalar('select after_id is null and last_success_at is not null from editorlm_private.adjustment_scans')
            outcome=process()
            assert outcome=='processed',(outcome,store.error,db.execute("select state,error_code from editorlm_private.payment_events where event_type='adjustment.reconciled'").fetchall())
            assert ledger()==before+1  # confirmed chargeback, after individual GET
            assert scalar('select count(*) from editorlm_private.payment_adjustment_observations where adjustment_id=%s',(original['id'],))==1
            # A late authentic webhook is independently processed, never debits twice.
            event='late_adjustment_'+uuid4().hex
            scalar("select editorlm_private.receive_payment_event('sandbox',%s,%s,'adjustment.updated','adjustment',%s,clock_timestamp())",(event,'f'*64,original['id']))
            assert process(event)=='processed' and ledger()==before+1
            reset_due()
            for expected in ('adjustment_scan_page','adjustment_scan_page','adjustment_scan_completed'):
                assert worker.reconcile_adjustments_one()==expected,store.error
            assert pending()==1 and ledger()==before+1
            # Changes to an older ID are found by the next complete pass.
            original.update(status='reversed',updated_at='2026-10-10T03:00:00Z')
            reset_due()
            for expected in ('adjustment_scan_page','adjustment_scan_page','adjustment_scan_completed'):
                assert worker.reconcile_adjustments_one()==expected,store.error
            assert pending()==2 and process()=='attention'
            assert scalar('select count(*) from editorlm_private.payment_adjustment_observations where adjustment_id=%s',(original['id'],))==2
            assert ledger()==before+1  # reversal still needs audited review
            receipts=scalar('select jsonb_agg(request) from editorlm_private.adjustment_scan_pages')
            assert 'private-scan-reason' not in json.dumps(receipts)
            assert all(request.method=='GET' for request in calls)
            print('PASS missing adjustment scan resumes pages, rolls back late failure, recovers lost receipts, ignores foreign ownership and settles one chargeback despite repeat scan and late webhook')
        finally:
            api.close()
