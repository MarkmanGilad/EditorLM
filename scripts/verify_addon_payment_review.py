"""Paid addon review uses the same verified-refund resolution and HTTP receipts."""
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from payment_store import PaymentStoreFault
from verify_addon_purchase import assert_addon_purchase
from verify_renewal_payment_resolution import verify_renewal_payment_resolution


def verify_addon_payment_review(db,owner,operation,disposition,configuration,manage,financial):
    purchase=assert_addon_purchase(db,owner,operation,disposition)
    assert disposition in ('account_review','subscription_review')
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker','editorlm_payment_monitor'):
        for signature in ('payment_requires_refund_review(uuid)','payment_review_incident_key(uuid)'):
            assert not scalar("select has_function_privilege(%s,%s,'execute')",(role,'editorlm_private.'+signature))
    base=scalar('select paid_purchase_id from editorlm_private.subscription_addon_preparations where id=%s',(operation,))
    try:
        with db.transaction():manage('select public.admin_preview_editorlm_renewal_payment_resolution(%s)',(base,))
    except psycopg.Error as error:assert error.diag.message_primary=='renewal_payment_review_missing',error.diag.message_primary
    else:raise AssertionError('ordinary settled base payment was admitted to addon review')
    class Store:
        def __init__(self):self.target=configuration.target;self.last_error=None
        def call(self,method,*args):
            assert method in ('claim','finish'),method
            try:
                with db.transaction():
                    db.execute('set local role editorlm_payment_worker')
                    values=[Jsonb(self.target)]+list(args)
                    return scalar(sql.SQL('select editorlm_payments.{}({})').format(sql.Identifier(method),
                        sql.SQL(',').join(sql.Placeholder() for _ in values)),values)
            except psycopg.Error as error:
                self.last_error=error.diag.message_primary;raise PaymentStoreFault() from None
            finally:db.execute('reset role')
    verify_renewal_payment_resolution(db,purchase['id'],Store,configuration,financial,
        incident_key='addon-payment-review:'+operation,admin=manage('select auth.uid()::text',()))
    assert assert_addon_purchase(db,owner,operation,disposition)==purchase
    assert scalar('select count(*) from editorlm_private.paid_addon_rights(%s)',(owner,))==0
    print('PASS standalone addon paid review reuses fresh refund proofs, MFA HTTP consent and immutable shared resolution receipts without granting access or credits')
