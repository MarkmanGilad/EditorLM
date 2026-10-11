"""Purchase admission through the existing account RPC transport only."""
import re

from account_gateway import AccountFault, identifier, credit_amount, timestamp
from purchase_configuration import PurchaseConfiguration
from sales_catalog import DEFINITION_FIELDS, definition


ACCEPT_FIELDS = frozenset({'price_id', 'price_revision', 'action_id', 'terms_version', 'privacy_version', 'offer_sha256', 'policy_revision'})


def positive(value):
    return type(value) is int and 1 <= value <= 2147483647


def digest(value):
    return isinstance(value, str) and re.fullmatch(r'[a-f0-9]{64}', value) is not None


def purchase_snapshot(value, environment, *, intent=False):
    try:
        fields = {'environment', 'price_id', 'price_revision', 'policy_revision', 'offer', 'offer_sha256'}
        if intent:
            fields |= {'id', 'action_id', 'kind', 'state', 'created_at', 'accepted_at', 'expires_at'}
        if not isinstance(value, dict) or set(value) != fields:
            raise AccountFault()
        identifier(value['price_id'])
        offer = value['offer']
        if (value['environment'] != environment or not positive(value['price_revision']) or not positive(value['policy_revision'])
                or not digest(value['offer_sha256']) or not isinstance(offer, dict)
                or set(offer) != DEFINITION_FIELDS | {'currency', 'tax_mode', 'quantity', 'credit_units', 'definition_sha256'}):
            raise AccountFault()
        definition({k: offer[k] for k in DEFINITION_FIELDS})
        if (offer['environment'] != environment or offer['kind'] not in ('base', 'topup', 'service')
                or offer['currency'] != 'USD' or offer['tax_mode'] != 'included' or type(offer['quantity']) is not int or offer['quantity'] != 1
                or offer['credit_units'] != str(credit_amount(offer['credits'], allow_zero=True)) or not digest(offer['definition_sha256'])):
            raise AccountFault()
        if intent:
            identifier(value['id']); identifier(value['action_id'])
            for key in ('created_at', 'accepted_at', 'expires_at'):
                timestamp(value[key])
            if value['kind'] != offer['kind'] or value['state'] not in ('prepared', 'dispatching', 'uncertain', 'checkout_ready', 'failed', 'cancelled', 'expired', 'paid'):
                raise AccountFault()
        return value
    except (AccountFault, TypeError, KeyError, ValueError):
        raise AccountFault('account_response_invalid') from None


class PurchaseGateway:
    def __init__(self, gateway, configuration, *, local_test=False):
        if (not isinstance(configuration, PurchaseConfiguration)
                or getattr(gateway, "ledger_unit", None) != "microcredits"
                or not ((gateway.origin == configuration.deployment.supabase_origin + "/rest/v1"
                         and getattr(gateway, "deployment", None) == configuration.deployment)
                        or local_test is True and getattr(gateway, "local_test", False) is True and gateway.origin == "http://127.0.0.1")):
            raise ValueError("purchase_configuration_invalid")
        self.gateway, self.configuration = gateway, configuration

    def context(self, token, *, for_new_purchase=False):
        result = self.gateway._rpc("get_editorlm_purchase_context", token, {})
        if (not isinstance(result, dict) or set(result) != {"deployment", "checkout_enabled", "policy"}
                or result["deployment"] != self.configuration.target or type(result["checkout_enabled"]) is not bool):
            raise AccountFault("purchase_environment_mismatch")
        policy = result["policy"]
        if policy is not None and (not isinstance(policy, dict)
                or set(policy) != {"revision", "quote_seconds", "terms_version", "privacy_version"}
                or type(policy["revision"]) is not int or not 1 <= policy["revision"] <= 2147483647
                or type(policy["quote_seconds"]) is not int or not 1 <= policy["quote_seconds"] <= 86400
                or any(not isinstance(policy[key], str) or not 1 <= len(policy[key]) <= 128 for key in ("terms_version", "privacy_version"))):
            raise AccountFault("account_response_invalid")
        if for_new_purchase:
            if not result["checkout_enabled"]:
                raise AccountFault("purchase_checkout_closed")
            try:
                self.configuration.verify_documents()
            except ValueError:
                raise AccountFault("purchase_legal_unavailable") from None
            if policy is None or any(policy[doc.kind + "_version"] != doc.version for doc in self.configuration.documents):
                raise AccountFault("purchase_terms_changed")
        return result

    def offers(self, token, after=None):
        self.context(token, for_new_purchase=True)
        after = identifier(after) if after is not None else None
        rows = self.gateway._rpc('list_editorlm_purchase_offers', token, {'p_after': after})
        if not isinstance(rows, list) or len(rows) > 51:
            raise AccountFault('account_response_invalid')
        last = after
        for row in rows:
            if (not isinstance(row, dict) or set(row) != {'price_id', 'price_revision', 'name', 'kind', 'amount_minor', 'billing_cycle', 'credit_units'}
                    or not positive(row['price_revision']) or not isinstance(row['name'], str) or not 1 <= len(row['name']) <= 120
                    or row['kind'] not in ('base', 'topup', 'service')
                    or row['billing_cycle'] not in (('month', 'year') if row['kind'] == 'base' else ('once',))
                    or not isinstance(row['amount_minor'], str) or not re.fullmatch(r'[1-9][0-9]{0,11}', row['amount_minor'])
                    or not isinstance(row['credit_units'], str) or not re.fullmatch(r'0|[1-9][0-9]{0,12}', row['credit_units'])):
                raise AccountFault('account_response_invalid')
            current = identifier(row['price_id'])
            if last is not None and current <= last:
                raise AccountFault('account_response_invalid')
            last = current
        return rows[:50], rows[49]['price_id'] if len(rows) == 51 else None

    def offer(self, token, price_id, revision):
        context = self.context(token, for_new_purchase=True)
        if not positive(revision):
            raise AccountFault('purchase_invalid')
        price_id = identifier(price_id)
        result = purchase_snapshot(self.gateway._rpc('get_editorlm_purchase_offer', token,
            {'p_price_id': price_id, 'p_revision': revision}), self.configuration.environment)
        if (result['price_id'] != price_id or result['price_revision'] != revision or result['policy_revision'] != context['policy']['revision']
                or any(result['offer'][doc.kind + '_version'] != doc.version for doc in self.configuration.documents)):
            raise AccountFault('purchase_terms_changed')
        return result

    def accept(self, token, values):
        if (not isinstance(values, dict) or set(values) != ACCEPT_FIELDS or not digest(values['offer_sha256'])
                or not positive(values['price_revision']) or not positive(values['policy_revision'])
                or any(not isinstance(values[k], str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,127}', values[k]) for k in ('terms_version', 'privacy_version'))):
            raise AccountFault('purchase_invalid')
        values = values | {'price_id': identifier(values['price_id']), 'action_id': identifier(values['action_id'])}
        self.context(token)
        prior = self.gateway._rpc('get_editorlm_purchase_by_action', token, {'p_action_id': values['action_id']})
        if prior is None:
            self.context(token, for_new_purchase=True)
            if any(values[doc.kind + '_version'] != doc.version for doc in self.configuration.documents):
                raise AccountFault('purchase_terms_changed')
            arguments = {'p_' + k: v for k, v in values.items()}
            arguments['p_revision'] = arguments.pop('p_price_revision')
            prior = self.gateway._rpc('prepare_editorlm_purchase_intent', token,
                arguments | {'p_environment': self.configuration.environment})
        result = purchase_snapshot(prior, self.configuration.environment, intent=True)
        expected = {k: result['offer'][k] if k in ('terms_version', 'privacy_version') else result[k] for k in ACCEPT_FIELDS}
        if values != expected:
            raise AccountFault('purchase_action_conflict')
        return result

    def intent(self, token, purchase_id, *, cancel=False):
        self.context(token)
        purchase_id = identifier(purchase_id)
        result = purchase_snapshot(self.gateway._rpc('cancel_editorlm_purchase_intent' if cancel else 'get_editorlm_purchase_intent', token,
            {'p_id': purchase_id}), self.configuration.environment, intent=True)
        if result['id'] != purchase_id:
            raise AccountFault('account_response_invalid')
        return result
