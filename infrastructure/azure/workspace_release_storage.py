"""Shared read-only release storage extracted from the Azure release broker.

Uses the existing control-identity/user-delegation protocol. No account keys,
uploads, deletion, transfers, signing keys or caller-selected storage origins.
"""
import base64
import calendar
import hashlib
import hmac
import re
import threading
import time
from urllib.parse import urlencode
import xml.etree.ElementTree as ElementTree

from cloud_release_contract import MAX_MANIFEST_ENVELOPE, require
from cloud_release_download import ORIGIN
from workspace_http import Fault, Http

IDENTITY = 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fstorage.azure.com%2F'
STORAGE_VERSION = '2021-12-02'


def object_name(name):
    require(isinstance(name, str) and re.fullmatch(
        r'(artifacts/[a-f0-9]{64}|(?:manifests|keyrings)/[a-f0-9]{64}\.json)', name), 'release_object_invalid')
    return name


def stamp(seconds): return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(int(seconds)))


def moment(value):
    try: return calendar.timegm(time.strptime(value, '%Y-%m-%dT%H:%M:%SZ'))
    except (TypeError, ValueError): raise Fault('release_storage_unavailable') from None


class ReleaseStorage:
    def __init__(self, *, http=None, clock=time.time):
        self.account = ORIGIN.split('.')[0]
        self.origin = 'https://' + ORIGIN
        self.http = http if http is not None else Http(max_bytes=MAX_MANIFEST_ENVELOPE)
        self.owns_http = http is None
        self.clock = clock
        self.key, self.lock = None, threading.Lock()

    def close(self):
        if self.owns_http: self.http.session.close()

    def _request(self, method, path, *, data=None):
        status, _, result = self.http.call('GET', IDENTITY, headers={'Metadata': 'true'})
        if status != 200 or not isinstance(result, dict) or not isinstance(result.get('access_token'), str):
            raise Fault('storage_identity_unavailable')
        headers = {'Authorization': 'Bearer ' + result['access_token'], 'x-ms-version': STORAGE_VERSION}
        if data is not None: headers['Content-Type'] = 'application/xml'
        return self.http.call(method, self.origin + path, headers=headers, data=data, raw=True)

    def read(self, name):
        if name != 'channels/sandbox.json': object_name(name)
        status, _, raw = self._request('GET', '/releases/' + name)
        limit = MAX_MANIFEST_ENVELOPE if name.startswith('manifests/') else 3 * 1024 * 1024
        if status != 200 or not isinstance(raw, bytes) or len(raw) > limit:
            raise Fault('release_unavailable')
        return raw

    def _delegation_key(self, now):
        body = ('<?xml version="1.0" encoding="utf-8"?><KeyInfo><Start>' + stamp(now - 300)
                + '</Start><Expiry>' + stamp(now + 6 * 3600) + '</Expiry></KeyInfo>').encode()
        status, _, content = self._request('POST', '/?restype=service&comp=userdelegationkey', data=body)
        if status != 200 or not isinstance(content, bytes) or not 0 < len(content) <= 8192:
            raise Fault('release_storage_unavailable')
        try:
            root = ElementTree.fromstring(content)
            names = ('SignedOid', 'SignedTid', 'SignedStart', 'SignedExpiry', 'SignedService', 'SignedVersion', 'Value')
            require(root.tag == 'UserDelegationKey' and len(root) == len(names), 'release_storage_invalid')
            key = {}
            for name in names:
                elements = root.findall(name)
                require(len(elements) == 1 and isinstance(elements[0].text, str) and bool(elements[0].text.strip()),
                        'release_storage_invalid')
                key[name] = elements[0].text.strip()
            # Preserve Storage.delegation_key's existing Azure integration
            # contract: a valid nonempty base64 provider key. A local comparison
            # with that original method accepted 32- and 64-byte synthetic keys;
            # the exact-32 check introduced during this extraction rejected the
            # latter. The fixed identity endpoint, service version, blob scope,
            # read-only permissions, expiry and bounded response remain pinned.
            require(bool(base64.b64decode(key['Value'], validate=True))
                    and moment(key['SignedStart']) <= now - 300 and moment(key['SignedExpiry']) >= now + 300
                    and key['SignedService'] == 'b' and key['SignedVersion'] == STORAGE_VERSION, 'release_storage_invalid')
            return key
        except (ValueError, ElementTree.ParseError): raise Fault('release_storage_unavailable') from None

    def current_key(self):
        now = self.clock()
        with self.lock:
            if self.key is None or moment(self.key['SignedExpiry']) - now <= 70 * 60:
                self.key = self._delegation_key(now)
            return dict(self.key)

    def read_link(self, name, seconds):
        object_name(name)
        require(type(seconds) is int and 1 <= seconds <= 300, 'release_link_invalid')
        key = self.current_key(); now = self.clock()
        require(moment(key['SignedStart']) <= now - 300 and moment(key['SignedExpiry']) >= now + seconds,
                'release_link_invalid')
        start, expiry = stamp(now - 300), stamp(now + seconds)
        resource = '/blob/' + self.account + '/releases/' + name
        fields = ['r', start, expiry, resource, key['SignedOid'], key['SignedTid'], key['SignedStart'],
                  key['SignedExpiry'], key['SignedService'], key['SignedVersion'], '', '', '', '', 'https',
                  STORAGE_VERSION, 'b', '', '', '', '', '', '', '']
        signature = base64.b64encode(hmac.new(base64.b64decode(key['Value']), '\n'.join(fields).encode(), hashlib.sha256).digest()).decode()
        query = [('sp', 'r'), ('st', start), ('se', expiry), ('skoid', key['SignedOid']), ('sktid', key['SignedTid']),
                 ('skt', key['SignedStart']), ('ske', key['SignedExpiry']), ('sks', key['SignedService']),
                 ('skv', key['SignedVersion']), ('spr', 'https'), ('sv', STORAGE_VERSION), ('sr', 'b'), ('sig', signature)]
        return self.origin + '/releases/' + name + '?' + urlencode(query)
