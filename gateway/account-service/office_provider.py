"""Microsoft-only OAuth and Graph metadata; file bytes never pass through this service."""
from urllib.parse import quote, urlsplit
import logging

import httpx


class OfficeFault(Exception):
    def __init__(self, code="office_unavailable", status=503):
        super().__init__(code)
        self.code, self.status = code, status


def microsoft_url(value, *, upload=False):
    if not isinstance(value, str) or len(value) > 8192:
        raise OfficeFault("office_response_invalid")
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        raise OfficeFault('office_response_invalid') from None
    host = url.hostname or ''
    domains = ('.up.1drv.com', '.sharepoint.com') if upload else ('.sharepoint.com',)
    allowed = any(host.endswith(suffix) and host != suffix[1:] for suffix in domains)
    if not upload:
        allowed = allowed or host in {'onedrive.live.com', '1drv.ms'}
    if (url.scheme != 'https' or url.username or url.password or url.fragment
            or port not in (None,443) or not allowed or '\\' in value or any(ord(char) <= 32 for char in value)):
        raise OfficeFault("office_response_invalid")
    return value


class OfficeProvider:
    # Deliberately no automatic escalation to Files.ReadWrite / All.
    scopes = ['Files.ReadWrite.AppFolder']

    def __init__(self, client_id, client_secret, redirect_uri, *, transport=None, factory=None):
        self.client_id, self.client_secret, self.redirect_uri = client_id, client_secret, redirect_uri
        self.factory = factory
        self.client = httpx.Client(timeout=httpx.Timeout(12, connect=5), follow_redirects=False,
                                   trust_env=False, transport=transport)

    def close(self):
        self.client.close()

    def application(self, serialized=''):
        import msal
        cache = msal.SerializableTokenCache()
        if serialized:
            cache.deserialize(serialized)
        factory = self.factory or msal.ConfidentialClientApplication
        app = factory(self.client_id, client_credential=self.client_secret,
                      authority='https://login.microsoftonline.com/common', token_cache=cache,
                      timeout=12, enable_pii_log=False)
        return app, cache

    def begin(self):
        app, cache = self.application()
        flow = app.initiate_auth_code_flow(self.scopes, redirect_uri=self.redirect_uri,
                                           prompt='select_account', response_mode='query')
        if not isinstance(flow, dict) or 'auth_uri' not in flow or 'state' not in flow:
            raise OfficeFault()
        target = urlsplit(flow['auth_uri'])
        if target.scheme != 'https' or target.hostname != 'login.microsoftonline.com' or target.username or target.password:
            raise OfficeFault('office_response_invalid')
        return flow

    def complete(self, flow, response):
        app, cache = self.application()
        try:
            result = app.acquire_token_by_auth_code_flow(flow, response)
        except ValueError:
            logging.getLogger(__name__).warning('office_oauth_response_validation_rejected')
            raise OfficeFault('office_connection_rejected', 400) from None
        accounts = app.get_accounts()
        if not result.get('access_token') or len(accounts) != 1:
            error = result.get('error')
            category = error if error in {'invalid_client', 'invalid_grant', 'invalid_scope', 'access_denied', 'temporarily_unavailable'} else 'token_or_account_missing'
            logging.getLogger(__name__).warning('office_oauth_exchange_rejected:%s', category)
            raise OfficeFault('office_connection_rejected', 400)
        # MSAL validates state/nonce and ID token. Identity is not the email alias.
        account = accounts[0]
        return {'cache': cache.serialize(), 'identity': account['home_account_id'],
                'label': account.get('username', 'Microsoft account')[:254]}

    def token(self, connection):
        from requests.exceptions import RequestException
        cache = None
        try:
            app, cache = self.application(connection['cache'])
            accounts = [a for a in app.get_accounts() if a.get('home_account_id') == connection['identity']]
            result = app.acquire_token_silent_with_error(self.scopes, account=accounts[0]) if len(accounts) == 1 else None
        except (RequestException, ValueError):
            raise OfficeFault() from None
        finally:
            # Persist even a refreshed cache followed by a subsequent Graph failure.
            if cache is not None:
                connection['cache'] = cache.serialize()
        if not result or not result.get('access_token'):
            error = (result or {}).get('error')
            raise OfficeFault('office_reconnect_required' if error in (None,'invalid_grant','interaction_required','consent_required')
                              else 'office_unavailable', 409 if error in (None,'invalid_grant','interaction_required','consent_required') else 503)
        return result['access_token']

    def graph(self, token, method, path, body=None):
        try:
            with self.client.stream(method, 'https://graph.microsoft.com/v1.0' + path,
                                    headers={'Authorization': 'Bearer ' + token}, json=body) as response:
                if response.status_code == 404:
                    return None
                if response.status_code == 401:
                    raise OfficeFault('office_reconnect_required', 409)
                if response.status_code == 403:
                    raise OfficeFault('office_permission_required', 409)
                if response.status_code == 507:
                    raise OfficeFault('office_storage_full', 409)
                if response.status_code == 429:
                    raise OfficeFault('office_try_later', 429)
                if not 200 <= response.status_code < 300:
                    raise OfficeFault()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 65536:
                        raise OfficeFault('office_response_invalid')
                import json
                result = json.loads(data)
                if not isinstance(result, dict):
                    raise OfficeFault('office_response_invalid')
                return result
        except (httpx.HTTPError, ValueError):
            raise OfficeFault() from None

    def folder(self, token):
        value = self.graph(token, 'GET', '/me/drive/special/approot')
        if not value or 'folder' not in value or not isinstance(value.get('id'), str):
            raise OfficeFault('office_drive_required', 409)
        return value['id']

    def upload(self, token, folder, name):
        value = self.graph(token, 'POST', '/me/drive/items/' + quote(folder, safe='') + ':/' + quote(name, safe='') + ':/createUploadSession',
                           {'item': {'@microsoft.graph.conflictBehavior': 'fail', 'name': name}})
        if not value:
            raise OfficeFault('office_drive_required', 409)
        return microsoft_url(value.get('uploadUrl'), upload=True)

    def item(self, token, folder, name):
        return self.graph(token, 'GET', '/me/drive/items/' + quote(folder, safe='') + ':/' + quote(name, safe='')
                          + '?$select=id,name,size,webUrl,parentReference,file')

    def item_id(self, token, identifier):
        return self.graph(token, 'GET', '/me/drive/items/' + quote(identifier, safe='')
                          + '?$select=id,name,size,webUrl,parentReference,file')
