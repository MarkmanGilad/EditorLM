"""Accept fresh provider facts without rewriting past credit decisions."""
from account_gateway import AccountFault, identifier, timestamp
from adjustment_recheck import AdjustmentRecheck, recheck_arguments
from paddle_adjustment import adjustment_observation
from paddle_payment import PaymentEvidenceFault
from refund_admin import digest, scope

ERRORS = {'refund_review_invalid', 'refund_preview_changed', 'adjustment_review_stale',
          'adjustment_fresh_read_required', 'adjustment_review_already_recorded',
          'adjustment_review_not_needed', 'adjustment_recheck_pending', 'action_conflict'}


def review_arguments(environment, adjustment, read, preview_sha256, action, reason):
    args = recheck_arguments(environment, adjustment, preview_sha256, action, reason)
    try:
        return args | dict(p_read=identifier(read))
    except AccountFault:
        raise AccountFault('refund_review_invalid') from None


def projection(value, adjustment):
    """Round-trip the closed normalized contract through the provider validator."""
    try:
        def totals(part):
            return {key: part[key + '_minor'] for key in ('subtotal', 'tax', 'total')}
        items = []
        for item in value['items']:
            period = item['proration']
            proration = None if period is None else dict(rate=period['rate'],
                billing_period=dict(starts_at=period['starts_at'], ends_at=period['ends_at']))
            items.append(dict(id=item['id'], item_id=item['line_id'], type=item['type'],
                amount=item['amount_minor'], proration=proration, totals=totals(item)))
        provider = {key: value[key] for key in ('id', 'transaction_id', 'customer_id', 'subscription_id',
                    'action', 'status', 'type', 'created_at', 'updated_at')}
        provider.update(currency_code=value['currency'], totals=totals(value) | {'currency_code': value['currency']}, items=items)
        if value['id'] != adjustment or adjustment_observation(provider) != value:
            raise ValueError()
        return value
    except (ValueError, TypeError, KeyError, AttributeError, PaymentEvidenceFault):
        raise AccountFault('account_response_invalid') from None


def receipt(value, args):
    try:
        if not isinstance(value, dict) or set(value) != {'action_id', 'environment', 'adjustment_id', 'read_id',
                'account_id', 'preview_sha256', 'financial_review_required', 'account_status'}:
            raise ValueError()
        for key, arg in (('action_id','p_action_id'), ('environment','p_environment'), ('adjustment_id','p_adjustment'),
                         ('read_id','p_read'), ('preview_sha256','p_preview_sha256')):
            if value[key] != args[arg]:
                raise ValueError()
        identifier(value['account_id'])
        if type(value['financial_review_required']) is not bool or value['account_status'] not in ('invited','active','suspended','closing','deleted'):
            raise ValueError()
        return value
    except (ValueError, TypeError, KeyError, AccountFault):
        raise AccountFault('account_response_invalid') from None


class AdjustmentReview(AdjustmentRecheck):
    def preview(self, token, environment, adjustment, read):
        scope(environment, adjustment, 'keep')
        read = identifier(read)
        value = self.rpc('admin_preview_editorlm_adjustment_review', token,
                        dict(p_environment=environment, p_adjustment=adjustment, p_read=read))
        try:
            if not isinstance(value, dict) or set(value) != {'environment','adjustment_id','read_id','request_id','account_id',
                    'purchase_id','recorded_at','previous_projection','previous_sha256','projection','projection_sha256',
                    'refund_basis','has_credit_decision','preview_sha256'}:
                raise ValueError()
            if (value['environment'] != environment or value['adjustment_id'] != adjustment or value['read_id'] != read
                    or type(value['has_credit_decision']) is not bool):
                raise ValueError()
            for key in ('account_id','purchase_id','request_id'):
                identifier(value[key])
            for key in ('previous_sha256','projection_sha256','refund_basis','preview_sha256'):
                digest(value[key])
            timestamp(value['recorded_at'])
            projection(value['previous_projection'], adjustment); projection(value['projection'], adjustment)
            for key in ('transaction_id','customer_id','subscription_id'):
                if value['previous_projection'][key] != value['projection'][key]:
                    raise ValueError()
            return value
        except (ValueError, TypeError, KeyError, AccountFault):
            raise AccountFault('account_response_invalid') from None

    def accept(self, token, args):
        return receipt(self.rpc('admin_accept_editorlm_adjustment_evidence', token, args), args)

    def operation(self, token, args):
        value = self.rpc('admin_get_editorlm_adjustment_review_operation', token, args)
        if value == {'state': 'not_confirmed'}:
            return value
        if not isinstance(value, dict) or set(value) != {'state', 'result'} or value['state'] != 'committed':
            raise AccountFault('account_response_invalid')
        receipt(value['result'], args)
        return value
