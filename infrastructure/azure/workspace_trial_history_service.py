"""Local root-only history daemon; no network providers, accounts or documents.

Installation/admission and controller publication must use the matching
lifecycle integration. This module does not install or start itself on import.
"""
import json
import os
from pathlib import Path
import select
import signal
import socket
import stat
import subprocess
from uuid import uuid4

from workspace_rebuild import disk_binding
from workspace_trial_history import require, checked_receipt
from workspace_trial_history_guest import Journal, Watcher, Collector, protected

RUNTIME=Path('/run/editorlm-trial-history')
CONFIG=RUNTIME/'config.json'
ENDPOINT=RUNTIME/'control.sock'


def quiescent():
    for unit in ('editorlm-editor.service','editorlm-agent.service'):
        result=subprocess.run(['systemctl','show','-p','FreezerState','--value',unit],
            capture_output=True,text=True,timeout=5)
        if result.returncode!=0 or result.stdout.strip()!='frozen': return False
    return True


def checked_disk(value):
    require(os.name=='posix' and os.geteuid()==0)
    binding=disk_binding(value,restore=True); require(value==binding)
    saved=json.loads(protected(Path('/srv/editorlm/.editorlm-system/disk-binding.json')).read_bytes())
    require(saved==binding)
    fields={field:subprocess.check_output(['findmnt','-n','-o',field,'--target','/srv/editorlm'],text=True,timeout=5).strip()
            for field in ('UUID','FSTYPE','SOURCE')}
    require(fields['UUID']==binding['filesystemUuid'] and fields['FSTYPE']=='ext4'
        and os.path.realpath(fields['SOURCE'])==os.path.realpath('/dev/disk/azure/scsi1/lun0'))
    return binding


def configuration():
    require(os.name=='posix' and os.geteuid()==0)
    value=json.loads(protected(CONFIG).read_bytes())
    require(isinstance(value,dict) and set(value)=={'schemaVersion','diskBinding','origin','continuity'}
        and type(value['schemaVersion']) is int and value['schemaVersion']==1)
    binding=checked_disk(value['diskBinding'])
    require(value['origin'] is None or value['origin']==binding)
    if value['continuity'] is not None: checked_receipt(value['continuity'],binding)
    return value


def dispatch(collector,body):
    require(isinstance(body,dict) and type(body.get('schemaVersion')) is int and body['schemaVersion']==1
        and isinstance(body.get('operation'),str) and body['operation'] in {'snapshot','seal','resume'})
    op=body['operation']
    require(set(body)==({'schemaVersion','operation','seal'} if op=='seal' else {'schemaVersion','operation'}))
    if op=='seal': return collector.seal(body['seal'])
    if op=='resume': return collector.resume()
    return collector.snapshot()


def read_message(connection,limit):
    raw=bytearray()
    while b'\n' not in raw:
        chunk=connection.recv(min(4096,limit+1-len(raw)))
        require(bool(chunk)); raw.extend(chunk); require(len(raw)<=limit)
    require(raw.count(b'\n')==1 and raw.endswith(b'\n'))
    def unique(pairs):
        value={}
        for key,item in pairs:
            require(key not in value); value[key]=item
        return value
    return json.loads(raw,object_pairs_hook=unique)


def request(operation, *, seal=None, timeout=45):
    require(os.name=='posix' and os.geteuid()==0)
    protected(RUNTIME,directory=True)
    require(RUNTIME.stat().st_mode&0o077==0)
    info=ENDPOINT.lstat()
    require(stat.S_ISSOCK(info.st_mode) and info.st_uid==0 and info.st_mode&0o077==0)
    body=dict(schemaVersion=1,operation=operation)
    if seal is not None: body['seal']=seal
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as connection:
        connection.settimeout(timeout);connection.connect(str(ENDPOINT))
        connection.sendall(json.dumps(body,separators=(',',':')).encode()+b'\n')
        value=read_message(connection,16384)
    require(isinstance(value,dict) and 'error' not in value)
    return value


def run():
    import fcntl
    config=configuration()
    require(RUNTIME.stat().st_mode&0o077==0)
    lease=os.open(RUNTIME/'monitor.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
    watcher=listener=collector=None
    try:
        protected(RUNTIME/'monitor.lock')
        fcntl.flock(lease,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if ENDPOINT.exists() or ENDPOINT.is_symlink():
            info=ENDPOINT.lstat();require(stat.S_ISSOCK(info.st_mode) and info.st_uid==0)
            ENDPOINT.unlink() # Only a proven inactive root socket, under the process lease.
        journal=Journal(config['diskBinding']); watcher=Watcher()
        boot=Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip()
        collector=Collector(journal,watcher,boot,str(uuid4()),origin=config['origin'],
            continuity=config['continuity'],quiescent=quiescent)
        listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        listener.bind(str(ENDPOINT)); ENDPOINT.chmod(0o600); listener.listen(4)
        stopping=False
        def stop(*args):
            nonlocal stopping
            stopping=True
        signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
        while not stopping:
            readable,_,_=select.select([listener,watcher.fd],[],[],5)
            if watcher.fd in readable: collector.drain()
            if listener in readable:
                connection,_=listener.accept()
                with connection:
                    connection.settimeout(5)
                    try: value=dispatch(collector,read_message(connection,1024))
                    except Exception: value={'error':'trial_history_unavailable'}
                    connection.sendall(json.dumps(value,separators=(',',':')).encode()+b'\n')
    finally:
        try:
            if collector is not None:
                # Normal exit is not a clean stop unless the exact user processes
                # remain frozen. SIGKILL is detected by the next journal begin.
                try:
                    value=collector.snapshot()
                    if value['phase']!='sealed':collector.journal.gap()
                except Exception:collector.journal.gap()
        finally:
            if listener is not None:listener.close()
            if watcher is not None:watcher.close()
            os.close(lease)


if __name__=='__main__':
    os.umask(0o077)
    run()
