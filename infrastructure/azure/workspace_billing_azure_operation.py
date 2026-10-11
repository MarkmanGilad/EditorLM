"""Read-only Compute operation handles returned by the exact start request.

Contract: Microsoft Learn, ARM management/async-operations and Compute VM Start
(2024-03-01). No resource mutation, URL discovery or inferred timeout outcome.
"""
from collections.abc import Mapping
import re
from urllib.parse import urlsplit


def operation_path(url, target):
    if not isinstance(url, str) or not 1 <= len(url) <= 8192:
        raise ValueError('azure_operation_url_invalid')
    # Reject normalization, encoded path separators and alternate authorities
    # before credentials can reach the HTTP client.
    if any(char.isspace() or ord(char) < 32 for char in url) or any(x in url for x in ('%', '\\', '..', '#')):
        raise ValueError('azure_operation_url_invalid')
    parsed = urlsplit(url)
    prefix = target.scope.split('/resourceGroups/')[0] + '/providers/Microsoft.Compute/locations/' + target.location + '/'
    if (parsed.scheme != 'https' or parsed.netloc != 'management.azure.com'
            or not re.fullmatch(re.escape(prefix) + r'(?:operations|operationResults)/[A-Za-z0-9_-]{1,4096}', parsed.path)
            or not re.fullmatch(r'api-version=\d{4}-\d{2}-\d{2}(?:-preview)?', parsed.query)):
        raise ValueError('azure_operation_url_invalid')
    return parsed.path + '?' + parsed.query


def retry_delay(headers):
    if isinstance(headers, Mapping):
        values = [v for k, v in headers.items() if isinstance(k, str) and k.casefold() == 'retry-after']
        if len(values) == 1 and isinstance(values[0], str) and re.fullmatch(r'[0-9]{1,9}', values[0]):
            return max(1, int(values[0])) * 1_000_000
    return 15_000_000


def capture_monitor(headers, target, now):
    if not isinstance(headers, Mapping): return None
    for name, kind in (('azure-asyncoperation', 'async'), ('location', 'location')):
        values = [v for k, v in headers.items() if isinstance(k, str) and k.casefold() == name]
        if not values: continue
        # An invalid preferred header never falls through to another URL.
        if len(values) != 1: return None
        try: operation_path(values[0], target)
        except ValueError: return None
        return {'url': values[0], 'kind': kind, 'state': 'pending', 'nextPollUs': now + retry_delay(headers)}
    return None


def check_monitor(value, target):
    if (not isinstance(value, dict) or set(value) != {'url','kind','state','nextPollUs'}
            or value['kind'] not in ('async','location')
            or value['state'] not in ('pending','Succeeded','Failed','Canceled')
            or type(value['nextPollUs']) is not int or not 0 <= value['nextPollUs'] < 2**63):
        raise ValueError('azure_operation_monitor_invalid')
    operation_path(value['url'], target)


def terminal_status(kind, status, body):
    if type(status) is not int or status not in (200, 204): return None
    if isinstance(body, dict) and body.get('status') in ('Succeeded','Failed','Canceled'):
        return body['status']
    if kind == 'location' and (body is None or body == {}): return 'Succeeded'
    return None
