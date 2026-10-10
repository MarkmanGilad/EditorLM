"""User-owned OneDrive copies; this broker receives metadata, never file bytes."""
import secrets
import logging
import time
from contextlib import contextmanager
from uuid import UUID, uuid4

from office_provider import OfficeFault, microsoft_url
from secret_records import record_id


class OfficeService:
    def __init__(self, store, provider, users, *, clock=time.time):
        self.store, self.provider, self.users, self.clock = store, provider, None if users is None else frozenset(users), clock

    def enabled(self, user):
        return self.users is None or user in self.users

    def require_user(self, user):
        if not self.enabled(user):
            raise OfficeFault('office_not_enabled', 403)

    def key(self, user, suffix='connection'):
        return record_id(user + ':' + suffix)

    def save(self, tx, user, value):
        tx.put('office_connection', self.key(user), value, None, account_id=user)

    def status(self, user):
        self.require_user(user)
        with self.store.transaction() as tx:
            connection = tx.get('office_connection', self.key(user)) or {}
            return {'connected': bool(connection.get('cache')), 'label': connection.get('label', ''),
                    'connectionId': connection.get('generation') if connection.get('cache') else None}

    def begin(self, user, browser):
        self.require_user(user)
        with self.store.transaction() as tx:
            tx.lock(user)
            connection = tx.get('office_connection', self.key(user)) or {'generation': secrets.token_hex(16)}
            if connection.get('closed'):
                raise OfficeFault('office_account_inactive', 403)
            if connection.get('started', 0) > self.clock() - 10:
                raise OfficeFault('office_try_later', 429)
            flow = self.provider.begin()
            state = record_id(flow['state'])
            connection.update(pending=state, started=self.clock())
            self.save(tx, user, connection)
            tx.put('office_flow', state, {'user': user, 'browser': record_id(browser),
                   'generation': connection['generation'], 'flow': flow}, self.clock() + 600, account_id=user)
            return flow['auth_uri']

    def complete(self, user, browser, response):
        self.require_user(user)
        state = response.get('state', '')
        if not isinstance(state, str) or not 1 <= len(state) <= 1024 or not state.isascii():
            logging.getLogger(__name__).warning('office_callback_state_invalid')
            raise OfficeFault('office_connection_rejected', 400)
        key = record_id(state)
        # Consume before exchanging a one-use Microsoft code, even if exchange fails.
        with self.store.transaction() as tx:
            tx.lock(user)
            flow = tx.get('office_flow', key)
            connection = tx.get('office_connection', self.key(user)) or {}
            if (not flow or flow['user'] != user or flow['browser'] != record_id(browser)
                    or flow['generation'] != connection.get('generation') or connection.get('pending') != key):
                logging.getLogger(__name__).warning('office_callback_flow_binding_rejected')
                raise OfficeFault('office_connection_rejected', 400)
            tx.delete('office_flow', key)
        connected = self.provider.complete(flow['flow'], response)
        with self.store.transaction() as tx:
            tx.lock(user)
            connection = tx.get('office_connection', self.key(user)) or {}
            if connection.get('pending') != key or connection.get('generation') != flow['generation']:
                logging.getLogger(__name__).warning('office_callback_connection_replaced')
                raise OfficeFault('office_connection_rejected', 400)
            # Each replacement invalidates all old copy references, even for the same alias.
            tx.delete_user(user)
            self.save(tx, user, {**connected, 'generation': secrets.token_hex(16)})

    def disconnect(self, user):
        self.require_user(user)
        self.purge(user)

    def purge(self, user, *, closing=False):
        with self.store.transaction() as tx:
            tx.lock(user)
            closing = closing or bool((tx.get('office_connection', self.key(user)) or {}).get('closed'))
            tx.delete('office_connection', self.key(user))
            # Remove credentials, flow and upload capabilities. Remote documents stay in OneDrive.
            tx.delete_user(user)
            if closing:
                self.save(tx, user, {'closed': True})

    def close_account(self, user):
        self.purge(user, closing=True)

    @contextmanager
    def authorized(self, user):
        self.require_user(user)
        failure = None
        with self.store.transaction() as tx:
            tx.lock(user)
            connection = tx.get('office_connection', self.key(user))
            if not connection or not connection.get('cache'):
                raise OfficeFault('office_reconnect_required', 409)
            try:
                token = self.provider.token(connection)
                yield tx, connection, token
            except OfficeFault as error:
                failure = error
            finally:
                self.save(tx, user, connection)
        if failure:
            raise failure

    def lookup(self, user, source):
        self.require_user(user)
        with self.store.transaction() as tx:
            connection = tx.get('office_connection', self.key(user)) or {}
            value = tx.get('office_latest', self.key(user, source))
            if value and value['generation'] == connection.get('generation'):
                return {'copyId': value['copyId'], 'revision': value['revision']}
            return {'copyId': None}

    def prepare(self, user, source, operation, extension, size, revision, expected_connection):
        identifier = self.key(user, operation)
        # Record intent before contacting Microsoft. Uncertain outcomes are never silently retried.
        with self.authorized(user) as (tx, connection, token):
            if connection['generation'] != expected_connection:
                raise OfficeFault('office_connection_changed', 409)
            if tx.get('office_copy', identifier):
                raise OfficeFault('office_copy_uncertain', 409)
            if connection.get('copied', 0) > self.clock() - 10:
                raise OfficeFault('office_try_later', 429)
            connection['copied'] = self.clock()
            folder = self.provider.folder(token)
            value = {'generation': connection['generation'], 'source': source, 'folder': folder,
                     'name': 'EditorLM-' + str(uuid4()) + extension, 'size': size, 'revision': revision, 'state': 'preparing'}
            tx.put('office_copy', identifier, value, None, account_id=user)
            tx.put('office_latest', self.key(user, source), {'copyId': operation, 'generation': connection['generation'], 'revision': revision},
                   None, account_id=user)
        with self.authorized(user) as (tx, connection, token):
            value = tx.get('office_copy', identifier)
            self.check_copy(value, connection)
            upload = self.provider.upload(token, value['folder'], value['name'])
            value.update(state='uploading')
            tx.put('office_copy', identifier, value, None, account_id=user)
            return {'copyId': operation, 'uploadUrl': upload, 'name': value['name']}

    def check_copy(self, value, connection):
        if not value or value['generation'] != connection['generation']:
            raise OfficeFault('office_copy_unavailable', 409)

    def open(self, user, operation):
        with self.authorized(user) as (tx, connection, token):
            identifier = self.key(user, operation)
            value = tx.get('office_copy', identifier)
            self.check_copy(value, connection)
            item = (self.provider.item_id(token, value['item']) if value.get('item')
                    else self.provider.item(token, value['folder'], value['name']))
            if not item or 'file' not in item or not isinstance(item.get('id'), str):
                raise OfficeFault('office_copy_incomplete', 409)
            if value['state'] != 'ready' and item.get('size') != value['size']:
                raise OfficeFault('office_copy_incomplete', 409)
            url = microsoft_url(item.get('webUrl'))
            value.update(state='ready', item=item['id'])
            tx.put('office_copy', identifier, value, None, account_id=user)
            return {'webUrl': url}


def office_configuration(env, cipher, origin):
    if env.get('EDITORLM_OFFICE_ENABLED', 'false') == 'false':
        return None
    if env.get('EDITORLM_OFFICE_ENABLED') != 'true':
        raise ValueError('office_configuration_invalid')
    from psycopg.conninfo import conninfo_to_dict
    from office_store import OfficeStore
    from office_provider import OfficeProvider
    audience = env.get('EDITORLM_OFFICE_USERS', '*')
    users = None if audience == '*' else [str(UUID(user.strip())) for user in audience.split(',')]
    dsn = env['EDITORLM_OFFICE_DATABASE_URL']
    if (users is not None and (not users or len(users) > 100)) or conninfo_to_dict(dsn).get('sslmode') not in {'require', 'verify-full'}:
        raise ValueError('office_configuration_invalid')
    client = str(UUID(env['EDITORLM_OFFICE_CLIENT_ID']))
    secret = env['EDITORLM_OFFICE_CLIENT_SECRET']
    if not secret or len(secret) > 4096:
        raise ValueError('office_configuration_invalid')
    return OfficeService(OfficeStore(dsn, cipher), OfficeProvider(client, secret, origin + '/office/callback'), users)
