"""The 100-item provider contract may require 100 pages per old transaction."""
from copy import deepcopy
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb


def verify_upgrade_invoice_limits(db,permit,proof):
    value=deepcopy(permit);invoice=deepcopy(proof)
    context=value['context'];preview=value['preview_projection']
    base=context['paid_items'][0];addon=context['paid_items'][1]
    base_credit=next(row for row in preview['paid_item_credits'] if row['line_id']==base['line_id'])
    addon_credit=next(row for row in preview['paid_item_credits'] if row['line_id']==addon['line_id'])
    base_line=next(row for row in proof['invoice_lines'] if row['kind']=='base')
    addon_line=next(row for row in proof['invoice_lines'] if row['kind']!='base')
    context['paid_items']=[deepcopy(base)];context['intent']['addon_offers']=[]
    preview['paid_item_credits']=[deepcopy(base_credit)]
    invoice['invoice_lines']=[deepcopy(base_line)]
    invoice['credit_adjustments']=[dict(transaction_id=base['transaction_id'],adjustment_id='adj_'+uuid4().hex[:26])]
    for _ in range(99):
        source=deepcopy(addon)
        source.update(transaction_id='txn_'+uuid4().hex[:26],line_id='txnitm_'+uuid4().hex[:26])
        source['offer'].update(provider_price_id='pri_'+uuid4().hex[:26],product_id='pro_'+uuid4().hex[:26])
        context['paid_items'].append(source);context['intent']['addon_offers'].append(source['offer'])
        preview['paid_item_credits'].append(addon_credit|dict(provider_price_id=source['offer']['provider_price_id'],
            transaction_id=source['transaction_id'],line_id=source['line_id']))
        invoice['invoice_lines'].append(addon_line|dict(line_id='txnitm_'+uuid4().hex[:26],
            provider_price_id=source['offer']['provider_price_id'],product_id=source['offer']['product_id']))
        invoice['credit_adjustments'].append(dict(transaction_id=source['transaction_id'],adjustment_id='adj_'+uuid4().hex[:26]))
    invoice['new_cycle_amount_minor']=str(sum(int(row['amount_minor']) for row in invoice['invoice_lines']))
    invoice['old_credit_minor']=str(sum(int(row['credit_minor']) for row in preview['paid_item_credits']))
    statement='select editorlm_private.validate_upgrade_invoice(%s,%s,%s)'
    # Two object GETs, plus up to 100 pages for each of 100 old payments and
    # for the new invoice. These are synthetic response hashes, not reads.
    db.execute(statement,(Jsonb(value),Jsonb(invoice),Jsonb(['d'*64]*10102)))
    for count in (102,10103):
        try:
            with db.transaction():db.execute(statement,(Jsonb(value),Jsonb(invoice),Jsonb(['d'*64]*count)))
        except psycopg.Error as error:assert error.diag.message_primary=='upgrade_invoice_invalid',error.diag.message_primary
        else:raise AssertionError('incomplete or over-limit evidence accepted')
    print('PASS 100-item upgrade invoice accepts complete bounded pagination evidence and rejects missing or excessive response receipts')
