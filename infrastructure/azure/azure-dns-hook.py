"""Certbot DNS hook using the control VM identity, limited to workspace ACME TXT.

No provider password or access token is stored or logged. Existing challenge
values are preserved and cleanup removes only this invocation's own value.
"""
import json
import os
import re
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler

ZONE = 'workspaces.editorlm.com'
RESOURCE = '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot/providers/Microsoft.Network/dnsZones/' + ZONE
RECORD_URL = 'https://management.azure.com' + RESOURCE + '/TXT/_acme-challenge?api-version=2018-05-01'
IDENTITY_URL = 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fmanagement.azure.com%2F'


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError('Unexpected redirect in Azure request')


def request(method, url, headers, body=None):
    if url not in (RECORD_URL, IDENTITY_URL):
        raise ValueError('Unexpected Azure endpoint')
    opener = build_opener(ProxyHandler({}), NoRedirect())
    payload = None if body is None else json.dumps(body).encode()
    with opener.open(Request(url, data=payload, method=method, headers=headers), timeout=20) as response:
        data = response.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise RuntimeError('Azure response exceeded limit')
        return json.loads(data) if data else None


def challenge(environment):
    if environment.get('CERTBOT_DOMAIN', '').removeprefix('*.') != ZONE:
        raise ValueError('Unexpected certificate domain')
    value = environment.get('CERTBOT_VALIDATION', '')
    if not re.fullmatch(r'[A-Za-z0-9_-]{32,256}', value):
        raise ValueError('Invalid ACME validation value')
    return value


def mutate(record, value, cleanup):
    """Return a replacement or None; retain unrelated concurrent ACME values."""
    properties = (record or {}).get('properties', {})
    records = properties.get('TXTRecords', [])
    if not isinstance(records, list) or len(records) > 100:
        raise ValueError('Unexpected TXT record structure')
    for item in records:
        if (not isinstance(item, dict) or not isinstance(item.get('value'), list)
                or not all(isinstance(part, str) for part in item['value'])):
            raise ValueError('Unexpected TXT record structure')
    present = any(''.join(item['value']) == value for item in records)
    if cleanup:
        if not present:
            return record
        records = [item for item in records if ''.join(item['value']) != value]
        if not records:
            return None
    elif not present:
        records = [*records, {'value': [value]}]
    ttl = properties.get('TTL', 60)
    if not isinstance(ttl, int) or not 1 <= ttl <= 86400:
        raise ValueError('Unexpected TXT TTL')
    return {'properties': {'TTL': ttl, 'TXTRecords': records}}


def update(value, cleanup, send=request, sleep=time.sleep):
    token = send('GET', IDENTITY_URL, {'Metadata': 'true'})
    if not isinstance(token, dict) or not isinstance(token.get('access_token'), str):
        raise RuntimeError('Managed identity token unavailable')
    headers = {'Authorization': 'Bearer ' + token['access_token'], 'Content-Type': 'application/json'}
    for attempt in range(6):
        try:
            try:
                current = send('GET', RECORD_URL, headers)
            except HTTPError as error:
                if error.code != 404:
                    raise
                current = None
            if current is not None and (not isinstance(current, dict) or not isinstance(current.get('etag'), str)):
                raise RuntimeError('DNS concurrency token unavailable')
            replacement = mutate(current, value, cleanup)
            if cleanup and (current is None or replacement == current):
                return
            conditional = {**headers, **({'If-Match': current['etag']} if current else {'If-None-Match': '*'})}
            send('DELETE' if replacement is None else 'PUT', RECORD_URL, conditional, replacement)
            return
        except HTTPError as error:
            if error.code != 412 or attempt == 5:
                raise RuntimeError('Azure DNS update failed (HTTP ' + str(error.code) + ')') from None
            sleep(1)
    raise RuntimeError('Azure DNS concurrency retry exhausted')


def wait_authoritative(value):
    name = '_acme-challenge.' + ZONE
    for _ in range(60):
        # The zone's delegated authoritative servers; never accept a stale cache.
        results = [subprocess.run(['dig', '+short', '+time=3', '+tries=1', 'TXT', name,
                    '@ns' + str(number) + '-03.azure-dns.' + suffix], capture_output=True, text=True, timeout=5)
                   for number, suffix in [(1, 'com'), (2, 'net'), (3, 'org'), (4, 'info')]]
        if all(result.returncode == 0 and any(line.replace('"', '').replace(' ', '') == value
               for line in result.stdout.splitlines()) for result in results):
            return
        time.sleep(3)
    raise RuntimeError('Authoritative DNS propagation timed out')


if __name__ == '__main__':
    try:
        if os.getuid() != 0 or sys.argv[1:] not in (['auth'], ['cleanup']):
            raise ValueError('Run the Certbot hook as root with auth or cleanup')
        value = challenge(os.environ)
        cleanup = sys.argv[1] == 'cleanup'
        update(value, cleanup)
        if not cleanup:
            wait_authoritative(value)
        print('Workspace certificate DNS challenge ' + ('removed.' if cleanup else 'ready.'))
    except Exception as error:
        # Exceptions from HTTP libraries can include request URLs/headers.
        print('Workspace certificate DNS hook failed: ' + type(error).__name__, file=sys.stderr)
        raise SystemExit(1)
