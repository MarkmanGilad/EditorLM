"""Read-only evidence for a canceled addon whose old subscription is intact.

Absence from a list, an expired send permit or an HTTP error is never proof of
nonpayment. This module cannot release the local funding barrier.
"""
from datetime import timedelta
from uuid import UUID

from paddle_api import PaddleFault,provider_id
from paddle_payment import PaymentEvidenceFault,require,money,timestamp,iso
from paddle_subscription import subscription_observation
from paddle_upgrade import period
from paddle_addon_dispatch import expected_request


def nonpayment_observation(permit,old_transaction_id,transaction,subscription,old_adjustments,new_adjustments):
    try:
        context=permit['context'];intent=context['intent']
        old_transaction_id=provider_id(old_transaction_id,'txn')
        request=expected_request(context,permit)
        require(permit['state'] in ('dispatching','uncertain','observed')
            and request['on_payment_failure']=='prevent_change')
        require(transaction['status']=='canceled' and transaction['origin']=='subscription_update'
            and transaction['custom_data']==request['custom_data']
            and transaction['customer_id']==intent['customer_id']
            and transaction['subscription_id']==intent['subscription_id']
            and transaction['currency_code']=='USD' and transaction['collection_mode']=='automatic')
        transaction_id=provider_id(transaction['id'],'txn')
        require(transaction_id not in (old_transaction_id,intent['transaction_id']))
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
        require(old_adjustments==[] and new_adjustments==[])
        observed=subscription_observation(context['target'],intent,subscription)
        require(observed['state']=='active' and observed['cancel_at'] is None)
        start,end=period(context['old_billing_period'])
        require(period(subscription['current_billing_period'])==(start,end)
            and timestamp(subscription['next_billed_at'])==end)
        subscription_updated=timestamp(subscription['updated_at'])
        return dict(preparation_id=context['id'],dispatch_id=permit['dispatch_id'],quote_sha256=permit['quote_sha256'],
            transaction_id=transaction_id,old_transaction_id=old_transaction_id,subscription_id=intent['subscription_id'],customer_id=intent['customer_id'],
            old_price_id=intent['offer']['provider_price_id'],old_product_id=intent['offer']['product_id'],
            old_paid_start=iso(start),old_paid_end=iso(end),transaction_created_at=iso(created),
            transaction_updated_at=iso(updated),subscription_updated_at=iso(subscription_updated),
            failed_payment_attempts=len(attempts),outcome='canceled_unpaid')
    except (KeyError,TypeError,ValueError,AttributeError,PaddleFault):
        raise PaymentEvidenceFault('addon_nonpayment_evidence_invalid') from None


def read_addon_nonpayment(api,permit,old_transaction_id,transaction_id):
    context=permit['context']
    old_transaction_id=provider_id(old_transaction_id,'txn')
    require(api.configuration.target==context['target'])
    transaction=api.get('transactions',provider_id(transaction_id,'txn'))
    subscription=api.get('subscriptions',context['intent']['subscription_id'])
    hashes=[transaction.sha256,subscription.sha256]
    def adjustments(identifier):
        page=api.transaction_adjustments(identifier)
        hashes.append(page.sha256)
        # Any adjustment (or another page) needs financial review. No silent
        # filtering by action/status can make a nonempty result appear empty.
        require(page.after is None and not page.items, 'addon_nonpayment_adjustments_review')
        return list(page.items)
    old=adjustments(old_transaction_id);new=adjustments(transaction_id)
    return nonpayment_observation(permit,old_transaction_id,transaction.data,subscription.data,old,new),hashes
