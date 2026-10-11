"""Read-only evidence for a canceled upgrade whose old subscription is intact.

Absence from a list, an expired send permit or an HTTP error is never proof of
nonpayment. This module cannot release the local funding barrier.
"""
from datetime import timedelta
from uuid import UUID

from paddle_api import PaddleFault,provider_id
from paddle_payment import PaymentEvidenceFault,require,money,timestamp,iso
from paddle_subscription import subscription_observation
from paddle_upgrade import period
from paddle_upgrade_dispatch import expected_request
from paddle_upgrade_items import upgrade_item_contract


def nonpayment_observation(permit,transaction,subscription,old_adjustments,new_adjustments):
    try:
        context=permit['context'];intent=context['intent']
        request=expected_request(context,permit)
        require(permit['state'] in ('dispatching','uncertain','observed')
            and request['on_payment_failure']=='prevent_change')
        require(transaction['status']=='canceled' and transaction['origin']=='subscription_update'
            and transaction['custom_data']==request['custom_data']
            and transaction['customer_id']==intent['customer_id']
            and transaction['subscription_id']==intent['subscription_id']
            and transaction['currency_code']=='USD' and transaction['collection_mode']=='automatic')
        transaction_id=provider_id(transaction['id'],'txn')
        sources = (upgrade_item_contract(context)['paid_items'] if intent.get('addon_offers') else None)
        old_ids = ({item['transaction_id'] for item in sources.values()} if sources
                   else {context['old_transaction_id']})
        require(transaction_id not in old_ids | {intent['transaction_id']})
        created,updated=timestamp(transaction['created_at']),timestamp(transaction['updated_at'])
        require(timestamp(permit['authorized_at'])<=created<timestamp(permit['send_before'])+timedelta(seconds=60)
            and created<=updated)
        attempts=transaction['payments']
        require(isinstance(attempts,list) and len(attempts)<=100)
        seen=set()
        for attempt in attempts:
            identifier=attempt['payment_attempt_id']
            require(str(UUID(identifier))==identifier and identifier not in seen)
            seen.add(identifier)
            require(attempt['status'] in ('error','canceled','dropped') and attempt['captured_at'] is None)
            money(attempt['amount'])
        totals=transaction['details']['totals']
        require(totals['currency_code']=='USD' and money(totals['credit'])==0 and money(totals['credit_to_balance'])==0)
        if sources:
            require(isinstance(old_adjustments,dict) and set(old_adjustments)==old_ids
                    and all(rows==[] for rows in old_adjustments.values()))
        else:
            require(old_adjustments==[])
        require(new_adjustments==[])
        observed=subscription_observation(context['target'],intent,subscription)
        require(observed['state']=='active' and observed['cancel_at'] is None)
        start,end=period(context['old_billing_period'])
        require(period(subscription['current_billing_period'])==(start,end)
            and timestamp(subscription['next_billed_at'])==end)
        subscription_updated=timestamp(subscription['updated_at'])
        return dict(preparation_id=context['id'],dispatch_id=permit['dispatch_id'],quote_sha256=permit['quote_sha256'],
            transaction_id=transaction_id,subscription_id=intent['subscription_id'],customer_id=intent['customer_id'],
            old_price_id=intent['offer']['provider_price_id'],old_product_id=intent['offer']['product_id'],
            old_paid_start=iso(start),old_paid_end=iso(end),transaction_created_at=iso(created),
            transaction_updated_at=iso(updated),subscription_updated_at=iso(subscription_updated),
            failed_payment_attempts=len(attempts),outcome='canceled_unpaid')
    except (KeyError,TypeError,ValueError,AttributeError,PaddleFault):
        raise PaymentEvidenceFault('upgrade_nonpayment_evidence_invalid') from None


def read_upgrade_nonpayment(api,permit,transaction_id):
    context=permit['context']
    require(api.configuration.target==context['target'])
    # Validate every pinned source before entering the provider boundary.
    sources=(upgrade_item_contract(context)['paid_items'] if context['intent'].get('addon_offers') else None)
    transaction=api.get('transactions',provider_id(transaction_id,'txn'))
    subscription=api.get('subscriptions',context['intent']['subscription_id'])
    hashes=[transaction.sha256,subscription.sha256]
    def adjustments(identifier):
        page=api.transaction_adjustments(identifier)
        hashes.append(page.sha256)
        # Any adjustment (or another page) needs financial review. No silent
        # filtering by action/status can make a nonempty result appear empty.
        require(page.after is None and not page.items, 'upgrade_nonpayment_adjustments_review')
        return list(page.items)
    old=({identifier:adjustments(identifier) for identifier in sorted({row['transaction_id'] for row in sources.values()})}
         if sources else adjustments(context['old_transaction_id']))
    new=adjustments(transaction_id)
    return nonpayment_observation(permit,transaction.data,subscription.data,old,new),hashes
