"""Bounded, read-only prepared-release metadata check in a private process."""
import base64
from copy import deepcopy
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from types import SimpleNamespace

from cloud_release_contract import parse, require, verify_failure_recovery

METADATA_SECONDS = 15
MAX_RESULT = 96 * 1024 * 1024


def check(request, *, storage=None):
    """Verify both releases and recovery authority; never read/write account state."""
    if isinstance(request, dict) and request.get('mode') == 'replacement':
        return check_replacement(request, storage=storage)
    from workspace_billing_release import BillingRelease
    from workspace_release_storage import ReleaseStorage
    require(isinstance(request, dict) and set(request) == {
        'configuration', 'assignment', 'floor', 'previous', 'previousTrust', 'recovery', 'target'},
        'update_metadata_request_invalid')
    control = SimpleNamespace(configuration={'deploymentTarget': 'dedicated-test'})
    owned = storage is None
    storage = ReleaseStorage() if owned else storage
    try:
        releases = BillingRelease(control, request['configuration'], storage=storage)
        previous = releases._checked(request['previous']['pointer'], request['previousTrust'])
        require(request['previous'] == {'schemaVersion': 1, 'pointer': previous['pointer'], 'trust': previous['trust']},
                'update_assignment_invalid')
        config = request['configuration']
        if request['recovery'] is not None:
            failed = releases._checked(request['assignment']['pointer'], request['floor'])
            require(request['assignment'] == {'schemaVersion': 1, 'pointer': failed['pointer'], 'trust': failed['trust']},
                    'update_assignment_invalid')
            _, recovery = verify_failure_recovery(failed['manifest'], failed['keyring'], previous['manifest'],
                previous['keyring'], config['trustAnchor'], config['node'], channel='sandbox', base=config['base'],
                failed_state=request['floor'], previous_state=previous['trust'])
            require(recovery == request['recovery'], 'release_recovery_invalid')
            previous['recovery'] = recovery
        else:
            require(request['previous'] == request['assignment'] and previous['trust'] == request['floor'],
                    'release_recovery_invalid')
        selected = releases._checked(request['target'], request['floor'])
        require(selected['trust']['highestSequence'] > request['floor']['highestSequence'], 'update_candidate_not_new')
        _, proof = verify_failure_recovery(selected['manifest'], selected['keyring'], previous['manifest'],
            previous['keyring'], config['trustAnchor'], config['node'], channel='sandbox', base=config['base'],
            failed_state=selected['trust'], previous_state=previous['trust'])
        return previous, selected, proof
    finally:
        if owned: storage.close()


def check_replacement(request, *, storage=None):
    """Check the signed target/channel inside the same total metadata deadline."""
    from workspace_billing_release import BillingRelease
    from workspace_release_storage import ReleaseStorage
    require(set(request) == {'mode', 'configuration', 'floor', 'target'}
            and request['mode'] == 'replacement', 'update_metadata_request_invalid')
    control = SimpleNamespace(configuration={'deploymentTarget': 'dedicated-test'})
    owned = storage is None
    storage = ReleaseStorage() if owned else storage
    try:
        releases = BillingRelease(control, request['configuration'], storage=storage)
        pointer = request['target']
        if pointer is None: pointer = parse(storage.read('channels/sandbox.json'))
        selected = releases._checked(pointer, request['floor'])
        # The existing private worker protocol transports signed bytes. No
        # previous-software rollback grant is invented for a new machine.
        return selected, deepcopy(selected), {'mode': 'replace-compute'}
    finally:
        if owned: storage.close()


def _encode(result):
    previous, selected, proof = deepcopy(result)
    for item in (previous, selected):
        for key in ('manifest', 'keyring'): item[key] = base64.b64encode(item[key]).decode('ascii')
    return json.dumps([previous, selected, proof], separators=(',', ':')).encode('utf-8')


def _decode(raw):
    result = parse(raw, MAX_RESULT)
    require(isinstance(result, list) and len(result) == 3, 'update_metadata_response_invalid')
    for item in result[:2]:
        require(isinstance(item, dict) and {'configuration', 'manifest', 'keyring', 'checked', 'trust', 'pointer'} <= set(item)
                and set(item) <= {'configuration', 'manifest', 'keyring', 'checked', 'trust', 'pointer', 'recovery'},
                'update_metadata_response_invalid')
        for key in ('manifest', 'keyring'): item[key] = base64.b64decode(item[key], validate=True)
    require(isinstance(result[2], dict), 'update_metadata_response_invalid')
    return tuple(result)


def _run(command, payload, seconds):
    """A private process group includes signature-verifier children on Linux."""
    deadline = time.monotonic() + seconds
    process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               start_new_session=os.name == 'posix')
    try:
        output, _ = process.communicate(payload, timeout=max(0, deadline - time.monotonic()))
        require(time.monotonic() < deadline, 'update_metadata_timeout')
        require(process.returncode == 0, 'update_metadata_unavailable')
        require(len(output) <= MAX_RESULT, 'update_metadata_response_invalid')
        return output
    except subprocess.TimeoutExpired:
        raise TimeoutError('update_metadata_timeout') from None
    finally:
        # Also clean a verifier left behind by a failed metadata worker. These
        # are only this private session's children, never controller processes.
        if os.name == 'posix':
            try: os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError: pass
        elif process.poll() is None:
            process.kill()
        process.communicate()


def bounded_check(request):
    payload = json.dumps(request, separators=(',', ':')).encode('utf-8')
    require(len(payload) <= 1024 * 1024, 'update_metadata_request_invalid')
    command = [sys.executable, '-E', '-s', str(Path(__file__).resolve())]
    result = _decode(_run(command, payload, METADATA_SECONDS))
    require(all(item['configuration'] == request['configuration'] for item in result[:2]),
            'update_metadata_response_invalid')
    return result


def bounded_replacement(configuration, floor, pointer=None):
    previous, selected, proof = bounded_check(dict(mode='replacement', configuration=configuration,
                                                  floor=floor, target=pointer))
    require(previous == selected and proof == {'mode': 'replace-compute'}, 'update_metadata_response_invalid')
    return selected


if __name__ == '__main__':
    try:
        request = parse(sys.stdin.buffer.read(1024 * 1024 + 1), 1024 * 1024)
        result = _encode(check(request))
        require(len(result) <= MAX_RESULT, 'update_metadata_response_invalid')
        sys.stdout.buffer.write(result)
    except Exception:
        sys.exit(1)
