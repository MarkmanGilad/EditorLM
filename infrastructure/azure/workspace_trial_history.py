"""Disk-bound, monotonic metadata history; never reads document content.

The collector's empty receipt is useful only when the controller separately
proves quiescence and continuous shutdown. A stopped process is not a seal.
"""
from copy import deepcopy
import hashlib
import json
from uuid import UUID

from workspace_rebuild import disk_binding

FIELDS={'schemaVersion','diskBinding','bootId','monitorId','sequence','phase',
        'projectCreated','sourceAdded','completeHistory','sealedFor','documentsInode'}


def require(condition):
    if not condition: raise ValueError('trial_history_invalid')


def identifier(value):
    try: require(isinstance(value,str) and str(UUID(value))==value)
    except (ValueError,TypeError,AttributeError): raise ValueError('trial_history_invalid') from None
    return value


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def validate(value, binding):
    expected=disk_binding(binding,restore=True)
    require(isinstance(value,dict) and set(value)==FIELDS
        and type(value['schemaVersion']) is int and value['schemaVersion']==1
        and value['diskBinding']==expected
        and type(value['sequence']) is int and 1<=value['sequence']<2**63
        and type(value['documentsInode']) is int and value['documentsInode']>0
        and value['phase'] in {'watching','sealed'}
        and all(type(value[k]) is bool for k in ('projectCreated','sourceAdded','completeHistory')))
    identifier(value['bootId']); identifier(value['monitorId'])
    if value['phase']=='sealed':
        require(isinstance(value['sealedFor'],str) and len(value['sealedFor'])==64
            and all(c in '0123456789abcdef' for c in value['sealedFor']))
    else: require(value['sealedFor'] is None)
    return deepcopy(value)


def receipt(value):
    value=validate(value,value['diskBinding'])
    # No paths, document names or wall-clock claims are included. The caller
    # adds a fresh observed_at only after proving this stopped interval.
    return {'schemaVersion':1,'diskBinding':value['diskBinding'],'bootId':value['bootId'],
        'monitorId':value['monitorId'],'sequence':value['sequence'],'phase':value['phase'],
        'projectCreated':value['projectCreated'],'sourceAdded':value['sourceAdded'],
        'completeHistory':value['completeHistory'],'sealedFor':value['sealedFor'],
        'evidenceSha256':digest(value)}


def checked_receipt(value,binding):
    require(isinstance(value,dict) and set(value)==FIELDS-{'documentsInode'}|{'evidenceSha256'})
    sha=value['evidenceSha256']
    require(isinstance(sha,str) and len(sha)==64 and all(c in '0123456789abcdef' for c in sha))
    validate({k:v for k,v in value.items() if k!='evidenceSha256'}|{'documentsInode':1},binding)
    return deepcopy(value)


def start(previous, binding, boot_id, monitor_id, documents_inode, *, origin=None, continuity=None):
    """Caller has already attached the watcher, before permitting user work.

    origin is a root-protected fresh-disk receipt, created before first access.
    continuity is the controller's exact last verified quiescent-stop receipt.
    Missing proof can only reduce coverage; it never initializes old history.
    """
    binding=disk_binding(binding,restore=True)
    identifier(boot_id); identifier(monitor_id)
    require(type(documents_inode) is int and documents_inode>0)
    if previous is None:
        require(continuity is None)
        return dict(schemaVersion=1,diskBinding=binding,bootId=boot_id,monitorId=monitor_id,
            sequence=1,phase='watching',projectCreated=False,sourceAdded=False,
            completeHistory=origin==binding,sealedFor=None,documentsInode=documents_inode)
    previous=validate(previous,binding)
    require(previous['monitorId']!=monitor_id and previous['sequence']<2**63-1)
    continued=(previous['phase']=='sealed' and continuity is not None
        and continuity==receipt(previous) and documents_inode==previous['documentsInode'])
    return dict(previous,bootId=boot_id,monitorId=monitor_id,sequence=previous['sequence']+1,
                phase='watching',sealedFor=None,documentsInode=documents_inode,
                completeHistory=previous['completeHistory'] and continued)


def advance(previous, *, project=False, source=False, gap=False, action='observe', seal=None):
    """Durable state transition; only root-controlled observation supplies it."""
    value=validate(previous,previous['diskBinding'])
    require(all(type(v) is bool for v in (project,source,gap)) and action in {'observe','seal','resume'})
    require(value['sequence']<2**63-1)
    value.update(projectCreated=value['projectCreated'] or project,sourceAdded=value['sourceAdded'] or source,
                 completeHistory=value['completeHistory'] and not gap)
    if action=='seal':
        require(isinstance(seal,str) and len(seal)==64 and all(c in '0123456789abcdef' for c in seal))
        require(value['phase']!='sealed' or value['sealedFor']==seal)
        value.update(phase='sealed',sealedFor=seal)
    elif action=='resume':
        require(seal is None)
        value.update(phase='watching',sealedFor=None)
    else:
        require(seal is None)
        # Activity after a seal contradicts the claimed frozen interval. Even
        # if the entry is immediately removed, that interval cannot be reused.
        if value['phase']=='sealed' and (project or source or gap):
            value.update(completeHistory=False,phase='watching',sealedFor=None)
    if value!=previous: value['sequence']+=1
    return value
