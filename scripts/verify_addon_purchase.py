"""One real addon purchase source, independent of base intent and credit lots."""
def assert_addon_purchase(db,owner,operation,disposition):
    def scalar(statement,args=()):return db.execute(statement,args).fetchone()[0]
    rows=scalar('select jsonb_agg(to_jsonb(p)) from editorlm_private.settled_purchases p where addon_preparation_id=%s',(operation,))
    assert rows is not None and len(rows)==1,'addon must have exactly one financial purchase'
    purchase=rows[0]
    proof=scalar('select projection from editorlm_private.subscription_addon_payments where preparation_id=%s',(operation,))
    offer=scalar('select offer from editorlm_private.subscription_addon_preparations where id=%s',(operation,))
    assert purchase['kind']==purchase['charge_kind']=='addon'
    assert purchase['account_id']==owner and purchase['disposition']==disposition
    assert purchase['intent_id'] is None and purchase['assignment_id'] is None
    assert purchase['transaction_id']==proof['transaction_id'] and purchase['line_id']==proof['line_id']
    assert purchase['subscription_id']==proof['subscription_id'] and purchase['offer']==offer
    assert purchase['facts']['amount_minor']==proof['charge_minor']
    assert purchase['facts']['payment_funding']==dict(cash_minor=proof['due_minor'],credit_minor=proof['existing_credit_applied_minor'])
    assert offer['credit_units']=='0' and purchase['first_period_deduction_units']==0
    assert scalar('select count(*) from editorlm_private.paid_credit_allocations where environment=%s and transaction_id=%s',
        (purchase['environment'],purchase['transaction_id']))==0
    assert scalar('select count(*) from editorlm_private.paid_period_receipts where purchase_id=%s',(purchase['id'],))==0
    source=scalar('select editorlm_private.invoice_payment_lines(%s,%s)',(purchase['environment'],purchase['transaction_id']))
    assert source['purchase_id']==purchase['id'] and source['addon_preparation_id']==operation
    assert source['lines']==[dict(line_id=purchase['line_id'],kind=offer['kind'],amount_minor=proof['charge_minor'])]
    return purchase
