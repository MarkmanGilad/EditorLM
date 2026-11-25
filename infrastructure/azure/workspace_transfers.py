"""Project transfers between verified EditorLM accounts.

A transfer record holds metadata only: identities, display name, size, digest,
times and state. Project content moves from the sender's machine into one
private container and from there to the recipient's machine through short
user-delegation SAS links for a single path and a single operation. The control
identity is the only holder of storage permission; no account key exists in
any service, and no SAS, token or email is ever printed.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time

from workspace_http import Fault, Http
from blob_delegation import DelegatedBlobStorage, IDENTITY, STORAGE_VERSION, moment, stamp
from uuid import UUID

ADMIN = 'https://kggaqypblwbpttlovtns.supabase.co/rest/v1/rpc/get_editorlm_admin_context'
RECIPIENT = 'https://kggaqypblwbpttlovtns.supabase.co/rest/v1/rpc/resolve_editorlm_transfer_recipient'
CONTAINER = 'transfers'
MIB, GIB = 1024 ** 2, 1024 ** 3
DEFAULTS = {'expiryDays': 14, 'maxBytes': 2 * GIB, 'maxOpenPerSender': 5, 'maxTotalBytesPerAccount': 10 * GIB}
RANGES = {'expiryDays': (1, 60), 'maxBytes': (100 * MIB, 10 * GIB), 'maxOpenPerSender': (1, 50), 'maxTotalBytesPerAccount': (GIB, 100 * GIB)}
OPEN = {'awaiting_upload', 'ready'}
UPLOAD_WINDOW = 24 * 3600
LINK_MINUTES = 60
SWEEP_SECONDS = 300
PREFIX = '/api/editorlm/transfers/'
# action: (method, required body keys, optional body keys)
ACTIONS = {
    'create': ('create', {'projectName', 'bytes', 'recipientEmail'}, {'message'}),
    'upload-link': ('upload_link', {'id'}, set()),
    'complete': ('complete', {'id', 'bytes', 'contentSha256'}, set()),
    'inbox': ('inbox', set(), set()),
    'outbox': ('outbox', set(), set()),
    'download': ('download', {'id'}, set()),
    'accept': ('accept', {'id'}, set()),
    'cancel': ('cancel', {'id'}, set()),
    'limits': ('limits', set(), set()),
    'settings': ('settings', set(), set(RANGES) | {'reason'}),
}


def checked_settings(value):
    if not isinstance(value, dict) or set(value) != set(RANGES):
        raise ValueError('transfer_settings_invalid')
    for key, (low, high) in RANGES.items():
        if type(value[key]) is not int or not low <= value[key] <= high:
            raise ValueError('transfer_settings_invalid')
    return {key: value[key] for key in RANGES}


def checked_text(value, limit, *, required, multiline=False, code='transfer_request_invalid'):
    if value is None and not required:
        return None
    forbidden = r'[\x00-\x09\x0b-\x1f\x7f]' if multiline else r'[\x00-\x1f\x7f]'
    if not isinstance(value, str) or not value.strip() or len(value) > limit or re.search(forbidden, value):
        raise Fault(code, 400)
    return value.strip()


def checked_size(value):
    if type(value) is not int or not 1 <= value <= RANGES['maxBytes'][1]:
        raise Fault('transfer_request_invalid', 400)
    return value


def checked_email(value):
    if not isinstance(value, str) or len(value) > 254 or not re.fullmatch(r'[A-Za-z0-9._+%-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+', value):
        raise Fault('transfer_request_invalid', 400)
    return value.casefold()


def checked_id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{32}', value):
        raise Fault('transfer_not_found', 404)
    return value


def checked_blob(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{32}/project\.zip', value):
        raise Fault('transfer_link_invalid')
    return value


class Storage(DelegatedBlobStorage):
    def sas(self, blob_path, permissions, minutes=LINK_MINUTES):
        checked_blob(blob_path)
        if permissions not in ('cw', 'r') or type(minutes) is not int or not 1 <= minutes <= LINK_MINUTES:
            raise Fault('transfer_link_invalid')
        return self._blob_sas(CONTAINER, blob_path, permissions, minutes)

    def head(self, blob_path):
        status, headers, _ = self.request('HEAD', self.origin + '/' + CONTAINER + '/' + checked_blob(blob_path))
        if status == 404:
            return None
        length = next((value for name, value in headers.items() if name.lower() == 'content-length'), '')
        if status != 200 or not isinstance(length, str) or not length.isdigit():
            raise Fault('storage_unavailable')
        return int(length)

    def delete(self, blob_path):
        status, _, _ = self.request('DELETE', self.origin + '/' + CONTAINER + '/' + checked_blob(blob_path))
        if status not in (202, 404):
            raise Fault('storage_unavailable')


class Transfers:
    def __init__(self, root, verify, storage, *, clock=time.time, account_target=None):
        self.root = Path(root)
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.root.is_symlink():
            raise ValueError('transfer_storage_invalid')
        self.verify, self.storage, self.clock = verify, storage, clock
        self.recipient_url, self.admin_url = RECIPIENT, ADMIN
        if account_target is not None:
            from workspace_billing_identity import BillingIdentityTarget
            if not isinstance(account_target, BillingIdentityTarget):
                raise ValueError('transfer_account_target_invalid')
            prefix = 'https://' + account_target.project_ref + '.supabase.co/rest/v1/rpc/'
            self.recipient_url = prefix + 'resolve_editorlm_transfer_recipient'
            self.admin_url = prefix + 'get_editorlm_admin_context'
        self.lock = threading.RLock()
        self.shutdown = threading.Event()
        self.thread = None

    def start(self):
        def loop():
            while not self.shutdown.wait(SWEEP_SECONDS):
                try:
                    self.sweep()
                except Exception:
                    print('Transfer expiry sweep deferred safely.', flush=True)
        self.thread = threading.Thread(target=loop, daemon=True)
        self.thread.start()

    def close(self):
        self.shutdown.set()
        if self.thread is not None:
            self.thread.join()

    # --- records -----------------------------------------------------------

    def path(self, name):
        target = self.root / (name + '.json')
        if target.is_symlink():
            raise Fault('transfer_storage_invalid')
        return target

    def read(self, transfer_id):
        target = self.path(checked_id(transfer_id))
        if not target.exists():
            raise Fault('transfer_not_found', 404)
        record = json.loads(target.read_text())
        if not isinstance(record, dict) or record.get('id') != transfer_id:
            raise Fault('transfer_storage_invalid')
        return record

    def write(self, name, value):
        target, temporary = self.path(name), self.root / (name + '.new')
        if temporary.is_symlink():
            raise Fault('transfer_storage_invalid')
        with temporary.open('w') as stream:
            json.dump(value, stream)
            stream.flush(); os.fsync(stream.fileno())
        temporary.chmod(0o600)
        os.replace(temporary, target)

    def save(self, record):
        self.write(checked_id(record['id']), record)

    def records(self):
        return [self.read(path.stem) for path in sorted(self.root.glob('*.json')) if re.fullmatch(r'[a-f0-9]{32}', path.stem)]

    def read_settings(self):
        target = self.path('settings')
        if not target.exists():
            return dict(DEFAULTS)
        try:
            return checked_settings(json.loads(target.read_text()))
        except ValueError:
            raise Fault('transfers_unavailable') from None

    def history(self):
        target = self.root / 'settings-history.jsonl'
        if target.is_symlink():
            raise Fault('transfer_storage_invalid')
        if not target.exists():
            return []
        lines = [line for line in target.read_text().splitlines() if line.strip()]
        return [json.loads(line) for line in lines[-20:]]

    def record_history(self, entry):
        target = self.root / 'settings-history.jsonl'
        if target.is_symlink():
            raise Fault('transfer_storage_invalid')
        with target.open('a') as stream:
            stream.write(json.dumps(entry) + '\n')
            stream.flush(); os.fsync(stream.fileno())
        target.chmod(0o600)

    def counters(self, now):
        records = self.records()
        open_records = [record for record in records if record['status'] in OPEN]
        expired = [record for record in records if record['status'] == 'expired' and moment(record.get('expiredAt')) >= now - 30 * 86400]
        return {'openTransfers': len(open_records), 'bytesInContainer': sum(record['bytes'] for record in open_records),
                'expiredLast30Days': len(expired)}

    @staticmethod
    def view(record, *, sender):
        result = {key: record.get(key) for key in ('id', 'projectName', 'bytes', 'contentSha256', 'status', 'createdAt', 'uploadedAt', 'expiresAt', 'message')}
        result['recipientEmail' if sender else 'senderEmail'] = record['recipientEmail' if sender else 'senderEmail']
        return result

    def event(self, record, name, now):
        record['events'].append({'event': name, 'at': stamp(now)})

    # --- identity ----------------------------------------------------------

    def sender(self, token, transfer_id):
        user_id, _ = self.verify.identity(token)
        record = self.read(transfer_id)
        if record['senderUserId'] != user_id:
            raise Fault('transfer_forbidden', 403)
        return record

    def recipient(self, token, transfer_id):
        user_id, _ = self.verify.identity(token)
        record = self.read(transfer_id)
        if record['recipientUserId'] != user_id:
            raise Fault('transfer_forbidden', 403)
        return record

    def resolve_recipient(self, token, email):
        # The controller is the authorization boundary, even for direct callers.
        # The RPC separately requires an active, verified caller and returns a stable ID.
        http = self.verify.http or Http(timeout=(3, 12))
        try:
            status, _, result = http.call('POST', self.recipient_url, headers={
                'apikey': self.verify.key, 'Authorization': 'Bearer ' + token}, body={'p_email': email})
        finally:
            if self.verify.http is None:
                http.session.close()
        if status != 200:
            raise Fault('transfer_recipient_check_unavailable', 503)
        if result is None:
            raise Fault('transfer_recipient_unknown', 404)
        try:
            if not isinstance(result, str) or str(UUID(result)) != result:
                raise ValueError()
        except ValueError:
            raise Fault('provider_response_invalid') from None
        return result

    def admin(self, token):
        user_id, email = self.verify.identity(token)
        http = self.verify.http or Http(timeout=(3, 12))
        try:
            status, _, result = http.call('POST', self.admin_url, headers={'apikey': self.verify.key, 'Authorization': 'Bearer ' + token}, body={})
        finally:
            if self.verify.http is None:
                http.session.close()
        if status in (408, 429) or status >= 500:
            raise Fault('provider_unavailable')
        if status != 200:
            message = result.get('message') if isinstance(result, dict) else None
            raise Fault('admin_mfa_required' if message == 'admin_mfa_required' else 'admin_required', 403)
        if not isinstance(result, dict) or type(result.get('mfa_required')) is not bool:
            raise Fault('provider_response_invalid')
        if result['mfa_required']:
            raise Fault('admin_mfa_required', 403)
        return user_id, email

    # --- endpoints ---------------------------------------------------------

    def dispatch(self, action, token, body):
        if action not in ACTIONS:
            raise Fault('request_invalid', 400)
        if self.storage is None:
            raise Fault('transfers_unavailable', 503)
        method, required, optional = ACTIONS[action]
        keys = set(body) if isinstance(body, dict) else None
        if keys is None or not required <= keys <= required | optional or action == 'settings' and keys not in (set(), optional):
            raise Fault('request_invalid', 400)
        return getattr(self, method)(token, body)

    def link(self, record, permissions):
        sender = permissions == 'cw'
        kind = 'upload' if sender else 'download'
        # Callers hold the record lock. Persist the expiry before issuing a capability,
        # so a lost response/restart cannot lose the obligation to clean its writes.
        if sender:
            record['lastUploadLinkExpiresAt'] = stamp(self.clock() + LINK_MINUTES * 60)
            self.save(record)
        else:
            record['lastDownloadLinkExpiresAt'] = stamp(self.clock() + LINK_MINUTES * 60)
            self.save(record)
        url = self.storage.sas(record['blobPath'], permissions, LINK_MINUTES)
        return {'transfer': self.view(record, sender=sender), kind + 'Url': url, kind + 'UrlExpiresAt': stamp(self.clock() + LINK_MINUTES * 60)}

    def create(self, token, body):
        name = checked_text(body['projectName'], 200, required=True)
        size, recipient = checked_size(body['bytes']), checked_email(body['recipientEmail'])
        message = checked_text(body.get('message'), 500, required=False, multiline=True)
        user_id, email = self.verify.identity(token)
        recipient_id = self.resolve_recipient(token, recipient)
        if recipient_id == user_id:
            raise Fault('transfer_recipient_invalid', 400)
        with self.lock:
            settings = self.read_settings()
            if size > settings['maxBytes']:
                raise Fault('transfer_too_large', 413)
            open_records = [record for record in self.records() if record['senderUserId'] == user_id and record['status'] in OPEN]
            if len(open_records) >= settings['maxOpenPerSender']:
                raise Fault('transfer_open_limit', 409)
            if sum(record['bytes'] for record in open_records) + size > settings['maxTotalBytesPerAccount']:
                raise Fault('transfer_volume_limit', 409)
            now = self.clock()
            transfer_id = secrets.token_hex(16)
            record = {'id': transfer_id, 'senderUserId': user_id, 'senderEmail': email, 'recipientEmail': recipient, 'recipientUserId': recipient_id,
                      'projectName': name, 'bytes': size, 'contentSha256': None, 'blobPath': transfer_id + '/project.zip',
                      'status': 'awaiting_upload', 'createdAt': stamp(now), 'uploadedAt': None, 'acceptedAt': None,
                      'expiresAt': None, 'message': message, 'maxBytes': settings['maxBytes'], 'expiryDays': settings['expiryDays'], 'events': []}
            self.event(record, 'created', now)
            self.save(record)
            return self.link(record, 'cw')

    def upload_link(self, token, body):
        with self.lock:
            record = self.sender(token, body['id'])
            if record['status'] != 'awaiting_upload' or moment(record['createdAt']) + UPLOAD_WINDOW <= self.clock():
                raise Fault('transfer_state_invalid', 409)
            return self.link(record, 'cw')

    def complete(self, token, body):
        size, digest = checked_size(body['bytes']), body['contentSha256']
        if not isinstance(digest, str) or not re.fullmatch(r'[a-f0-9]{64}', digest):
            raise Fault('transfer_request_invalid', 400)
        record = self.sender(token, body['id'])
        if record['status'] != 'awaiting_upload':
            raise Fault('transfer_state_invalid', 409)
        if size > record['maxBytes']:
            raise Fault('transfer_too_large', 413)
        if size != record['bytes']:
            raise Fault('transfer_size_mismatch', 409)
        actual = self.storage.head(record['blobPath'])
        if actual is None:
            raise Fault('transfer_upload_missing', 409)
        if actual != size:
            raise Fault('transfer_size_mismatch', 409)
        with self.lock:
            record = self.read(record['id'])
            if record['status'] != 'awaiting_upload' or moment(record['createdAt']) + UPLOAD_WINDOW <= self.clock():
                raise Fault('transfer_state_invalid', 409)
            now = self.clock()
            record.update(bytes=size, contentSha256=digest, status='ready', uploadedAt=stamp(now),
                          expiresAt=stamp(now + record['expiryDays'] * 86400))
            self.event(record, 'completed', now)
            self.save(record)
        return {'transfer': self.view(record, sender=True)}

    def inbox(self, token, body):
        user_id, _ = self.verify.identity(token)
        now = self.clock()
        with self.lock:
            rows = [self.view(record, sender=False) for record in self.records()
                    if record['status'] == 'ready' and record['recipientUserId'] == user_id and moment(record['expiresAt']) > now]
        rows.sort(key=lambda row: row['createdAt'], reverse=True)
        return {'transfers': rows[:50]}

    def outbox(self, token, body):
        user_id, _ = self.verify.identity(token)
        with self.lock:
            rows = [self.view(record, sender=True) for record in self.records() if record['senderUserId'] == user_id]
        rows.sort(key=lambda row: row['createdAt'], reverse=True)
        return {'transfers': rows[:50]}

    def download(self, token, body):
        with self.lock:
            record = self.recipient(token, body['id'])
            if record['status'] != 'ready' or moment(record['expiresAt']) <= self.clock():
                raise Fault('transfer_state_invalid', 409)
            return self.link(record, 'r')

    def accept(self, token, body):
        with self.lock:
            record = self.recipient(token, body['id'])
            if record['status'] != 'ready':
                raise Fault('transfer_state_invalid', 409)
            self.storage.delete(record['blobPath'])
            now = self.clock()
            record.update(status='accepted', acceptedAt=stamp(now))
            self.event(record, 'accepted', now)
            self.save(record)
        return {'transfer': self.view(record, sender=False)}

    def cancel(self, token, body):
        user_id, email = self.verify.identity(token)
        with self.lock:
            record = self.read(body['id'])
            sender = record['senderUserId'] == user_id
            if not sender and record['recipientUserId'] != user_id:
                raise Fault('transfer_forbidden', 403)
            if record['status'] not in OPEN:
                raise Fault('transfer_state_invalid', 409)
            self.storage.delete(record['blobPath'])
            now = self.clock()
            record['status'] = 'cancelled'
            self.event(record, 'cancelled_by_sender' if sender else 'cancelled_by_recipient', now)
            self.save(record)
        return {'transfer': self.view(record, sender=sender)}

    def limits(self, token, body):
        self.verify.identity(token)
        with self.lock:
            return self.read_settings()

    def settings(self, token, body):
        return self.settings_update(token, body) if body else self.settings_read(token)

    def overview(self, values):
        return {'settings': values, 'ranges': {key: list(value) for key, value in RANGES.items()},
                'counters': self.counters(self.clock()), 'history': self.history()}

    def settings_read(self, token):
        self.admin(token)
        with self.lock:
            return self.overview(self.read_settings())

    def settings_update(self, token, body):
        reason = checked_text(body.get('reason'), 300, required=True, code='transfer_settings_invalid')
        try:
            next_values = checked_settings({key: body.get(key) for key in RANGES})
        except ValueError:
            raise Fault('transfer_settings_invalid', 400) from None
        user_id, _ = self.admin(token)
        with self.lock:
            previous = self.read_settings()
            self.write('settings', next_values)
            self.record_history({'adminUserId': user_id, 'time': stamp(self.clock()), 'reason': reason, 'previous': previous, 'next': next_values})
            return {**self.overview(next_values), 'previous': previous}

    def sweep(self):
        if self.storage is None:
            return 0
        now, expired = self.clock(), 0
        with self.lock:
            records = self.records()
        for snapshot in records:
            # Closed records never reopen. Cleanup must not hold the global API
            # lock across the growing historical ledger and its storage calls.
            if snapshot['status'] not in OPEN:
                try:
                    self.storage.delete(snapshot['blobPath'])
                except Fault:
                    print('Transfer cleanup deferred: storage unavailable.', flush=True)
                continue
            with self.lock:
                record = self.read(snapshot['id'])
                if record['status'] not in OPEN:
                    continue
                stale = (record['status'] == 'awaiting_upload' and moment(record['createdAt']) + UPLOAD_WINDOW <= now
                         or record['status'] == 'ready' and moment(record['expiresAt']) <= now)
                try:
                    actual = self.storage.head(record['blobPath'])
                except Fault:
                    continue
                oversized = actual is not None and actual > record['bytes']
                if not stale and not oversized:
                    continue
                try:
                    self.storage.delete(record['blobPath'])
                except Fault:
                    print('Transfer expiry deferred: storage unavailable.', flush=True)
                    continue
                record.update(status='expired', expiredAt=stamp(now))
                self.event(record, 'oversized_upload_removed' if oversized else 'expired', now)
                self.save(record)
                expired += 1
        return expired
