"""Financial overlap after an authorized upgrade send, on disposable SQL only.

Provider projections are synthetic fixture observations. This verifies the
settlement/credit integration, not provider authentication or live acceptance.
"""
from datetime import timedelta
import json
from uuid import uuid4

from psycopg.types.json import Jsonb
from paddle_adjustment import adjustment_observation
from paddle_payment import iso
from test_paddle_adjustment import adjustment


def verify_upgrade_refunds(db,owner,action,original,scalar):
    administrator=str(scalar('select account_id from public.editorlm_admins where enabled order by account_id limit 1'))
    def admin(statement,args):
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",
                (json.dumps(dict(sub=administrator,role='authenticated',aal='aal2')),))
            result=scalar(statement,args)
            db.execute('reset role')
            return result
    def balances():
        return scalar("select jsonb_build_object('lots',(select jsonb_agg(to_jsonb(a) order by id) "
            "from editorlm_private.paid_credit_allocations a where account_id=%s),"
            "'free',(select jsonb_agg(to_jsonb(a) order by id) from public.editorlm_free_allocations a where account_id=%s),"
            "'entitlement',(select to_jsonb(e) from public.embedding_entitlements e where account_id=%s),"
            "'ledger',(select count(*) from public.credit_ledger))",(owner,owner,owner))
    def observe(raw):
        projection=adjustment_observation(raw)
        db.execute('insert into editorlm_private.payment_adjustment_observations '
            '(environment,adjustment_id,provider_updated_at,purchase_id,projection,projection_sha256,evidence_sha256) '
            "values('sandbox',%s,%s,%s,%s,encode(sha256(convert_to(%s::jsonb::text,'UTF8')),'hex'),%s)",
            (raw['id'],raw['updated_at'],original['id'],Jsonb(projection),Jsonb(projection),'f'*64))
    denominator=int(original['facts']['amount_minor'])
    for choice in ('keep','cancel_unused'):
        for full in (False,True):
            with db.transaction(force_rollback=True):
                amount=denominator if full else max(1,denominator//3)
                raw=adjustment()
                now=scalar('select clock_timestamp()')
                raw.update(id='adj_'+uuid4().hex[:26],transaction_id=original['transaction_id'],
                    subscription_id=original['subscription_id'],created_at=iso(now),updated_at=iso(now))
                raw['items'][0].update(item_id=original['line_id'],amount=str(amount),
                    totals=dict(subtotal=str(amount),tax='0',total=str(amount)))
                raw['totals'].update(subtotal=str(amount),tax='0',total=str(amount))
                observe(raw)
                before=balances()
                quote=admin('select public.admin_preview_editorlm_refund(%s,%s,%s)',('sandbox',raw['id'],choice))
                decision=admin('select public.admin_decide_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                    ('sandbox',raw['id'],choice,quote['preview_sha256'],str(uuid4()),'Refund during dispatched upgrade'))
                assert decision['result']['state']=='waiting_for_upgrade',decision
                assert balances()==before,'refund bypassed the authorized upgrade barrier'
                settled=scalar('select editorlm_private.settle_subscription_upgrade(%s,%s)',(owner,action))
                assert settled['period']['allocated']
                after=balances()
                assert scalar('select editorlm_private.apply_purchase_refunds(%s)',(original['id'],))['state']=='done'
                assert balances()==after,'old refund debited replacement or independent credit'
                assert scalar('select editorlm_private.purchase_rights_allowed(%s)',(settled['purchase_id'],))
                assert scalar('select editorlm_private.allocate_paid_purchase_period(%s)',(original['id'],))==dict(allocated=False,reason='purchase_replaced')
                raw.update(status='reversed',updated_at=iso(now+timedelta(seconds=1)))
                observe(raw)
                reverse=admin('select public.admin_preview_editorlm_refund_reversal(%s,%s,%s)',('sandbox',raw['id'],raw['id']))
                receipt=admin('select public.admin_reverse_editorlm_refund(%s,%s,%s,%s,%s,%s)',
                    ('sandbox',raw['id'],raw['id'],reverse['preview_sha256'],str(uuid4()),'Reversal after upgrade settlement'))
                assert receipt['result']['state']=='done' and receipt['result']['restored_units']=='0'
                assert balances()==after,'reversal revived a retired old allocation'
                assert scalar('select editorlm_private.settle_subscription_upgrade(%s,%s)',(owner,action))==settled
                assert scalar('select editorlm_private.apply_purchase_refunds(%s)',(original['id'],))['state']=='done'
                assert balances()==after,'replay changed source credit'
                scalar('select editorlm_private.assert_credit_funding(%s)',(owner,))
    print('PASS dispatched upgrade waits out full/partial refund decisions, settles once, processes old-source refunds and reversals without touching replacement credits, gifts or topups')
