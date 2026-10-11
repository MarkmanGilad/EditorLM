"""Owner-bound upgrade preparation/consent over authenticated account RPCs.

These operations cannot preview at Paddle, send a charge or grant credits.
"""
import re

from account_gateway import AccountFault, identifier, timestamp
from purchase_gateway import digest, positive, purchase_snapshot
from deferred_items_gateway import checked_addon_changes


STATES = {'waiting', 'quoted', 'accepted', 'dispatching', 'uncertain', 'observed',
          'rejected', 'cancelled', 'expired', 'settled'}
CONSENT_FIELDS = {'action_id', 'quote_sha256', 'terms_version', 'privacy_version'}
CREDIT_FIELDS = {'old_credit_units', 'new_credit_units', 'used_credit_units', 'previous_deduction_units',
                 'elapsed_allowance_units', 'deduction_units', 'grant_credit_units',
                 'period_start', 'period_end', 'calculated_at'}
MONEY_FIELDS = {'currency', 'due_minor', 'effective_at', 'existing_credit_applied_minor', 'future_credit_minor',
                'new_cycle_amount_minor', 'next_billed_at', 'old_credit_minor', 'recurring_amount_minor'}


def snapshot(value, environment):
    try:
        if not isinstance(value, dict) or set(value)-{'retained_addons'} != {
                'id', 'environment', 'state', 'price_id', 'price_revision', 'policy_revision', 'offer',
                'created_at', 'expires_at', 'credit_quote', 'money_quote', 'quote_sha256', 'consent_action_id'}:
            raise ValueError()
        identifier(value['id'])
        if value['state'] not in STATES:
            raise ValueError()
        for key in ('created_at', 'expires_at'):
            timestamp(value[key])
        if value['consent_action_id'] is not None:
            identifier(value['consent_action_id'])
        # Reuse the catalog's exact commercial schema, including provider-id
        # exclusion and credit precision. This placeholder is validation-only;
        # it is never returned as consent or evidence.
        purchase_snapshot({key: value[key] for key in ('environment', 'price_id', 'price_revision', 'policy_revision', 'offer')}
                          | {'offer_sha256': '0' * 64}, environment)
        if value['offer']['kind'] != 'base':
            raise ValueError()
        addon_amount = 0
        if 'retained_addons' in value:
            addon_amount = checked_addon_changes({'retained':value['retained_addons'],'removed':[]},
                environment,value['offer']['billing_cycle'])
            if any(row['price_id']==value['price_id'] for row in value['retained_addons']):
                raise ValueError()
        cycle_amount = str(int(value['offer']['amount_minor'])+addon_amount)
        credit, money = value['credit_quote'], value['money_quote']
        if credit is not None:
            if not isinstance(credit, dict) or set(credit) != CREDIT_FIELDS:
                raise ValueError()
            for key in CREDIT_FIELDS:
                if key.endswith('_units'):
                    if not isinstance(credit[key], str) or not re.fullmatch(r'0|[1-9][0-9]{0,12}', credit[key]):
                        raise ValueError()
                else:
                    timestamp(credit[key])
            if (credit['new_credit_units'] != value['offer']['credit_units']
                    or int(credit['grant_credit_units']) + int(credit['deduction_units']) != int(credit['new_credit_units'])):
                raise ValueError()
        if money is not None:
            if not isinstance(money, dict) or set(money) != MONEY_FIELDS or money['currency'] != 'USD' or credit is None:
                raise ValueError()
            for key in MONEY_FIELDS - {'currency'}:
                if key.endswith('_minor'):
                    if not isinstance(money[key], str) or not re.fullmatch(r'0|[1-9][0-9]{0,11}', money[key]):
                        raise ValueError()
                else:
                    timestamp(money[key])
            if (money['new_cycle_amount_minor'] != cycle_amount
                    or money['recurring_amount_minor'] != cycle_amount
                    or int(money['due_minor']) != max(0, int(money['new_cycle_amount_minor']) - int(money['old_credit_minor'])) - int(money['existing_credit_applied_minor'])
                    or int(money['future_credit_minor']) != max(0, int(money['old_credit_minor']) - int(money['new_cycle_amount_minor']))):
                raise ValueError()
            if not digest(value['quote_sha256']):
                raise ValueError()
        elif value['quote_sha256'] is not None:
            raise ValueError()
        if value['state'] in {'accepted', 'dispatching', 'uncertain', 'observed', 'rejected', 'settled'} and (
                money is None or value['consent_action_id'] is None):
            raise ValueError()
        return value
    except (AccountFault, ValueError, TypeError, KeyError):
        raise AccountFault('account_response_invalid') from None


class SubscriptionUpgradeGateway:
    def __init__(self, purchases):
        self.purchases = purchases
        self.gateway = purchases.gateway
        self.configuration = purchases.configuration

    def _read(self, token, action):
        value = self.gateway._rpc('get_editorlm_subscription_upgrade', token, {'p_id': action})
        if value is None:
            return None
        value = snapshot(value, self.configuration.environment)
        if value['id'] != action:
            raise AccountFault('account_response_invalid')
        return value

    def get(self, token, action):
        self.purchases.context(token)
        value = self._read(token, identifier(action))
        if value is None:
            raise AccountFault('upgrade_not_found')
        return value

    def current(self, token):
        self.purchases.context(token)
        value = self.gateway._rpc('get_editorlm_current_subscription_upgrade', token, {})
        return None if value is None else snapshot(value, self.configuration.environment)

    def prepare(self, token, action, price, revision):
        action, price = identifier(action), identifier(price)
        if not positive(revision):
            raise AccountFault('upgrade_invalid')
        self.purchases.context(token)
        prior = self._read(token, action)
        if prior is None:
            self.purchases.context(token, for_new_purchase=True)
            prior = snapshot(self.gateway._rpc('prepare_editorlm_subscription_upgrade', token,
                {'p_action_id': action, 'p_price_id': price, 'p_revision': revision}), self.configuration.environment)
        if (prior['id'], prior['price_id'], prior['price_revision']) != (action, price, revision):
            raise AccountFault('upgrade_action_conflict')
        return prior

    def accept(self, token, action, values):
        action = identifier(action)
        if not isinstance(values, dict) or set(values) != CONSENT_FIELDS or not digest(values['quote_sha256']):
            raise AccountFault('upgrade_consent_invalid')
        values = values | {'action_id': identifier(values['action_id'])}
        for key in ('terms_version', 'privacy_version'):
            if not isinstance(values[key], str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', values[key]):
                raise AccountFault('upgrade_consent_invalid')
        item = self.get(token, action)
        if (item['quote_sha256'] != values['quote_sha256'] or any(item['offer'][key] != values[key]
                for key in ('terms_version', 'privacy_version'))):
            raise AccountFault('upgrade_consent_conflict')
        if item['consent_action_id'] is not None:
            if item['consent_action_id'] != values['action_id']:
                raise AccountFault('upgrade_consent_conflict')
            return item
        self.purchases.context(token, for_new_purchase=True)
        if any(values[doc.kind + '_version'] != doc.version for doc in self.configuration.documents):
            raise AccountFault('purchase_terms_changed')
        result = snapshot(self.gateway._rpc('accept_editorlm_subscription_upgrade', token,
            {'p_id': action} | {'p_' + key: value for key, value in values.items()}), self.configuration.environment)
        if (result.get('retained_addons') != item.get('retained_addons')
                or result['consent_action_id'] != values['action_id'] or any(result[key] != item[key] for key in (
                'id', 'price_id', 'price_revision', 'policy_revision', 'offer', 'credit_quote', 'money_quote', 'quote_sha256'))):
            raise AccountFault('account_response_invalid')
        return result

    def cancel(self, token, action):
        self.purchases.context(token)
        action = identifier(action)
        value = snapshot(self.gateway._rpc('cancel_editorlm_subscription_upgrade', token, {'p_id': action}), self.configuration.environment)
        if value['id'] != action:
            raise AccountFault('account_response_invalid')
        return value
