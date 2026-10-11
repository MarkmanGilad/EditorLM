"""Root-only preparation of an assigned test release; never activates software.

Credentials and attempt state stay outside the user home and shared image.
Reports are persisted before sending so a lost acknowledgement is replayable.
"""
import http.client
import json
import math
import os
from pathlib import Path
import re
import time
from uuid import UUID

import requests
from cloud_release_contract import ReleaseError, fields, require, verify_release
from cloud_release_download import DownloadPacer, download_release
from cloud_release_installer import locked, plain, prepare, save_json

ORIGIN = 'https://test-cloud.editorlm.com'


def private_json(path):
    path = plain(Path(path))
    require(path.is_file() and path.stat().st_size <= 128 * 1024, 'maintenance_state_invalid')
    if os.name != 'nt':
        require(os.geteuid() == 0 and path.stat().st_uid == 0 and path.stat().st_mode & 0o077 == 0
                and path.parent.stat().st_uid == 0 and path.parent.stat().st_mode & 0o077 == 0,
                'maintenance_state_permissions')
    value = json.loads(path.read_bytes())
    require(isinstance(value, dict), 'maintenance_state_invalid')
    return value


def actual_vm_id():
    client = http.client.HTTPConnection('169.254.169.254', timeout=5)
    try:
        client.request('GET', '/metadata/instance/compute/vmId?api-version=2021-02-01&format=text',
                       headers={'Metadata': 'true'})
        response = client.getresponse()
        require(response.status == 200, 'maintenance_machine_unknown')
        return response.read(100).decode().strip()
    finally:
        client.close()


class Api:
    def __init__(self, session=None):
        self.session = session or requests.Session()
        self.session.trust_env = False

    def call(self, action, token, body):
        require(action in {'update-check', 'update-delivery', 'update-report'}
                and isinstance(token, str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', token),
                'maintenance_request_invalid')
        try:
            with self.session.post(ORIGIN + '/api/editorlm/workspace/' + action,
                    headers={'Authorization': 'Bearer ' + token}, json=body, timeout=(5, 15),
                    allow_redirects=False, stream=True) as response:
                require(response.status_code == 200, 'maintenance_request_rejected')
                chunks = []; size = 0
                for chunk in response.iter_content(16384):
                    size += len(chunk)
                    require(size <= 128 * 1024, 'maintenance_response_invalid')
                    chunks.append(chunk)
                value = json.loads(b''.join(chunks))
                require(isinstance(value, dict), 'maintenance_response_invalid')
                return value
        except requests.RequestException:
            raise ReleaseError('maintenance_service_unavailable') from None


def prepare_guest(configuration_path, *, runtime, software_root, release_state,
                  api=None, blob_session=None, machine_id=actual_vm_id, clock=time.time):
    """Trusted operator paths; no user-selected endpoint, release, or install action."""
    runtime, root, state = (plain(Path(p)).resolve() for p in (runtime, software_root, release_state))
    require(runtime != root and not runtime.is_relative_to(root) and not root.is_relative_to(runtime)
            and runtime != state and not runtime.is_relative_to(state) and not state.is_relative_to(runtime)
            and root != state and not root.is_relative_to(state) and not state.is_relative_to(root),
            'maintenance_scope_invalid')
    runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    if os.name != 'nt':
        require(os.geteuid() == 0 and runtime.stat().st_uid == 0 and runtime.stat().st_mode & 0o077 == 0
                and root.stat().st_uid == 0 and root.stat().st_mode & 0o022 == 0, 'maintenance_state_permissions')
    own_api = api is None
    api = api or Api()
    try:
        with locked(runtime):
            config = private_json(configuration_path)
            fields(config, ['schemaVersion', 'identity', 'vmId', 'generation', 'trustAnchor', 'node', 'base', 'channel'])
            require(config['schemaVersion'] == 1 and type(config['schemaVersion']) is int
                    and config['channel'] == 'sandbox' and type(config['generation']) is int
                    and config['generation'] > 0 and isinstance(config['identity'], str)
                    and re.fullmatch(r'[A-Za-z0-9_-]{43}', config['identity']), 'maintenance_configuration_invalid')
            require(str(UUID(config['vmId'])) == config['vmId'] and machine_id() == config['vmId'],
                    'maintenance_machine_changed')
            attempt_path = plain(runtime / 'attempt.json')
            attempt = private_json(attempt_path) if attempt_path.exists() else None
            if attempt:
                require(attempt.get('generation') == config['generation'], 'maintenance_generation_changed')
            reply = api.call('update-check', config['identity'], {'ticket': attempt['ticket']} if attempt else {})
            if reply.get('status') == 'reconciled':
                fields(reply, ['schemaVersion', 'status', 'generation', 'vmId', 'releaseId',
                               'manifestSha256', 'phase', 'reportNumber', 'independentlyVerifiedAt'])
                require(attempt and type(reply['schemaVersion']) is int and reply['schemaVersion'] == 1
                        and type(reply['generation']) is int and reply['generation'] == config['generation']
                        and reply['vmId'] == config['vmId']
                        and all(reply[k] == attempt[k] for k in ('generation', 'releaseId', 'manifestSha256'))
                        and reply['phase'] in {'complete', 'rolled_back', 'failed', 'deferred'}
                        and type(reply['reportNumber']) is int and reply['reportNumber'] > 0
                        and type(reply['independentlyVerifiedAt']) in (int, float)
                        and math.isfinite(reply['independentlyVerifiedAt'])
                        and reply['independentlyVerifiedAt'] >= 0,
                        'maintenance_reconciliation_invalid')
                final = attempt.get('pendingReport') or attempt
                require((reply['phase'], reply['reportNumber']) == (final['phase'], final['reportNumber'])
                        and final['manifestSha256'] == reply['manifestSha256'],
                        'maintenance_progress_conflict')
                save_json(plain(runtime / 'last-reconciled.json'), reply)
                # Atomic empty journal removes the action secret only after a
                # matching receipt is persisted. A lost response preserves the
                # old journal and the controller can return the same receipt.
                save_json(attempt_path, {})
                return {'status': 'reconciled', 'phase': reply['phase'], 'releaseId': reply['releaseId']}
            if reply.get('status') in {'current', 'verification_pending', 'recovery_required'}:
                # Never clear an uncertain journal from a status-only response.
                return {'status': reply['status']}
            fields(reply, ['schemaVersion', 'status', 'ticket', 'phase', 'generation', 'releaseId',
                           'manifestSha256', 'reportNumber', 'expiresAt'])
            require(reply['schemaVersion'] == 1 and type(reply['schemaVersion']) is int
                    and reply['status'] == 'assigned' and reply['generation'] == config['generation']
                    and type(reply['generation']) is int and isinstance(reply['ticket'], str)
                    and re.fullmatch(r'[A-Za-z0-9_-]{43}', reply['ticket'])
                    and isinstance(reply['releaseId'], str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', reply['releaseId'])
                    and isinstance(reply['manifestSha256'], str) and re.fullmatch(r'[a-f0-9]{64}', reply['manifestSha256'])
                    and type(reply['reportNumber']) is int and reply['reportNumber'] >= 0
                    and type(reply['expiresAt']) in (int, float) and math.isfinite(reply['expiresAt'])
                    and clock() < reply['expiresAt'] <= clock() + 3601,
                    'maintenance_assignment_invalid')
            if attempt:
                require(all(attempt[k] == reply[k] for k in ('generation', 'releaseId', 'manifestSha256', 'ticket')),
                        'maintenance_assignment_changed')
                pending = attempt.get('pendingReport')
                require((reply['phase'], reply['reportNumber']) == (attempt['phase'], attempt['reportNumber'])
                        or pending is not None and (reply['phase'], reply['reportNumber']) ==
                        (pending['phase'], pending['reportNumber']), 'maintenance_progress_conflict')
            else:
                require(reply['phase'] == 'issued' and reply['reportNumber'] == 0, 'maintenance_progress_conflict')
                attempt = {k: reply[k] for k in ('ticket', 'generation', 'releaseId', 'manifestSha256', 'phase', 'reportNumber')}
                save_json(attempt_path, attempt)

            def report(phase):
                body = attempt.get('pendingReport') or {'reportNumber': attempt['reportNumber'] + 1,
                    'phase': phase, 'manifestSha256': attempt['manifestSha256']}
                require(body['phase'] == phase, 'maintenance_progress_conflict')
                attempt['pendingReport'] = body; save_json(attempt_path, attempt)
                acknowledged = api.call('update-report', attempt['ticket'], body)
                require(acknowledged == {'accepted': True, 'independentlyVerified': False},
                        'maintenance_report_unacknowledged')
                attempt.update(phase=phase, reportNumber=body['reportNumber'])
                attempt.pop('pendingReport'); save_json(attempt_path, attempt)

            if attempt.get('pendingReport'):
                report(attempt['pendingReport']['phase'])
            if attempt['phase'] not in {'issued', 'downloading', 'prepared'}:
                return {'status': 'recovery_required'}
            if attempt['phase'] == 'issued':
                report('downloading')
            delivery = api.call('update-delivery', attempt['ticket'], {})
            require(delivery.get('releaseId') == attempt['releaseId']
                    and delivery.get('manifestSha256') == attempt['manifestSha256'], 'maintenance_assignment_changed')
            watermark_path = plain(state / 'watermark.json')
            watermark = private_json(watermark_path) if watermark_path.exists() else {}
            raw, ring, artifacts, _ = download_release(delivery, config, root / '.release-cache',
                generation=config['generation'], software_root=root, state=watermark,
                session=blob_session, clock=clock, pace=DownloadPacer(),
                renew=lambda: api.call('update-delivery', attempt['ticket'], {}))
            manifest, _ = verify_release(raw, ring, config['trustAnchor'], config['node'],
                                         channel=config['channel'], base=config['base'], state=watermark)
            # Validate complete archive contents and reviewed adapters while the
            # old editor is still running. This never updates software pointers.
            for component in manifest['components']:
                prepare(component, artifacts[component['id']], root, config['node'])
            if attempt['phase'] != 'prepared':
                report('prepared')
            return {'status': 'prepared', 'releaseId': attempt['releaseId'],
                    'generation': config['generation'], 'manifestSha256': attempt['manifestSha256']}
    finally:
        if own_api:
            api.session.close()
