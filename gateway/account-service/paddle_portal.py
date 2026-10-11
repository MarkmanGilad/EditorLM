"""Owner-only, uncached Paddle portal links; opening a link changes no rights."""
import re
from urllib.parse import parse_qsl, urlsplit

from account_gateway import AccountFault, identifier
from paddle_api import PaddleAPI, PaddleFault, paddle_configuration, provider_id, scan_time

POLICY = 'restricted-v1'
ACTIONS = {'overview', 'cancel_subscription', 'update_subscription_payment_method'}


def portal_url(value, environment, action, subscription):
    try:
        host = 'sandbox-customer-portal.paddle.com' if environment == 'sandbox' else 'customer-portal.paddle.com'
        if not isinstance(value, str) or not 1 <= len(value) <= 4096 or any(ord(c) <= 32 or ord(c) >= 127 for c in value):
            raise ValueError()
        parts = urlsplit(value)
        pairs = parse_qsl(parts.query, keep_blank_values=True, strict_parsing=True, max_num_fields=3)
        query = dict(pairs)
        expected = {'action', 'token'} | ({'subscription_id'} if subscription else set())
        if (environment not in ('sandbox', 'live') or action not in ACTIONS
                or parts.scheme != 'https' or parts.netloc != host or parts.fragment
                or not re.fullmatch(r'/cpl_[a-z0-9]{26}', parts.path)
                or len(pairs) != len(query) or set(query) != expected or query['action'] != action
                or query.get('subscription_id') != subscription
                or not re.fullmatch(r'[A-Za-z0-9._~-]{10,3000}', query['token'])):
            raise ValueError()
        return value
    except (ValueError, KeyError):
        raise AccountFault('account_response_invalid') from None


class PaddlePortal:
    def __init__(self, gateway, api):
        if (not isinstance(api, PaddleAPI) or getattr(gateway, 'ledger_unit', None) != 'microcredits'
                or gateway.deployment != api.configuration.deployment):
            raise ValueError('payment_portal_configuration_invalid')
        self.gateway, self.api, self.configuration = gateway, api, api.configuration

    def context(self, context, subscription=None, offset=0):
        if (type(offset) is not int or not 0 <= offset <= 1000000
                or subscription is not None and (offset != 0 or not isinstance(subscription, str)
                    or not re.fullmatch(r'sub_[a-z0-9]{26}', subscription))):
            raise AccountFault('payment_portal_invalid')
        value = self.gateway._rpc('get_editorlm_portal_context', context.access_token,
                                  {'p_subscription': subscription, 'p_offset': offset})
        try:
            if (not isinstance(value, dict) or set(value) != {'target', 'account_id', 'customer_id', 'subscriptions', 'total', 'offset'}
                    or value['target'] != self.configuration.target or identifier(value['account_id']) != context.user_id
                    or type(value['offset']) is not int or value['offset'] != offset
                    or type(value['total']) is not int or value['total'] < 0
                    or not isinstance(value['subscriptions'], list)
                    or len(value['subscriptions']) != min(25, max(0, value['total'] - offset))):
                raise ValueError()
            if value['customer_id'] is not None:
                provider_id(value['customer_id'], 'ctm')
            elif value['total'] != 0:
                raise ValueError()
            ids = []
            for row in value['subscriptions']:
                if (not isinstance(row, dict) or set(row) != {'id', 'state', 'paid_until', 'cancel_at', 'name'}
                        or row['state'] not in ('active', 'retrying', 'ended')
                        or not isinstance(row['name'], str) or not 1 <= len(row['name']) <= 120):
                    raise ValueError()
                ids.append(provider_id(row['id'], 'sub'))
                scan_time(row['paid_until'])
                if row['cancel_at'] is not None:
                    scan_time(row['cancel_at'])
            if ids != sorted(set(ids)) or subscription is not None and ids != [subscription]:
                raise ValueError()
        except (ValueError, TypeError, KeyError, PaddleFault, AccountFault):
            raise AccountFault('account_response_invalid') from None
        return value

    def open(self, context, action, subscription=None):
        if action not in ACTIONS or (action == 'overview') != (subscription is None):
            raise AccountFault('payment_portal_invalid')
        value = self.context(context, subscription)
        customer = value['customer_id']
        if customer is None:
            raise AccountFault('payment_portal_missing')
        ids = [subscription] if subscription else []
        try:
            # This POST only creates a temporary portal session. No financial
            # mutation, SQL journal or URL cache; a lost reply reports failure.
            response = self.api._request('POST', '/customers/' + customer + '/portal-sessions', {'subscription_ids': ids}).data
            provider_id(response['id'], 'cpls')
            scan_time(response['created_at'])
            if response['customer_id'] != customer or not isinstance(response['urls'], dict):
                raise ValueError()
            urls = response['urls']
            rows = urls['subscriptions']
            if not isinstance(rows, list) or [row['id'] for row in rows] != ids:
                raise ValueError()
            link = urls['general']['overview'] if action == 'overview' else rows[0][action]
            return portal_url(link, self.configuration.environment, action, subscription)
        except (ValueError, TypeError, KeyError, PaddleFault):
            raise AccountFault('account_service_unavailable') from None


def configured_portal(gateway, environment, deployment):
    # Attests a separately reviewed Paddle setup: no product-collection plan/
    # quantity changes, pause, discounts or retention offers outside our policy.
    policy = environment.get('EDITORLM_PADDLE_PORTAL_POLICY')
    if policy is None:
        return None
    if policy != POLICY:
        raise ValueError('payment_portal_configuration_invalid')
    configuration = paddle_configuration(environment, deployment)
    if configuration is None:
        raise ValueError('payment_portal_configuration_invalid')
    api = PaddleAPI(configuration)
    try:
        return PaddlePortal(gateway, api)
    except Exception:
        api.close()
        raise
