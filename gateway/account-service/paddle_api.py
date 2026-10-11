"""Bounded Paddle Billing transport. Never retries a potentially accepted POST.

Only the isolated deployment's fixed Sandbox/Live host receives its API key.
Provider bodies remain transient; callers persist reviewed projections/hashes.
"""
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json
import re
from urllib.parse import parse_qsl, urlencode, urlsplit

import httpx

from account_deployment import AccountDeployment
from paddle_webhook import unique_object


class PaddleFault(Exception):
    def __init__(self, code="paddle_unavailable", *, outcome="unknown", evidence_sha256=None):
        self.code, self.outcome = code, outcome
        self.evidence_sha256 = evidence_sha256
        super().__init__(code)


def provider_id(value, prefix):
    if not isinstance(value, str) or not re.fullmatch(prefix + r"_[a-z0-9]{26}", value):
        raise PaddleFault("paddle_response_invalid")
    return value


def scan_time(value):
    # Reject naive, non-finite and imprecise/unbounded representations before
    # constructing requests or advancing a durable scan cursor.
    if not isinstance(value, str) or not re.fullmatch(
            r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})', value):
        raise PaddleFault('paddle_scan_time_invalid')
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(timezone.utc)
    except ValueError:
        raise PaddleFault('paddle_scan_time_invalid') from None


def check_price(value, offer):
    cycle = {"interval": offer["billing_cycle"], "frequency": 1} if offer["billing_cycle"] in {"month", "year"} else None
    if (not isinstance(value, dict) or value.get("id") != offer.get("provider_price_id")
            or value.get("product_id") != offer.get("product_id") or value.get("status") != "active"
            or value.get("unit_price") != {"amount": offer.get("amount_minor"), "currency_code": "USD"}
            or value.get("tax_mode") != "internal" or value.get("billing_cycle") != cycle
            or value.get("unit_price_overrides") != []
            or value.get("trial_period") is not None or value.get("quantity") != {"minimum": 1, "maximum": 1}):
        raise PaddleFault("paddle_price_changed", outcome="rejected")


@dataclass(frozen=True)
class PaddleConfiguration:
    deployment: AccountDeployment
    environment: str
    api_key: str = field(repr=False)
    client_token: str | None = None

    def __post_init__(self):
        marker = {"sandbox": "sdbx", "live": "live"}.get(self.environment)
        if (not isinstance(self.deployment, AccountDeployment) or self.deployment.name != "credits-new-azure"
                or marker is None or not isinstance(self.api_key, str)
                or not re.fullmatch("pdl_" + marker + r"_apikey_[a-z0-9]{26}_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{3}", self.api_key)):
            raise ValueError("paddle_configuration_invalid")
        if self.client_token is not None and (not isinstance(self.client_token, str)
                or not re.fullmatch(("test_" if self.environment == "sandbox" else "live_") + r"[a-zA-Z0-9]{20,200}", self.client_token)):
            raise ValueError("paddle_configuration_invalid")

    @property
    def origin(self):
        return "https://sandbox-api.paddle.com" if self.environment == "sandbox" else "https://api.paddle.com"

    @property
    def target(self):
        return {"environment": self.environment, "project_ref": self.deployment.project_ref,
                "account_origin": self.deployment.web_origin}


def paddle_configuration(environment, deployment):
    raw = environment.get("EDITORLM_PADDLE_CONFIGURATION")
    if raw is None:
        return None
    try:
        if not isinstance(raw, str) or len(raw) > 4096:
            raise ValueError()
        value = json.loads(raw, object_pairs_hook=unique_object)
        if not isinstance(value, dict) or not {"environment", "api_key"} <= set(value) <= {"environment", "api_key", "client_token"}:
            raise ValueError()
        return PaddleConfiguration(deployment, value["environment"], value["api_key"], value.get("client_token"))
    except (ValueError, TypeError, RecursionError):
        raise ValueError("paddle_configuration_invalid") from None


@dataclass(frozen=True)
class PaddleResponse:
    data: dict = field(repr=False)
    sha256: str


@dataclass(frozen=True)
class PaddlePage:
    items: tuple = field(repr=False)
    after: str | None
    sha256: str


class PaddleAPI:
    def __init__(self, configuration, *, transport=None):
        if not isinstance(configuration, PaddleConfiguration):
            raise ValueError("paddle_configuration_invalid")
        self.configuration = configuration
        self.client = httpx.Client(timeout=httpx.Timeout(10, connect=5), follow_redirects=False,
                                   trust_env=False, transport=transport,
                                   headers={"Authorization": "Bearer " + configuration.api_key,
                                            "Accept": "application/json", "Paddle-Version": "1"})

    def close(self):
        self.client.close()

    def _request(self, method, path, body=None, *, collection=False, expected_status=None):
        # All paths are constructed by the fixed methods below. A response URL
        # or Location header is never followed with credentials.
        try:
            with self.client.stream(method, self.configuration.origin + path, json=body) as response:
                raw = bytearray()
                for chunk in response.iter_bytes():
                    raw.extend(chunk)
                    if len(raw) > 2 * 1048576:
                        raise PaddleFault("paddle_response_invalid")
                if response.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
                    raise PaddleFault("paddle_response_invalid")
                def invalid_constant(_):
                    raise ValueError()
                value = json.loads(bytes(raw).decode("utf-8"), object_pairs_hook=unique_object,
                                   parse_constant=invalid_constant)
                if not isinstance(value, dict):
                    raise PaddleFault("paddle_response_invalid")
                if response.status_code != (expected_status if expected_status is not None else (201 if method == "POST" else 200)):
                    # A received, structured client rejection is distinct from
                    # a timeout/5xx/malformed response with an unknown outcome.
                    definite = (response.status_code in {400, 401, 403, 404, 409, 422}
                                and isinstance(value.get("error"), dict)
                                and isinstance(value["error"].get("code"), str))
                    raise PaddleFault("paddle_request_rejected" if definite else "paddle_unavailable",
                                      outcome="rejected" if definite else "unknown",
                                      evidence_sha256=hashlib.sha256(raw).hexdigest())
                if not isinstance(value.get("data"), list if collection else dict):
                    raise PaddleFault("paddle_response_invalid")
                return PaddleResponse(value if collection else value["data"], hashlib.sha256(raw).hexdigest())
        except PaddleFault:
            raise
        except Exception:
            raise PaddleFault() from None

    def get(self, kind, identifier):
        prefixes = {"transactions": "txn", "customers": "ctm", "subscriptions": "sub", "prices": "pri"}
        if kind not in prefixes:
            raise PaddleFault("paddle_request_invalid", outcome="rejected")
        provider_id(identifier, prefixes[kind])
        result = self._request("GET", "/" + kind + "/" + identifier)
        if result.data.get("id") != identifier:
            raise PaddleFault("paddle_response_invalid")
        return result

    def page(self, kind, match, after=None):
        """One bounded owner-filtered page; never follow a provider-supplied URL.

        Only the cursor is extracted from next. Each request reconstructs the
        fixed origin, resource, ordering and owner filter. Counts are not used
        as evidence that a scan is complete.
        """
        prefix = {'customers': 'ctm', 'transactions': 'txn'}.get(kind)
        if prefix is None:
            raise PaddleFault('paddle_request_invalid', outcome='rejected')
        if kind == 'customers':
            if not isinstance(match, str) or len(match) > 254 or not re.fullmatch(r'[^\s@,]+@[^\s@,]+', match):
                raise PaddleFault('paddle_request_invalid', outcome='rejected')
            filters = {'email': match, 'status': 'active,archived'}
        else:
            filters = {'customer_id': provider_id(match, 'ctm'), 'origin': 'api'}
        return self._page(kind, prefix, filters, after)

    def completed_transactions(self, since, until, after=None):
        """Read one fixed time-window page, including recurring transactions."""
        lower, upper = scan_time(since), scan_time(until)
        if lower >= upper:
            raise PaddleFault('paddle_request_invalid', outcome='rejected')
        result = self._page('transactions', 'txn', {
            'status': 'completed', 'updated_at[GTE]': since, 'updated_at[LT]': until,
        }, after)
        for item in result.items:
            if item.get('status') != 'completed' or not lower <= scan_time(item.get('updated_at')) < upper:
                raise PaddleFault('paddle_scan_scope_invalid')
        return result

    def upgrade_transactions(self, customer, subscription, after=None):
        """All statuses for one owned subscription; absence never permits retry."""
        customer, subscription = provider_id(customer, 'ctm'), provider_id(subscription, 'sub')
        result = self._page('transactions', 'txn', {'customer_id': customer, 'subscription_id': subscription,
                            'origin': 'subscription_update'}, after)
        if any(item.get('customer_id') != customer or item.get('subscription_id') != subscription
               or item.get('origin') != 'subscription_update' for item in result.items):
            raise PaddleFault('paddle_scan_scope_invalid')
        return result

    def transaction_adjustments(self, transaction, after=None):
        """All statuses/actions: filtering to approved credits could hide reversals."""
        transaction = provider_id(transaction, 'txn')
        result = self._page('adjustments', 'adj', {'transaction_id': transaction}, after)
        if any(item.get('transaction_id') != transaction for item in result.items):
            raise PaddleFault('paddle_scan_scope_invalid')
        return result

    def adjustment(self, identifier):
        """Paddle exposes adjustments through its ID-filtered list endpoint."""
        identifier = provider_id(identifier, 'adj')
        result = self._page('adjustments', 'adj', {'id': identifier}, None)
        if result.after is not None or len(result.items) != 1 or result.items[0].get('id') != identifier:
            raise PaddleFault('paddle_adjustment_not_found')
        return PaddleResponse(result.items[0], result.sha256)

    def adjustments(self, after=None):
        """Full inventory: the documented endpoint has no update-time filter."""
        result = self._page('adjustments', 'adj', {}, after)
        for item in result.items:
            provider_id(item.get('transaction_id'), 'txn')
            scan_time(item.get('updated_at'))
        return result

    def _page(self, kind, prefix, filters, after):
        parameters = filters | {'per_page': '30', 'order_by': 'id[ASC]'}
        if after is not None:
            parameters['after'] = provider_id(after, prefix)
        response = self._request('GET', '/' + kind + '?' + urlencode(parameters), collection=True)
        try:
            values = response.data['data']
            pagination = response.data['meta']['pagination']
            if (len(values) > 30 or not isinstance(pagination, dict)
                    or type(pagination.get('has_more')) is not bool
                    or type(pagination.get('per_page')) is not int or not 1 <= pagination['per_page'] <= 30
                    or len(values) > pagination['per_page'] or not isinstance(pagination.get('next'), str)):
                raise ValueError()
            identifiers = [provider_id(item.get('id'), prefix) for item in values if isinstance(item, dict)]
            if (len(identifiers) != len(values) or identifiers != sorted(set(identifiers))
                    or (after is not None and identifiers and identifiers[0] <= after)):
                raise ValueError()
            cursor = None
            if pagination['has_more']:
                next_url = urlsplit(pagination['next'])
                expected = urlsplit(self.configuration.origin)
                query = parse_qsl(next_url.query, keep_blank_values=True, strict_parsing=True)
                query_values = dict(query)
                if (next_url.scheme != expected.scheme or next_url.netloc != expected.netloc
                        or next_url.path != '/' + kind or next_url.fragment
                        or len(query_values) != len(query) or not identifiers
                        or any(key != 'after' and (key not in parameters or value != parameters[key]) for key, value in query)
                        or query_values.get('after') != identifiers[-1]):
                    raise ValueError()
                cursor = provider_id(query_values['after'], prefix)
            return PaddlePage(tuple(values), cursor, response.sha256)
        except (KeyError, TypeError, ValueError, AttributeError, PaddleFault):
            raise PaddleFault('paddle_pagination_invalid') from None

    def cancel_subscription_for_closure(self, subscription):
        provider_id(subscription, 'sub')
        response = self._request('POST', '/subscriptions/' + subscription + '/cancel',
                                 {'effective_from': 'immediately'}, expected_status=200)
        if response.data.get('id') != subscription or response.data.get('status') != 'canceled':
            raise PaddleFault('paddle_response_invalid')
        return response

    def preview_subscription_addon(self, subscription, items):
        """Preview a complete recurring item set without resetting its cycle."""
        provider_id(subscription, 'sub')
        body_items=self._addon_items(items)
        result=self._request('PATCH','/subscriptions/'+subscription+'/preview',{
            'items':body_items,'proration_billing_mode':'prorated_immediately','on_payment_failure':'prevent_change'})
        if 'id' in result.data and result.data['id']!=subscription:
            raise PaddleFault('paddle_response_invalid')
        return result

    @staticmethod
    def _addon_items(items):
        return PaddleAPI._subscription_items(items, minimum=2, error='paddle_addon_request_invalid')

    @staticmethod
    def _subscription_items(items, *, minimum=1, error='paddle_renewal_request_invalid'):
        if not isinstance(items,list) or not minimum<=len(items)<=100:
            raise PaddleFault(error, outcome='rejected')
        seen=set();body_items=[]
        for item in items:
            if (not isinstance(item,dict) or set(item)!={'price_id','quantity'}
                    or type(item['quantity']) is not int or item['quantity']!=1):
                raise PaddleFault(error, outcome='rejected')
            price=provider_id(item['price_id'],'pri')
            if price in seen:
                raise PaddleFault(error, outcome='rejected')
            seen.add(price);body_items.append({'price_id':price,'quantity':1})
        return body_items

    def apply_subscription_addon(self, subscription, items, custom_data):
        """One complete-item mutation; the caller must hold a durable permit."""
        provider_id(subscription,'sub')
        body_items=self._addon_items(items)
        if not isinstance(custom_data,dict):
            raise PaddleFault('paddle_addon_request_invalid',outcome='rejected')
        result=self._request('PATCH','/subscriptions/'+subscription,{
            'items':body_items,'proration_billing_mode':'prorated_immediately',
            'on_payment_failure':'prevent_change','custom_data':custom_data})
        if result.data.get('id')!=subscription:
            raise PaddleFault('paddle_response_invalid')
        return result

    def preview_subscription_upgrade(self, subscription, price, next_billed_at, *, items=None):
        """A provider preview only; this endpoint does not change the subscription."""
        provider_id(subscription, 'sub'); provider_id(price, 'pri')
        body_items = self._upgrade_items(price, items)
        scan_time(next_billed_at)
        result = self._request('PATCH', '/subscriptions/' + subscription + '/preview', {
            'items': body_items, 'next_billed_at': next_billed_at,
            'proration_billing_mode': 'prorated_immediately', 'on_payment_failure': 'prevent_change'})
        # Preview responses are not subscription resources and do not promise
        # an id. The fixed request path binds this response to its subscription.
        if 'id' in result.data and result.data['id'] != subscription:
            raise PaddleFault('paddle_response_invalid')
        return result

    @staticmethod
    def _renewal_items(price, items):
        provider_id(price, 'pri')
        result = PaddleAPI._subscription_items([{'price_id': price, 'quantity': 1}] if items is None else items)
        if result[0]['price_id'] != price:
            raise PaddleFault('paddle_renewal_request_invalid', outcome='rejected')
        return result

    def preview_subscription_renewal_change(self, subscription, price, next_billed_at, *, items=None):
        """Preview future pricing without proration, credit or immediate charge.

        Local paid rights must remain unchanged until verified renewal payment.
        The caller verifies that next_billed_at is the existing paid-period end.
        """
        provider_id(subscription, 'sub'); provider_id(price, 'pri')
        body_items = self._renewal_items(price, items)
        scan_time(next_billed_at)
        result = self._request('PATCH', '/subscriptions/' + subscription + '/preview', {
            'items': body_items, 'next_billed_at': next_billed_at,
            'proration_billing_mode': 'do_not_bill', 'on_payment_failure': 'prevent_change'})
        if 'id' in result.data and result.data['id'] != subscription:
            raise PaddleFault('paddle_response_invalid')
        return result

    def apply_subscription_renewal_change(self, subscription, price, next_billed_at, custom_data, *, items=None):
        """Apply only an already committed, one-use deferred-change permit."""
        provider_id(subscription, 'sub'); provider_id(price, 'pri')
        body_items = self._renewal_items(price, items)
        scan_time(next_billed_at)
        identifiers = ('editorlm_account_id', 'editorlm_intent_id', 'editorlm_dispatch_id',
                       'editorlm_renewal_change_id', 'editorlm_renewal_dispatch_id')
        if (not isinstance(custom_data, dict)
                or set(custom_data) != set(identifiers) | {'editorlm_environment', 'editorlm_project_ref', 'editorlm_renewal_quote_sha256'}
                or any(not isinstance(custom_data[key], str) or not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', custom_data[key]) for key in identifiers)
                or custom_data['editorlm_environment'] != self.configuration.environment
                or custom_data['editorlm_project_ref'] != self.configuration.deployment.project_ref
                or not isinstance(custom_data['editorlm_renewal_quote_sha256'], str)
                or not re.fullmatch(r'[a-f0-9]{64}', custom_data['editorlm_renewal_quote_sha256'])):
            raise PaddleFault('paddle_renewal_request_invalid', outcome='rejected')
        result = self._request('PATCH', '/subscriptions/' + subscription, {
            'items': body_items, 'next_billed_at': next_billed_at,
            'proration_billing_mode': 'do_not_bill', 'on_payment_failure': 'prevent_change', 'custom_data': custom_data})
        if result.data.get('id') != subscription:
            raise PaddleFault('paddle_response_invalid', evidence_sha256=result.sha256)
        return result

    @staticmethod
    def _upgrade_items(price, items):
        provider_id(price, 'pri')
        result = PaddleAPI._subscription_items([{'price_id': price, 'quantity': 1}] if items is None else items,
            error='paddle_upgrade_request_invalid')
        if result[0]['price_id'] != price:
            raise PaddleFault('paddle_upgrade_request_invalid', outcome='rejected')
        return result

    def apply_subscription_upgrade(self, subscription, price, next_billed_at, custom_data, *, items=None):
        """Fixed mutation used only after a committed one-use upgrade permit."""
        provider_id(subscription, 'sub'); provider_id(price, 'pri')
        body_items = self._upgrade_items(price, items)
        scan_time(next_billed_at)
        identifiers = ('editorlm_account_id', 'editorlm_intent_id', 'editorlm_dispatch_id',
                       'editorlm_upgrade_id', 'editorlm_upgrade_dispatch_id')
        if (not isinstance(custom_data, dict)
                or set(custom_data) != set(identifiers) | {'editorlm_environment', 'editorlm_project_ref', 'editorlm_upgrade_quote_sha256'}
                or any(not isinstance(custom_data[key], str) or not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', custom_data[key]) for key in identifiers)
                or custom_data['editorlm_environment'] != self.configuration.environment
                or custom_data['editorlm_project_ref'] != self.configuration.deployment.project_ref
                or not isinstance(custom_data['editorlm_upgrade_quote_sha256'], str)
                or not re.fullmatch(r'[a-f0-9]{64}', custom_data['editorlm_upgrade_quote_sha256'])):
            raise PaddleFault('paddle_upgrade_request_invalid', outcome='rejected')
        result = self._request('PATCH', '/subscriptions/' + subscription, {
            'items': body_items, 'next_billed_at': next_billed_at,
            'proration_billing_mode': 'prorated_immediately', 'on_payment_failure': 'prevent_change', 'custom_data': custom_data})
        if result.data.get('id') != subscription:
            raise PaddleFault('paddle_response_invalid', evidence_sha256=result.sha256)
        return result

    def create_customer(self, email, custom_data):
        if (not isinstance(email, str) or len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+", email)
                or not isinstance(custom_data, dict)):
            raise PaddleFault("paddle_request_invalid", outcome="rejected")
        result = self._request("POST", "/customers", {"email": email, "custom_data": custom_data})
        provider_id(result.data.get("id"), "ctm")
        if (not isinstance(result.data.get("email"), str) or result.data["email"].casefold() != email.casefold()
                or result.data.get("custom_data") != custom_data or result.data.get("status") != "active"):
            raise PaddleFault("paddle_response_invalid")
        return result

    def create_transaction(self, customer_id, price_id, custom_data, checkout_url, *, offer):
        provider_id(customer_id, "ctm"); provider_id(price_id, "pri")
        if (not isinstance(custom_data, dict)
                or checkout_url != self.configuration.deployment.web_origin + "/account/purchases/pay"):
            raise PaddleFault("paddle_request_invalid", outcome="rejected")
        body = {"items": [{"price_id": price_id, "quantity": 1}], "customer_id": customer_id,
                "currency_code": "USD", "collection_mode": "automatic", "custom_data": custom_data,
                "checkout": {"url": checkout_url}}
        result = self._request("POST", "/transactions", body)
        provider_id(result.data.get("id"), "txn")
        items = result.data.get("items")
        if (result.data.get("customer_id") != customer_id or result.data.get("custom_data") != custom_data
                or result.data.get("status") not in {"draft", "ready"}
                or result.data.get("currency_code") != "USD" or result.data.get("collection_mode") != "automatic"
                or result.data.get("discount_id") is not None or not isinstance(items, list) or len(items) != 1
                or not isinstance(items[0], dict) or type(items[0].get("quantity")) is not int or items[0]["quantity"] != 1
                or not isinstance(items[0].get("price"), dict) or items[0]["price"].get("id") != price_id):
            raise PaddleFault("paddle_response_invalid")
        try:
            check_price(items[0]["price"], offer)
        except PaddleFault:
            # The POST already succeeded. A mismatched response is unknown
            # fulfillment evidence, never permission to create another charge.
            raise PaddleFault("paddle_response_invalid") from None
        return result
