"""Root-owned funding metadata for an already activated credit workspace.

This file never stops services, kills work or changes the ledger. Consumers
may use the published grant to refuse NEW work; existing work must drain.
"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import time
from uuid import UUID

ROOT = Path('/run/editorlm-funding')
ACTIVATION_ROOT = Path('/root/.editorlm-billing-activation')
MAX_SAFE = 9007199254740991


def require(value):
    if not value: raise ValueError('workspace_funding_invalid')


def number(value):
    require(type(value) is int and 0 <= value <= MAX_SAFE)
    return value


def identifier(value):
    require(isinstance(value,str) and str(UUID(value))==value)
    return value


def grant(value):
    require(isinstance(value,dict) and set(value)=={'schemaVersion','sequence','binding',
        'observedAtUs','coveredUntilUs','graceUntilUs','drain','reason'} and type(value['schemaVersion']) is int
        and value['schemaVersion']==1 and type(value['drain']) is bool)
    require(number(value['sequence'])>0)
    require(value['reason'] in (None,'funding_denied','account_service_unavailable')
        and value['drain']==(value['reason'] is not None))
    binding=value['binding']
    require(isinstance(binding,dict) and set(binding)=={'deploymentId','userId','workspaceId',
        'instanceId','generation','activationId','cycleId','bootId'})
    for key in ('userId','workspaceId','instanceId','activationId','cycleId','bootId'): identifier(binding[key])
    require(isinstance(binding['deploymentId'],str) and binding['deploymentId'].startswith('credits-new-azure:')
        and len(binding['deploymentId'])<=512 and number(binding['generation'])>0)
    observed=number(value['observedAtUs']); covered=number(value['coveredUntilUs']); end=number(value['graceUntilUs'])
    require(0<covered<=end and (value['drain'] or observed<end))
    return value


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def activation_funding(activation, boot_id):
    """Bind a durable controller seed to the boot observed by root itself."""
    seed=activation['funding']
    require(isinstance(seed,dict) and set(seed)=={'sequence','deploymentId','observedAtUs','coveredUntilUs','graceUntilUs'})
    require(number(seed['observedAtUs'])<number(seed['coveredUntilUs']))
    binding={key:activation['binding'][key] for key in ('userId','workspaceId','instanceId','generation')}
    binding.update(deploymentId=seed['deploymentId'],activationId=activation['activationId'],
        cycleId=activation['cycleId'],bootId=identifier(boot_id))
    return grant({'schemaVersion':1,'sequence':seed['sequence'],'binding':binding,
        'observedAtUs':seed['observedAtUs'],'coveredUntilUs':seed['coveredUntilUs'],
        'graceUntilUs':seed['graceUntilUs'],'drain':False,'reason':None})


def activation_denial(payload, boot_id):
    require(isinstance(payload,dict) and set(payload)=={'activation','revocation'})
    request=payload['revocation']
    require(isinstance(request,dict) and set(request)=={'sequence','observedAtUs','reason'}
        and request['reason'] in ('funding_denied','account_service_unavailable'))
    value=activation_funding(payload['activation'],boot_id)
    require(number(request['sequence'])>value['sequence'] and number(request['observedAtUs'])>=value['observedAtUs'])
    return grant(dict(value,sequence=request['sequence'],observedAtUs=request['observedAtUs'],drain=True,reason=request['reason']))


def decision(value, now_us):
    """Read-only, never lengthens paid coverage or the persisted grace end."""
    grant(value); number(now_us)
    if now_us < value['observedAtUs']: return 'unknown'
    if value['drain']: return 'draining'
    if now_us < value['coveredUntilUs']: return 'funded'
    if now_us < value['graceUntilUs']: return 'grace'
    return 'draining'


def protected(path, *, directory=False):
    path=Path(path)
    for item in (path,*path.parents):
        info=item.lstat()
        require(info.st_uid==0 and info.st_mode & 0o022==0)
        require(stat.S_ISDIR(info.st_mode) if directory or item!=path else stat.S_ISREG(info.st_mode))
    if not directory: require(path.stat().st_nlink==1)
    return path


def read_json(path):
    path=protected(path)
    descriptor=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        info=os.fstat(descriptor)
        require(stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_mode & 0o022==0
            and info.st_nlink==1 and info.st_size<=8192)
        with os.fdopen(descriptor,'rb',closefd=False) as stream: data=stream.read(8193)
        require(len(data)<=8192)
        return json.loads(data)
    finally: os.close(descriptor)


def atomic(path, value):
    protected(path.parent,directory=True)
    if path.exists() or path.is_symlink(): protected(path)
    temporary=None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent,prefix='.funding-',delete=False) as stream:
            temporary=Path(stream.name)
            stream.write(json.dumps(value,sort_keys=True,separators=(',',':')).encode())
            stream.flush(); os.fsync(stream.fileno())
        temporary.chmod(0o644)
        os.replace(temporary,path); temporary=None
        fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY)
        try: os.fsync(fd)
        finally: os.close(fd)
    finally:
        if temporary is not None: temporary.unlink()


@contextmanager
def locked(root):
    import fcntl
    protected(root.parent,directory=True)
    try: root.mkdir(mode=0o755)
    except FileExistsError: pass
    protected(root,directory=True)
    # Guard services use umask 077; native readers need traversal, not write.
    root.chmod(0o755)
    fd=os.open(root/'update.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        info=os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode & 0o077==0)
        fcntl.flock(fd,fcntl.LOCK_EX)
        yield fd
    finally: os.close(fd)


def publish(value, *, permit, deployment_id, boot_id, previous, now_us, save):
    """Pure trusted composition seam, exercised with real controller grants.

    The production entry reads permit/config/boot itself; none is owner input.
    Equal replay re-fsyncs the same file but cannot extend any deadline.
    """
    grant(value); number(now_us)
    binding=value['binding']; installed=permit['binding']
    require(binding['deploymentId']==deployment_id and binding['bootId']==boot_id==permit['bootId']
        and all(binding[key]==installed[key] for key in ('userId','workspaceId','instanceId','generation'))
        and all(binding[key]==permit[key] for key in ('activationId','cycleId')))
    require(value['observedAtUs']<=now_us)
    if previous is not None:
        grant(previous)
        # /run is cleared on reboot. Rebinding a running boot is never a retry.
        require(previous['binding']==binding and value['sequence']>=previous['sequence'])
        if value['sequence']==previous['sequence']: require(value==previous)
        else:
            require(value['observedAtUs']>=previous['observedAtUs'])
            require(not previous['drain'] or value['drain'])
    save(value)
    return {'schemaVersion':1,'sequence':value['sequence'],'grantHash':digest(value),
        'bootId':boot_id,'state':decision(value,now_us)}


def _publish_guest(value, claim):
    require(os.name=='posix' and os.geteuid()==0)
    grant(value)
    with locked(ROOT):
        permit=claim()
        bridge=read_json('/etc/editorlm/account-bridge.json')
        require(bridge['userId']==value['binding']['userId'])
        boot=Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip(); identifier(boot)
        path=ROOT/'state.json'
        previous=read_json(path) if path.exists() or path.is_symlink() else None
        return publish(value,permit=permit,deployment_id=bridge['deploymentId'],boot_id=boot,
            previous=previous,now_us=time.time_ns()//1000,save=lambda v:atomic(path,v))


def guest_state(deployment_id):
    """Root-local funding decision bound to this boot and admitted workspace.

    Unknown or missing evidence is an error, never permission to stop. This
    reads only protected metadata; it neither renews nor publishes a grant.
    """
    require(os.name=='posix' and os.geteuid()==0)
    value=grant(read_json(ROOT/'state.json'))
    try: permit=read_json('/run/editorlm-admission/permit')
    except FileNotFoundError:
        # Lost initial funding publication may leave no start permit. A
        # delivered denial and the matching prepared claim still bind the
        # guard; independent process/work checks remain mandatory for a stop.
        journal=read_json(ACTIVATION_ROOT/'state.json')
        require(value['drain'] is True and journal['phase']=='prepared')
        permit=journal['claim']
    bridge=read_json('/etc/editorlm/account-bridge.json')
    binding=value['binding']; installed=permit['binding']
    boot=Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip(); identifier(boot)
    require(binding['deploymentId']==deployment_id==bridge['deploymentId']
        and binding['userId']==bridge['userId'] and binding['bootId']==boot==permit['bootId']
        and all(binding[key]==installed[key] for key in ('userId','workspaceId','instanceId','generation'))
        and all(binding[key]==permit[key] for key in ('activationId','cycleId')))
    return decision(value,time.time_ns()//1000)


def publish_guest(value):
    return _publish_guest(value,lambda:read_json('/run/editorlm-admission/permit'))


def publish_activation_funding(value):
    # Activation persisted this root-owned claim after checking signed software
    # and physical ownership, before publishing the systemd start permit.
    def claim():
        journal=read_json(ACTIVATION_ROOT/'state.json')
        require(journal['phase'] in ('prepared','editor','admitting','active'))
        return journal['claim']
    return _publish_guest(value,claim)


def deny_activation(payload, *, runtime, boot, publish):
    """Trusted local composition seam; callbacks are never controller input.

    Activation holds this same OS lock across grant publication and service
    starts. A busy activation remains uncertain; denial must be retried after
    it exits, never acknowledged between its funding check and a late start.
    Lock order matches activation: activation journal, then funding journal.
    """
    from cloud_release_installer import locked
    with locked(Path(runtime)):
        return publish(activation_denial(payload,boot()))


def publish_activation_denial(payload):
    # A lost activation response does not reveal its boot to the controller.
    # Root supplies that one field from the current boot; the durable claim
    # still must match every owner/instance/activation field of the request.
    return deny_activation(payload,runtime=ACTIVATION_ROOT,
        boot=lambda:Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip(),
        publish=publish_activation_funding)
