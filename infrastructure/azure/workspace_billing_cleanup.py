"""Signed software retention inside the existing new-Azure admission locks.

Observation is read-only with respect to software and user work. Cleanup never
stops a running service: it requires already-closed admission, stopped services
and no user processes, holding the activation and installation runtime locks.
There is no scheduler, network fetch, provider credential or direct user route.
"""
import base64
import hashlib
import json
from contextlib import contextmanager
from pathlib import Path

from cloud_release_contract import parse, require
from cloud_release_installer import assert_cleanup_settled, locked, plain
from cloud_release_retention import history, observe_retention, private_document
from cloud_release_cleanup import cleanup_release, recover_cleanup
from cloud_release_inspection import inspect_identity, inspect_installation
from workspace_billing_install import closed_admission, isolated_health, wake_identity, PERMIT
from workspace_billing_funding import ACTIVATION_ROOT

ROOT=Path('/opt/editorlm')
HOME=Path('/srv/editorlm/user')
STATE=Path('/srv/editorlm/.editorlm-system/releases')
RUNTIME=Path('/root/.editorlm-billing-release')


def checked_expected(expected):
    require(isinstance(expected,dict) and type(expected.get('generation')) is int
        and expected['generation']>0 and 'recovery' not in expected,'retention_guest_expected_invalid')


def current_release(expected,configuration,*,root,state):
    """Read exact immutable installed evidence; never fetch packages on wake."""
    folder=plain(Path(state)/'generations'/str(expected['generation']))
    records=history(folder,Path(root),configuration['trustAnchor'],configuration['node'],'sandbox',configuration['base'])
    descriptor={'releaseId':expected['releaseId'],'trust':expected['trust']}
    matches=[item for item in records if item['descriptor']==descriptor]
    require(len(matches)==1,'retention_guest_history_missing')
    record=parse(private_document(folder/'verified-releases'/matches[0]['receipt']),32*1024*1024)
    return base64.b64decode(record['manifest'],validate=True),base64.b64decode(record['keyring'],validate=True)


def quiet_user_processes(*,proc=Path('/proc')):
    """Read UID metadata only. Any user or unknown process state prevents cleanup."""
    try:
        before={p.name for p in proc.iterdir() if p.name.isascii() and p.name.isdecimal()}
        if len(before)>32768:return False
        for pid in before:
            with (proc/pid/'status').open('rb') as stream:raw=stream.read(65537)
            if len(raw)>65536:return False
            rows=[line.split()[1:] for line in raw.decode('ascii').splitlines() if line.startswith('Uid:')]
            if len(rows)!=1 or len(rows[0])!=4 or not all(v.isdecimal() for v in rows[0]):return False
            if any(int(v)>=1000 for v in rows[0]):return False
        after={p.name for p in proc.iterdir() if p.name.isascii() and p.name.isdecimal()}
        return before==after
    except (OSError,ValueError):return False


@contextmanager
def stopped_barrier(expected,*,runtime,activation,identity,closed,quiet,boot):
    """Use the same activation lock that serializes opening the editor permit."""
    with locked(activation),locked(runtime):
        initial=boot()
        def guard():
            identity(expected)
            require(boot()==initial,'retention_guest_boot_changed')
            require(closed() is False,'retention_guest_admission_open')
            require(quiet() is True,'retention_guest_user_work_present')
            return True
        guard()
        yield guard


def admitted(expected,*,permit,activation,boot):
    claim=parse(private_document(Path(permit)),8192)
    journal=parse(private_document(Path(activation)/'state.json'),16384)
    binding=claim.get('binding') if isinstance(claim,dict) else None
    require(isinstance(binding,dict) and claim.get('releaseId')==expected['releaseId']
        and claim.get('trust')==expected['trust'] and claim.get('bootId')==boot()
        and binding.get('generation')==expected['generation']
        and binding.get('userId')==expected['diskBinding']['userId']
        and binding.get('workspaceId')==expected['diskBinding']['workspaceId']
        and journal.get('phase')=='active' and journal.get('claim')==claim,'retention_guest_activation_changed')
    return claim


def observe_running(expected,configuration,observation_seconds,*,root,home,state,runtime,activation,
                    permit,identity,health,boot):
    checked_expected(expected)
    with locked(activation),locked(runtime):
        identity(expected)
        first=admitted(expected,permit=permit,activation=activation,boot=boot)
        assert_cleanup_settled(Path(state)/'generations'/str(expected['generation']))
        raw,ring=current_release(expected,configuration,root=root,state=state)
        def healthy():
            identity(expected)
            require(admitted(expected,permit=permit,activation=activation,boot=boot)==first,
                    'retention_guest_activation_changed')
            answer=health() is True
            require(admitted(expected,permit=permit,activation=activation,boot=boot)==first,
                    'retention_guest_activation_changed')
            return answer
        result=observe_retention(raw,ring,configuration['trustAnchor'],root=root,home=home,state_dir=state,
            generation=expected['generation'],node=configuration['node'],channel='sandbox',base=configuration['base'],
            observation_seconds=observation_seconds,health=healthy)
        identity(expected)
        require(admitted(expected,permit=permit,activation=activation,boot=boot)==first,'retention_guest_activation_changed')
        selection={k:v for k,v in result.items() if k not in ('observation','references')}
        selection_hash=hashlib.sha256(json.dumps(selection,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        observation_hash=(hashlib.sha256(private_document(Path(state)/'generations'/str(expected['generation'])/
            'retention-observation.json')).hexdigest() if result['status']=='selected' else None)
        return dict(result,bootId=first['bootId'],selectionSha256=selection_hash,observationRecordSha256=observation_hash)


def maintain_stopped(expected,configuration,observation_seconds,*,root,home,state,runtime,activation,
                     identity,closed,quiet,health,boot,recover=False):
    checked_expected(expected);require(type(recover) is bool,'retention_guest_mode_invalid')
    with stopped_barrier(expected,runtime=runtime,activation=activation,
            identity=identity,closed=closed,quiet=quiet,boot=boot) as guard:
        raw,ring=current_release(expected,configuration,root=root,state=state)
        @contextmanager
        def held():
            guard()
            yield guard
            guard()
        action=recover_cleanup if recover else cleanup_release
        options={} if recover else {'observation_seconds':observation_seconds}
        result=action(raw,ring,configuration['trustAnchor'],root=root,home=home,state_dir=state,
            generation=expected['generation'],node=configuration['node'],channel='sandbox',base=configuration['base'],
            activity_barrier=held,health=health,**options)
        inspect_installation(expected,root=root,home=home,state=state)
        guard()
        return result


def guest(payload,action):
    require(set(payload)=={'configuration','expected','delivery','hashes','observationSeconds'},'retention_guest_payload_invalid')
    require(payload['delivery']=={},'retention_guest_payload_invalid')
    expected=payload['expected'];checked_expected(expected)
    seconds=payload['observationSeconds']
    require(type(seconds) is int and 0<seconds<=2147483647,'retention_guest_policy_invalid')
    configuration=dict(payload['configuration'],node='/opt/editorlm/code-server/lib/node')
    paths=dict(root=ROOT,home=HOME,state=STATE,runtime=RUNTIME,activation=ACTIVATION_ROOT,
               identity=inspect_identity,boot=wake_identity)
    if action=='observe':
        from workspace_billing_activation_guest import editor_health
        result=observe_running(expected,configuration,seconds,permit=Path(PERMIT),health=editor_health,**paths)
        details={key:result[key] for key in ('observation','selectionSha256','observationRecordSha256')}
    else:
        require(action in ('cleanup','cleanup_recover'),'retention_guest_mode_invalid')
        result=maintain_stopped(expected,configuration,seconds,closed=closed_admission,
            quiet=quiet_user_processes,health=lambda:isolated_health(None),recover=action=='cleanup_recover',**paths)
        details={key:result[key] for key in ('phase','directoriesRemoved','receipt') if key in result}
    receipt={key:expected[key] for key in ('nonce','generation','vmId','releaseId')}
    receipt.update(manifestSha256=expected['trust']['manifestSha256'],bootId=wake_identity(),
                   action=action,admissionGranted=False,details=details)
    return receipt


def observe_guest(payload):return guest(payload,'observe')
def cleanup_guest(payload):return guest(payload,'cleanup')
def cleanup_recover_guest(payload):return guest(payload,'cleanup_recover')
