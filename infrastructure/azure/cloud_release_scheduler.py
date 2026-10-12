"""Bounded background preparation; never activates software or wakes a VM."""
import json
import math
import os
from pathlib import Path
import secrets
import time
from uuid import UUID

from cloud_release_contract import fields, require
from cloud_release_guest import prepare_guest, private_json
from cloud_release_installer import locked, plain, save_json

INTERVAL = 30 * 60
MAX_BACKOFF = 6 * 60 * 60
JITTER = 5 * 60
STATUSES = {'prepared', 'current', 'verification_pending', 'recovery_required', 'reconciled'}


def instant(value):
    require(type(value) in (int, float) and math.isfinite(value) and value >= 0,
            'maintenance_schedule_invalid')
    return value


def boot_identity():
    return Path('/proc/sys/kernel/random/boot_id').read_text().strip()


def tick(configuration_path, *, runtime, software_root, release_state,
         preparer=prepare_guest, clock=time.time, jitter=lambda: secrets.randbelow(JITTER + 1),
         boot=boot_identity):
    runtime, root, state = (plain(Path(p)).resolve() for p in (runtime, software_root, release_state))
    require(runtime != root and not runtime.is_relative_to(root) and not root.is_relative_to(runtime)
            and runtime != state and not runtime.is_relative_to(state) and not state.is_relative_to(runtime),
            'maintenance_scope_invalid')
    config = private_json(configuration_path)
    require(type(config.get('generation')) is int and config['generation'] > 0
            and isinstance(config.get('vmId'), str) and str(UUID(config['vmId'])) == config['vmId'],
            'maintenance_configuration_invalid')
    binding = {key: config[key] for key in ('vmId', 'generation')}
    boot_id = boot()
    require(isinstance(boot_id, str) and str(UUID(boot_id)) == boot_id, 'maintenance_boot_invalid')
    runtime.mkdir(mode=0o700, parents=True, exist_ok=True)
    schedule = plain(runtime / 'schedule')
    schedule.mkdir(mode=0o700, exist_ok=True)
    if os.name != 'nt':
        require(os.geteuid() == 0 and all(p.stat().st_uid == 0 and p.stat().st_mode & 0o077 == 0
                for p in (runtime, schedule)), 'maintenance_state_permissions')
    with locked(schedule):
        path = plain(schedule / 'next.json')
        previous = private_json(path) if path.exists() else None
        now = instant(clock())
        failures = 0
        if previous is not None:
            fields(previous, ['schemaVersion', 'binding', 'failures', 'checkedAt', 'nextCheckAt', 'status', 'bootId'])
            require(type(previous['schemaVersion']) is int and previous['schemaVersion'] == 1
                    and previous['binding'] == binding
                    and isinstance(previous['bootId'], str) and str(UUID(previous['bootId'])) == previous['bootId']
                    and type(previous['failures']) is int and 0 <= previous['failures'] <= 16
                    and previous['status'] in STATUSES | {'attempting'}, 'maintenance_schedule_invalid')
            start, end = instant(previous['checkedAt']), instant(previous['nextCheckAt'])
            require(INTERVAL <= end - start <= MAX_BACKOFF + JITTER, 'maintenance_schedule_invalid')
            if now < start:
                return {'status': 'clock_wait'}
            # A normal boot checks again; failure backoff survives reboot so
            # repeated crashes cannot bypass the retry budget.
            new_boot = previous['bootId'] != boot_id and previous['status'] != 'attempting'
            if now < end and not new_boot:
                return {'status': 'scheduled'}
            failures = previous['failures']
        spread = jitter()
        require(type(spread) is int and 0 <= spread <= JITTER, 'maintenance_schedule_invalid')
        failures = min(16, failures + 1)
        # Reserve a retry time durably before provider calls or large downloads.
        # Process termination/OOM therefore cannot create a tight retry loop.
        retry = {'schemaVersion': 1, 'binding': binding, 'failures': failures,
                 'checkedAt': now, 'nextCheckAt': now + min(MAX_BACKOFF, INTERVAL * 2 ** (failures - 1)) + spread,
                 'status': 'attempting', 'bootId': boot_id}
        save_json(path, retry)
        try:
            result = preparer(configuration_path, runtime=runtime, software_root=root, release_state=state, clock=clock)
            require(isinstance(result, dict) and result.get('status') in STATUSES,
                    'maintenance_result_invalid')
        except Exception:
            # Exceptions can contain credentials or signed URLs. Report only a
            # fixed status; preserve the existing attempt journal for recovery.
            return {'status': 'retry_wait'}
        finished = instant(clock())
        require(finished >= now, 'maintenance_clock_changed')
        save_json(path, {'schemaVersion': 1, 'binding': binding, 'failures': 0,
                        'checkedAt': finished, 'nextCheckAt': finished + INTERVAL + spread,
                        'status': result['status'], 'bootId': boot_id})
        return {'status': result['status']}


def main():
    try:
        result = tick('/etc/editorlm-release-maintenance/config.json',
                      runtime='/var/lib/editorlm-release-maintenance', software_root='/opt/editorlm',
                      release_state='/srv/editorlm/.editorlm-system/releases')
    except Exception:
        result = {'status': 'configuration_unavailable'}
    print(json.dumps(result, separators=(',', ':')))


if __name__ == '__main__':
    main()
