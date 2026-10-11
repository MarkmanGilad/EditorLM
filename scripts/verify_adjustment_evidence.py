"""Conflicting financial reads remain immutable and cannot self-clear."""
from copy import deepcopy
import json

from adjustment_evidence_routes import evidence


def verify_adjustment_evidence(db,current,worker,store,enqueue,snapshot):
    saved=deepcopy(current)
    def scalar(statement,args=()):
        return db.execute(statement,args).fetchone()[0]
    def authorized(statement,args=(),aal='aal2',actor='bd000000-0000-4000-8000-000000000001'):
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps(dict(sub=str(actor),role='authenticated',aal=aal)),))
            result=scalar(statement,args)
            db.execute('reset role')
            return result
    query='select public.admin_get_editorlm_adjustment_evidence(%s,%s,%s,%s)'
    class Gateway:
        def _rpc(self,name,token,args):
            assert name=='admin_get_editorlm_adjustment_evidence' and token=='evidence-probe'
            return authorized(query,tuple(args[k] for k in ('p_environment','p_adjustment','p_offset','p_limit')))
    try:
        with db.transaction(force_rollback=True):
            current.update(status='approved',updated_at='2026-10-10T03:00:00Z')
            approved=deepcopy(current)
            before=snapshot()
            enqueue();assert worker.process_one()=='attention'
            amount=int(current['totals']['total'])+1
            current['items'][0].update(amount=str(amount),totals=dict(subtotal=str(amount),tax='0',total=str(amount)))
            current['totals'].update(subtotal=str(amount),tax='0',total=str(amount))
            enqueue();assert worker.process_one()=='attention'
            current.clear();current.update(approved)
            enqueue();assert worker.process_one()=='attention'
            rows=evidence(Gateway(),'evidence-probe','sandbox',current['id'],0)
            assert rows['total']==3 and [r['conflict'] for r in rows['rows']]==[False,True,False]
            assert [r['canonical'] for r in rows['rows']]==[True,False,True]
            assert len({r['projection_sha256'] for r in rows['rows']})==2
            assert {r['provider_updated_at'] for r in rows['rows']}=={rows['rows'][0]['provider_updated_at']}
            assert snapshot()==before
            assert scalar("select code from public.editorlm_incidents where operation_key=%s",('payment-adjustment:sandbox:'+current['id'],))=='payment_adjustment_observation_conflict'
            try:
                authorized("select public.admin_preview_editorlm_refund('sandbox',%s,'keep')",(current['id'],))
            except Exception as error:
                assert 'refund_evidence_conflict' in str(error)
            else:
                raise AssertionError('unreviewed conflict cleared itself')
            for claims in ({'aal':'aal1'},{'actor':rows['rows'][0]['account_id']}):
                try:
                    authorized(query,('sandbox',current['id'],0,30),**claims)
                except Exception as error:
                    assert 'admin_' in str(error)
                else:
                    raise AssertionError('read evidence without administrator MFA')
            assert evidence(Gateway(),'evidence-probe','sandbox',current['id'],3)['rows']==[]
            from verify_adjustment_recheck import verify_adjustment_recheck
            verify_adjustment_recheck(db,current,worker,store,enqueue,snapshot,authorized)
            from verify_adjustment_review import verify_adjustment_review
            verify_adjustment_review(db,current,worker,store,enqueue,snapshot,authorized)
            for role in ('anon','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
                assert not scalar("select has_function_privilege(%s,'public.admin_get_editorlm_adjustment_evidence(text,text,integer,integer)','EXECUTE')",(role,))
            for statement in ('update editorlm_private.adjustment_read_evidence set recorded_at=recorded_at','delete from editorlm_private.adjustment_read_evidence','truncate editorlm_private.adjustment_read_evidence'):
                try:
                    with db.transaction():
                        db.execute(statement)
                except Exception:
                    pass
                else:
                    raise AssertionError('read evidence mutable')
            current['updated_at']='2026-10-10T04:00:00Z'
            event=enqueue();job=deepcopy(store.job)
            receipts=scalar('select count(*) from editorlm_private.payment_adjustment_receipts')
            observations=scalar('select count(*) from editorlm_private.payment_adjustment_observations')
            db.execute("create function public.fail_read_evidence_probe() returns trigger language plpgsql as $$begin raise exception 'read_evidence_failure';end$$")
            db.execute('create trigger read_evidence_probe after insert on editorlm_private.adjustment_read_evidence for each row execute function public.fail_read_evidence_probe()')
            try:
                assert worker.process_one()=='uncertain' and 'read_evidence_failure' in store.last_error
                assert scalar('select count(*) from editorlm_private.payment_adjustment_receipts')==receipts
                assert scalar('select count(*) from editorlm_private.payment_adjustment_observations')==observations
                assert scalar('select count(*) from editorlm_private.adjustment_read_evidence')==3
                assert scalar('select state from editorlm_private.payment_events where event_id=%s',(event,))=='processing'
            finally:
                db.execute('drop trigger read_evidence_probe on editorlm_private.adjustment_read_evidence')
                db.execute('drop function public.fail_read_evidence_probe()')
            store.job=job;store.lost=True
            assert worker.process_one()=='uncertain'
            args=deepcopy(store.arguments)
            result=store.call('record_adjustment',*args)
            assert store.call('record_adjustment',*args)==result
            assert scalar('select count(*) from editorlm_private.adjustment_read_evidence')==4 and snapshot()==before
            print('PASS immutable normalized read history retains both sides of same-time conflict, requires MFA, resists self-clear and rolls back late journal failure before exact lost-reply recovery')
    finally:
        current.clear();current.update(saved)
