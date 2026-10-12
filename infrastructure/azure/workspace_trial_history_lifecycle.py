"""Install/start the root metadata monitor before billing admission opens.

Only protected disk origin may establish initial coverage. Missing origin or
an unexplained monitor restart is preserved as incomplete history.
"""
import json
import os
from pathlib import Path
import subprocess
import stat
import tempfile
import time

from workspace_trial_history import require, checked_receipt, receipt, identifier
from workspace_trial_history_guest import protected, fsync_folder, Journal
from workspace_trial_history_service import RUNTIME, CONFIG, request, checked_disk, quiescent

ORIGIN=Path('/srv/editorlm/.editorlm-system/trial-history-origin.json')
UNIT=Path('/etc/systemd/system/editorlm-trial-history.service')
UNIT_BODY='''[Unit]
Description=EditorLM trial activity metadata
After=local-fs.target
Before=editorlm-editor.service editorlm-agent.service

[Service]
Type=simple
User=root
UMask=0077
ExecStart=/usr/bin/python3 -I -B -c "import sys; sys.path.insert(0, '/opt/editorlm/provision'); from workspace_trial_history_service import run; run()"
Restart=on-failure
RestartSec=2
NoNewPrivileges=true
'''


def save_private(path, body):
    """Exact, replayable private files; a different existing binding is an error."""
    path=Path(path); protected(path.parent,directory=True)
    require(not path.is_symlink())
    if path.exists():
        protected(path); require(path.read_bytes()==body)
    else:
        temporary=None
        try:
            with tempfile.NamedTemporaryFile(mode='wb',dir=path.parent,prefix='.history-',delete=False) as output:
                temporary=output.name; os.fchmod(output.fileno(),0o600)
                output.write(body); output.flush(); os.fsync(output.fileno())
            os.replace(temporary,path); temporary=None
        finally:
            if temporary is not None: os.unlink(temporary)
    descriptor=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)
    fsync_folder(path.parent)


def prepare(binding, boot, *, continuity=None, runtime=RUNTIME, origin_path=ORIGIN,
            unit_path=UNIT, inspect_disk=checked_disk, invoke=subprocess.run,
            call=request, clock=time.monotonic, sleep=time.sleep):
    """Trusted composition API; callbacks/paths are never supplied by an owner."""
    binding=inspect_disk(binding)
    if continuity is not None: checked_receipt(continuity,binding)
    runtime=Path(runtime); protected(runtime.parent,directory=True)
    require(not runtime.is_symlink())
    runtime.mkdir(mode=0o700,exist_ok=True); protected(runtime,directory=True,private=True)
    fsync_folder(runtime.parent)
    origin=None; origin_path=Path(origin_path)
    require(not origin_path.is_symlink())
    if origin_path.exists():
        origin=json.loads(protected(origin_path).read_bytes()); require(origin==binding)
    config=dict(schemaVersion=1,diskBinding=binding,origin=origin,continuity=continuity)
    save_private(runtime/CONFIG.name,json.dumps(config,sort_keys=True,separators=(',',':')).encode())
    save_private(unit_path,UNIT_BODY.encode())
    for command in (['systemctl','daemon-reload'],['systemctl','start','editorlm-trial-history.service']):
        result=invoke(command,capture_output=True,timeout=15); require(result.returncode==0)
    deadline=clock()+15
    while True:
        try:
            value=checked_receipt(call('resume',timeout=2),binding)
            require(value['bootId']==boot and value['phase']=='watching')
            return value
        except (OSError,ValueError):
            require(clock()<deadline)
            sleep(0.1)


def ensure_runtime_dependency(*, folder=Path('/opt/editorlm/provision'), source=None):
    """Add the omitted controller error module without replacing bootstrap bytes.

    Source is the protected controller-delivered module beside this helper;
    neither the browser nor a workspace user can select it. Existing bytes must
    match exactly. New overlays already contain it and need no file write.
    """
    require(os.name=='posix' and os.geteuid()==0)
    folder=Path(folder)
    for parent in (folder,*folder.parents):
        info=parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid==0 and info.st_mode&0o022==0)
    origin=Path(source) if source is not None else Path(__file__).with_name('workspace_http.py')
    info=origin.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1
            and info.st_mode&0o022==0 and 0<info.st_size<=16384)
    body=origin.read_bytes();destination=folder/'workspace_http.py'
    if destination.exists() or destination.is_symlink():
        info=destination.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1
                and info.st_mode&0o022==0 and info.st_size==len(body) and destination.read_bytes()==body)
    else:
        save_private(destination,body)
    return destination


def before_admission(binding,boot,*,continuity=None):
    require(os.name=='posix' and os.geteuid()==0)
    ensure_runtime_dependency()
    return prepare(binding,boot,continuity=continuity)


def suspend(binding,boot,seal,*,inspect_disk=checked_disk,quiet=quiescent,
            call=request,invoke=subprocess.run,journal=None,current_boot=None):
    """Capture after committed freeze, then stop the monitor before deallocation.

    An inactive monitor alone proves nothing: recovery still needs this boot,
    this exact stop ticket, a matching durable seal and frozen user services.
    Failure is an unavailable history receipt, never permission to clear a gap.
    """
    binding=inspect_disk(binding);identifier(boot)
    actual=(current_boot or (lambda:Path('/proc/sys/kernel/random/boot_id').read_text().strip()))()
    require(actual==boot and isinstance(seal,str) and len(seal)==64
        and all(c in '0123456789abcdef' for c in seal))
    require(quiet() is True)
    def active():
        value=invoke(['systemctl','show','-p','ActiveState','--value','editorlm-trial-history.service'],
            capture_output=True,text=True,timeout=5)
        require(value.returncode==0 and value.stdout.strip() in {'active','inactive'})
        return value.stdout.strip()=='active'
    expected=None
    if active():
        expected=checked_receipt(call('seal',seal=seal),binding)
        require(expected['bootId']==boot and expected['phase']=='sealed' and expected['sealedFor']==seal)
        result=invoke(['systemctl','stop','editorlm-trial-history.service'],capture_output=True,timeout=20)
        require(result.returncode==0)
    require(not active() and quiet() is True)
    value=receipt((journal or Journal(binding)).read())
    checked_receipt(value,binding)
    require(value['bootId']==boot and value['phase']=='sealed' and value['sealedFor']==seal
        and (expected is None or value==expected) and quiet() is True)
    return value
