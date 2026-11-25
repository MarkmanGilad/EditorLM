"""Shared Azure managed-identity storage and per-blob delegation signing."""
import base64
import calendar
import hashlib
import hmac
import re
import threading
import time
from urllib.parse import urlencode
import xml.etree.ElementTree as ElementTree
from workspace_http import Fault, Http

IDENTITY = 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fstorage.azure.com%2F'
STORAGE_VERSION = '2021-12-02'

def stamp(seconds):
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(int(seconds)))


def moment(value):
    if not isinstance(value, str):
        raise Fault('transfer_record_invalid')
    try:
        return calendar.timegm(time.strptime(value, '%Y-%m-%dT%H:%M:%SZ'))
    except ValueError:
        raise Fault('transfer_record_invalid') from None


class DelegatedBlobStorage:
    """Blob access through the control identity only; delegation keys never leave this process."""

    def __init__(self, account, *, http=None, clock=time.time):
        if not isinstance(account, str) or not re.fullmatch(r'[a-z0-9]{3,24}', account):
            raise ValueError('transfer_storage_invalid')
        self.account, self.http, self.clock = account, http or Http(), clock
        self.origin = 'https://' + account + '.blob.core.windows.net'
        self.key, self.lock = None, threading.Lock()

    def token(self):
        status, _, result = self.http.call('GET', IDENTITY, headers={'Metadata': 'true'})
        if status != 200 or not isinstance(result, dict) or not isinstance(result.get('access_token'), str):
            raise Fault('storage_identity_unavailable')
        return result['access_token']

    def request(self, method, url, *, data=None, content_type=None):
        headers = {'Authorization': 'Bearer ' + self.token(), 'x-ms-version': STORAGE_VERSION}
        if content_type:
            headers['Content-Type'] = content_type
        return self.http.call(method, url, headers=headers, data=data, raw=True)

    def delegation_key(self, start, expiry):
        body = ('<?xml version="1.0" encoding="utf-8"?><KeyInfo><Start>' + stamp(start) + '</Start><Expiry>'
                + stamp(expiry) + '</Expiry></KeyInfo>').encode('utf-8')
        status, _, content = self.request('POST', self.origin + '/?restype=service&comp=userdelegationkey',
                                          data=body, content_type='application/xml')
        if status != 200 or not content:
            raise Fault('storage_unavailable')
        try:
            root = ElementTree.fromstring(content)
        except ElementTree.ParseError:
            raise Fault('storage_unavailable') from None
        key = {}
        for name in ('SignedOid', 'SignedTid', 'SignedStart', 'SignedExpiry', 'SignedService', 'SignedVersion', 'Value'):
            element = root.find(name)
            if root.tag != 'UserDelegationKey' or element is None or not isinstance(element.text, str) or not element.text.strip():
                raise Fault('storage_unavailable')
            key[name] = element.text.strip()
        try:
            base64.b64decode(key['Value'], validate=True)
        except ValueError:
            raise Fault('storage_unavailable') from None
        moment(key['SignedStart']); moment(key['SignedExpiry'])
        return key

    def current_key(self):
        now = self.clock()
        with self.lock:
            if self.key is None or moment(self.key['SignedExpiry']) - now <= 70 * 60:
                self.key = self.delegation_key(now - 300, now + 6 * 3600)
            return self.key

    def installer_sas(self, version, platform, filename):
        if (not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) or platform not in ('windows', 'macos')
                or filename != 'EditorLM-Setup-' + version + ('.exe' if platform == 'windows' else '.pkg')):
            raise Fault('installer_link_invalid')
        return self._blob_sas('desktop-installers', '/'.join((version, platform, filename)), 'r', 12,
                              disposition='attachment; filename="' + filename + '"')

    def components_sas(self, version, platform, filename):
        if (not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) or platform not in ('windows', 'macos')
                or filename != f'EditorLM-Components-{version}.json.gz'):
            raise Fault('component_link_invalid')
        return self._blob_sas('desktop-installers', '/'.join((version, platform, filename)), 'r', 12,
                              disposition='attachment; filename="' + filename + '"')

    def _blob_sas(self, container, blob_path, permissions, minutes, disposition=''):
        key = self.current_key()
        now = self.clock()
        start, expiry = stamp(now - 300), stamp(now + minutes * 60)
        resource = '/blob/' + self.account + '/' + container + '/' + blob_path
        # User delegation SAS string-to-sign for service version 2021-12-02.
        fields = [permissions, start, expiry, resource, key['SignedOid'], key['SignedTid'], key['SignedStart'],
                  key['SignedExpiry'], key['SignedService'], key['SignedVersion'], '', '', '', '', 'https',
                  STORAGE_VERSION, 'b', '', '', '', disposition, '', '', '']
        digest = hmac.new(base64.b64decode(key['Value']), '\n'.join(fields).encode('utf-8'), hashlib.sha256).digest()
        query = [('sp', permissions), ('st', start), ('se', expiry), ('skoid', key['SignedOid']), ('sktid', key['SignedTid']),
                 ('skt', key['SignedStart']), ('ske', key['SignedExpiry']), ('sks', key['SignedService']),
                 ('skv', key['SignedVersion']), ('spr', 'https'), ('sv', STORAGE_VERSION), ('sr', 'b'),
                 ('sig', base64.b64encode(digest).decode('ascii'))]
        if disposition:
            query.append(('rscd', disposition))
        return self.origin + '/' + container + '/' + blob_path + '?' + urlencode(query)
