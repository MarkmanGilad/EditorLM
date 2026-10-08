"""Verified account-to-control request. No Coder administrator credential here."""
import re
from urllib.parse import urlsplit

import httpx
from account_gateway import AccountFault

ENDPOINT = 'https://cloud.editorlm.com/api/editorlm/workspace'


def checked_workspace(value, user_id):
    if (not isinstance(value, dict) or value.get('schemaVersion') != 1 or value.get('userId') != user_id
            or value.get('status') not in {'pending', 'ready'}
            or not isinstance(value.get('bridgeKeyHash'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', value['bridgeKeyHash'])):
        raise AccountFault('account_response_invalid')
    allowed = {'schemaVersion', 'userId', 'status', 'bridgeKeyHash'} | ({'url'} if value['status'] == 'ready' else set())
    if value['status'] == 'pending' and value.get('reason') == 'capacity':
        allowed.add('reason')
    if set(value) != allowed or type(value['schemaVersion']) is not int:
        raise AccountFault('account_response_invalid')
    if value['status'] == 'ready':
        parts = urlsplit(value.get('url', ''))
        if (parts.scheme != 'https' or parts.username or parts.password or parts.port not in (None, 443)
                or parts.path not in ('', '/') or parts.query or parts.fragment
                or not re.fullmatch(r'editorlm--my-workspace--[a-z0-9-]+\.workspaces\.editorlm\.com', parts.hostname or '')
                or len((parts.hostname or '').split('.')[0]) > 63):
            raise AccountFault('account_response_invalid')
    elif 'url' in value:
        raise AccountFault('account_response_invalid')
    return value


def prepare_workspace(access_token, user_id, *, transport=None):
    try:
        with httpx.Client(transport=transport, trust_env=False, follow_redirects=False,
                          timeout=httpx.Timeout(35, connect=5)) as client:
            with client.stream('POST', ENDPOINT, json={}, headers={'Authorization': 'Bearer ' + access_token,
                    'Content-Type': 'application/json', 'Cache-Control': 'no-store'}) as response:
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 8192:
                        raise AccountFault('account_response_invalid')
                if response.status_code in (401, 403):
                    raise AccountFault('request_not_allowed')
                if response.status_code in (408, 429) or response.status_code >= 500:
                    raise AccountFault('account_service_unavailable')
                if response.status_code != 200 or not response.headers.get('content-type', '').startswith('application/json'):
                    raise AccountFault('account_response_invalid')
                import json
                try:
                    return checked_workspace(json.loads(data), user_id)
                except ValueError:
                    raise AccountFault('account_response_invalid') from None
    except httpx.HTTPError:
        raise AccountFault('account_service_unavailable') from None
