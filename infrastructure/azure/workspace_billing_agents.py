"""Root-local attribution of native agent metadata to an exact Linux process.

Attribution is a prerequisite, not a freeze permit. No signal, provider call,
process exemption, document read or arbitrary descriptor path is accepted here.
"""
from pathlib import Path
import re
import stat

from workspace_billing_editor import process_identity, require


CLAUDE = Path('/opt/editorlm/extensions/anthropic.claude-code-2.1.292/resources/native-binary/claude')
CODEX = Path('/opt/editorlm/extensions/openai.chatgpt-26.1002.51308/bin/linux-x86_64/codex')
NODE = Path('/opt/editorlm/code-server/lib/node')
GROUP = '0::/system.slice/editorlm-editor.service'


def protected_executable(path):
    """The managed install is root-owned, with no user-writable ancestor."""
    for item in (path,*path.parents):
        value=item.lstat()
        require(not stat.S_ISLNK(value.st_mode) and value.st_uid==0 and value.st_mode & 0o022==0)
        require(stat.S_ISREG(value.st_mode) if item==path else stat.S_ISDIR(value.st_mode))
    value=path.stat()
    require(value.st_nlink==1 and value.st_mode & 0o111!=0)
    return value.st_dev,value.st_ino


def status(proc, pid, uid):
    raw=(proc/str(pid)/'status').read_text()
    require(len(raw)<=65536)
    fields={}
    for line in raw.splitlines():
        key,separator,value=line.partition(':')
        if not separator: continue
        require(key not in fields)
        fields[key]=value.split()
    require(fields.get('Uid')==[str(uid)]*4 and fields.get('TracerPid')==['0']
        and fields.get('NSpid')==[str(pid)] and len(fields.get('State',[]))>=1 and fields['State'][0] in {'R','S'}
        and len(fields.get('PPid',[]))==1 and fields['PPid'][0].isdigit()
        and len(fields.get('CapEff',[]))==1 and int(fields['CapEff'][0],16)==0)
    require((proc/str(pid)/'cgroup').read_text().splitlines()==[GROUP])
    return int(fields['PPid'][0])


def executable(proc, pid, expected):
    link=proc/str(pid)/'exe'
    require(link.resolve(strict=True)==expected)
    identity=protected_executable(expected)
    actual=link.stat()
    require(stat.S_ISREG(actual.st_mode) and (actual.st_dev,actual.st_ino)==identity)
    return identity


def attribute_process(process, host, host_start, uid, *, proc=Path('/proc')):
    require(type(host) is int and host>1 and type(uid) is int and uid>=1000)
    require(isinstance(process,dict) and set(process)=={'pid','start','provider','version'}
        and type(process['pid']) is int and 1<process['pid']<=2147483647
        and isinstance(process['start'],str) and re.fullmatch(r'[0-9]{1,32}',process['start']))
    pid=process['pid']; start=process['start']
    require(pid!=host and type(process['provider']) is str and type(process['version']) is str
        and (process['provider'],process['version']) in {('claude','2.1.292'),('codex','26.1002.51308')})
    expected=CLAUDE if process['provider']=='claude' else CODEX
    require(process_identity(proc,host)==host_start and process_identity(proc,pid)==start)
    host_parent=status(proc,host,uid)
    require(status(proc,pid,uid)==host)
    host_exe=executable(proc,host,NODE)
    agent_exe=executable(proc,pid,expected)
    # Recheck after filesystem and executable lookups. PID reuse, reparenting,
    # a changed namespace/UID/group or a replaced binary invalidates the proof.
    require(process_identity(proc,host)==host_start and process_identity(proc,pid)==start
        and status(proc,host,uid)==host_parent and status(proc,pid,uid)==host
        and executable(proc,host,NODE)==host_exe and executable(proc,pid,expected)==agent_exe)
    return {'pid':pid,'start':start,'hostPid':host,'hostStart':host_start,
            'device':agent_exe[0],'inode':agent_exe[1],'provider':process['provider'],'version':process['version']}


def collect_agents(client, enumerate_hosts, selected_policy, *, hold_id=None):
    hosts=dict(enumerate_hosts())
    require(0<len(hosts)<=32)
    started=client.clock(); processes={}; receipts={}
    for host,incarnation in hosts.items():
        require(process_identity(client.proc,host)==incarnation)
        receipt=client.agents(host,selected_policy,hold_id=hold_id)
        receipts[host]=receipt
        for process in receipt['processes']:
            require(process['pid'] not in processes and len(processes)<64)
            processes[process['pid']]=attribute_process(process,host,incarnation,client.uid,proc=client.proc)
        require(process_identity(client.proc,host)==incarnation)
    require(enumerate_hosts()==hosts)
    elapsed=client.clock()-started
    require(0<=elapsed<30)
    remaining=None
    if hold_id is not None:
        import math
        remaining=min(value['holdRemainingMs'] for value in receipts.values())-math.ceil(elapsed*1000)
        require(remaining>0)
    return {'hosts':hosts,'processes':processes,'sequences':{host:value['sequence'] for host,value in receipts.items()},
            'fences':{host:value['fenceProviders'] for host,value in receipts.items()},
            'remainingMs':remaining}
