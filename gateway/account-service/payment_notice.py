"""Fixed Resend alert transport. One attempt; durable retry belongs to SQL."""
from dataclasses import dataclass, field
import hashlib
import json
import re
from uuid import UUID

import httpx

from account_deployment import AccountDeployment
from paddle_api import scan_time
from paddle_webhook import unique_object


@dataclass(frozen=True)
class NoticeConfiguration:
    deployment: AccountDeployment
    environment: str
    api_key: str = field(repr=False)
    sender: str = field(repr=False)
    recipient: str = field(repr=False)
    reply_to: str = field(repr=False)

    def __post_init__(self):
        email = r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}"
        if (not isinstance(self.deployment, AccountDeployment) or self.deployment.name != 'credits-new-azure'
                or self.environment not in {'sandbox', 'live'}
                or not isinstance(self.api_key, str) or not re.fullmatch(r're_[A-Za-z0-9_-]{8,200}', self.api_key)
                or any(not isinstance(value, str) or len(value) > 254 or not re.fullmatch(email, value)
                       for value in (self.sender, self.recipient, self.reply_to))):
            raise ValueError('payment_notice_configuration_invalid')

    @property
    def target(self):
        return {'environment': self.environment, 'project_ref': self.deployment.project_ref,
                'account_origin': self.deployment.web_origin}

    @property
    def route_hash(self):
        # Pin the template, route and provider credential across retries. An
        # operator key/recipient change must not resend unknown mail elsewhere.
        value = ['payment-notice-v1', self.target, self.api_key, self.sender, self.recipient, self.reply_to]
        return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def notice_body(configuration, notice):
    if (not isinstance(notice, dict) or set(notice) != {'id', 'environment', 'kind', 'code', 'account_id', 'occurred_at'}
            or notice['environment'] != configuration.environment or notice['kind'] not in {'incident', 'escalation', 'recovery'}
            or not isinstance(notice['code'], str) or not re.fullmatch('[a-z][a-z0-9_]{0,63}', notice['code'])):
        raise ValueError('payment_notice_invalid')
    for key in ('id', 'account_id'):
        value = notice[key]
        if key == 'account_id' and value is None:
            continue
        if not isinstance(value, str) or str(UUID(value)) != value:
            raise ValueError('payment_notice_invalid')
    scan_time(notice['occurred_at'])
    action = {'incident': 'needs review', 'escalation': 'still needs review', 'recovery': 'condition recovered'}[notice['kind']]
    text = '\n'.join([
        'EditorLM billing: ' + action + '.',
        'Environment: ' + notice['environment'], 'Issue: ' + notice['code'],
        'Scope: ' + (notice['account_id'] or 'service'), 'Observed: ' + notice['occurred_at'],
        'Notice: ' + notice['id'], '',
        'Review the recorded billing condition using the authorized operator connection.',
        'Account service: ' + configuration.deployment.web_origin,
        'This notice does not change a payment, credit balance or access right.',
    ])
    return {'from': 'EditorLM <' + configuration.sender + '>', 'to': [configuration.recipient],
            'reply_to': configuration.reply_to, 'subject': 'EditorLM billing: ' + action, 'text': text}


class NoticeSender:
    def __init__(self, configuration, *, transport=None):
        if not isinstance(configuration, NoticeConfiguration):
            raise ValueError('payment_notice_configuration_invalid')
        self.configuration = configuration
        self.client = httpx.Client(timeout=httpx.Timeout(5, connect=5), follow_redirects=False, trust_env=False,
                                   transport=transport, headers={'Authorization': 'Bearer ' + configuration.api_key,
                                                               'Accept': 'application/json'})

    def close(self):
        self.client.close()

    def send(self, notice):
        body = notice_body(self.configuration, notice)  # Invalid input never sends.
        return self._send_body(body, 'editorlm-payment/' + notice['id'])

    def _send_body(self, body, idempotency_key):
        """Shared fixed-provider transport; callers own their closed templates."""
        try:
            with self.client.stream('POST', 'https://api.resend.com/emails', json=body,
                                    headers={'Idempotency-Key': idempotency_key}) as response:
                if response.status_code != 200:
                    outcome = 'rejected' if response.status_code in {400, 401, 403, 404, 405, 422, 429} else 'unknown'
                    return {'outcome': outcome, 'provider_id': None}
                if response.headers.get('content-type', '').split(';', 1)[0].strip().lower() != 'application/json':
                    return {'outcome': 'unknown', 'provider_id': None}
                raw = bytearray()
                for chunk in response.iter_bytes():
                    raw.extend(chunk)
                    if len(raw) > 65536:
                        return {'outcome': 'unknown', 'provider_id': None}
                result = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object)
                identifier = result.get('id') if isinstance(result, dict) else None
                if not isinstance(identifier, str) or str(UUID(identifier)) != identifier:
                    return {'outcome': 'unknown', 'provider_id': None}
                # Provider acceptance is NOT an inbox-delivery receipt.
                return {'outcome': 'accepted', 'provider_id': identifier}
        except Exception:
            # No secret, address, arbitrary response or exception string is logged.
            return {'outcome': 'unknown', 'provider_id': None}
