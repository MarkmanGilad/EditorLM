"""Root-owned consent for one bounded owner-requested save/stop attempt.

This metadata never grants funds, stops processes or deallocates compute.
Consumers must still verify work, save, disconnect and use the idle ticket.
"""
from pathlib import Path
import os
import re
import time

from workspace_billing_funding import atomic, grant, identifier, locked, number, protected, read_json, require

ROOT = Path('/run/editorlm-owner-stop')
FUNDING = Path('/run/editorlm-funding/state.json')
BOOT = Path('/proc/sys/kernel/random/boot_id')
MAX_AGE_US = 300_000_000  # Existing technical idle-ticket lifetime.


def binding(record, deployment):
    activation = record['billingActivation']
    expected = dict(userId=record['userId'], workspaceId=record['workspaceId'],
                    instanceId=record['billingCompute']['instanceId'], generation=record['generation'])
    require(isinstance(activation['binding'],dict)
            and all(activation['binding'].get(key)==value for key,value in expected.items())
            and activation['cycleId'] == record['billing']['cycle_id'])
    return dict(expected, deploymentId=deployment, activationId=activation['activationId'],
                cycleId=activation['cycleId'], bootId=activation['evidence']['bootId'])


def permit(value):
    require(isinstance(value, dict) and set(value) == {'schemaVersion', 'requestId', 'binding', 'issuedAtUs', 'expiresAtUs'}
            and type(value['schemaVersion']) is int and value['schemaVersion'] == 1
            and isinstance(value['requestId'], str) and re.fullmatch(r'[a-f0-9]{64}', value['requestId']))
    binding = value['binding']
    require(isinstance(binding, dict) and set(binding) == {'deploymentId', 'userId', 'workspaceId',
            'instanceId', 'generation', 'activationId', 'cycleId', 'bootId'})
    for key in ('userId', 'workspaceId', 'instanceId', 'activationId', 'cycleId', 'bootId'): identifier(binding[key])
    require(isinstance(binding['deploymentId'], str) and binding['deploymentId'].startswith('credits-new-azure:')
            and len(binding['deploymentId']) <= 512 and number(binding['generation']) > 0)
    require(0 < number(value['expiresAtUs']) - number(value['issuedAtUs']) <= MAX_AGE_US)
    return value


def checked(value, funding, deployment, boot, now_us):
    permit(value); grant(funding); number(now_us)
    require(value['binding'] == funding['binding'] and value['binding']['deploymentId'] == deployment
            and value['binding']['bootId'] == boot and value['issuedAtUs'] <= now_us < value['expiresAtUs'])
    return value


def publish(value, *, funding, deployment, boot, now_us, previous, save):
    """Trusted root composition seam. A replay never extends consent."""
    checked(value, funding, deployment, boot, now_us)
    if previous is not None:
        permit(previous)
        if previous['requestId'] == value['requestId']: require(previous == value)
        else: require(previous['expiresAtUs'] <= now_us)
    save(value)
    return value


def publish_guest(value):
    from workspace_billing_funding import guest_state
    require(os.name == 'posix' and os.geteuid() == 0)
    permit(value)
    deployment = value['binding']['deploymentId']
    # Also check the protected admission claim, service identity and boot.
    require(guest_state(deployment) in ('funded', 'grace', 'draining'))
    with locked(ROOT):
        path = ROOT / 'permit.json'
        previous = read_json(path) if path.exists() or path.is_symlink() else None
        return publish(value, funding=read_json(FUNDING), deployment=deployment,
                       boot=BOOT.read_text(encoding='ascii').strip(), now_us=time.time_ns() // 1000,
                       previous=previous, save=lambda v: atomic(path, v))


def revoke_guest(request_id):
    require(os.name == 'posix' and os.geteuid() == 0 and isinstance(request_id, str)
            and re.fullmatch(r'[a-f0-9]{64}', request_id))
    with locked(ROOT):
        path = ROOT / 'permit.json'
        if not path.exists() and not path.is_symlink(): return
        value = permit(read_json(path))
        if value['requestId'] == request_id: protected(path).unlink()


def reader(deployment, request_id, *, read=read_json, boot=lambda: BOOT.read_text(encoding='ascii').strip(),
           wall=lambda: time.time_ns() // 1000, mono=lambda: time.monotonic_ns() // 1000):
    """Root-local read, pinned to the first consent body and monotonic age."""
    prior_mono = effective = first = None
    def current():
        nonlocal prior_mono, effective, first
        try:
            now = number(wall()); clock = number(mono())
            require(prior_mono is None or clock >= prior_mono)
            effective = now if prior_mono is None else max(now, effective + clock - prior_mono)
            prior_mono = clock
            value = checked(read(ROOT / 'permit.json'), read(FUNDING), deployment, boot(), effective)
            require(value['requestId'] == request_id and (first is None or value == first))
            # Keep a detached snapshot even for in-process test/read adapters.
            import copy
            first = copy.deepcopy(value)
            return True
        except Exception: return False
    return current
