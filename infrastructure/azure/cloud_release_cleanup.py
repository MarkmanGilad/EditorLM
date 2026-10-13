"""Recoverable removal of signed, obsolete software; no unattended entry point.

Callers must hold an exclusive activity barrier for the whole operation. Before
commit, recovery restores quarantined software and exact metadata. After commit,
recovery only completes removal of validated remnants. Current/previous releases,
user data, release history and replay watermarks are never removed.
"""
import base64
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import uuid

from cloud_release_contract import parse, require
from cloud_release_installer import (codex, directory, locked, plain, save_json,
                                    verify_tree)
from cloud_release_retention import (LIMIT, _inspect_locked, expected_installation,
    history, observation_clock, private_document)
from cloud_release_inspection import inspect_installation
from cloud_release_references import inspect_references

PHASES = {'prepared', 'committed', 'complete', 'rolled_back'}


def encoded(data):return base64.b64encode(data).decode('ascii')
def decoded(value):return base64.b64decode(value, validate=True)
def digest(data):return hashlib.sha256(data).hexdigest()
def serialized(value):return json.dumps(value,sort_keys=True,separators=(',',':')).encode()


def sync_directory(path):
    if os.name != 'nt':
        handle=os.open(path,os.O_RDONLY|os.O_DIRECTORY)
        try:os.fsync(handle)
        finally:os.close(handle)


def paths(root,home,state_dir,generation):
    require(type(generation) is int and generation>0,'cleanup_scope_invalid')
    values=[Path(p) for p in (root,home,state_dir)]
    require(all(p.is_absolute() for p in values),'cleanup_scope_invalid')
    root,home,state=(plain(p).resolve() for p in values)
    require(len({root,home,state})==3 and all(not a.is_relative_to(b)
        for a in (root,home,state) for b in (root,home,state) if a!=b),'cleanup_scope_invalid')
    folder=plain(state/'generations'/str(generation))
    require(all(p.is_dir() for p in (root,home,state,folder)),'cleanup_scope_invalid')
    if os.name!='nt':
        require(all(p.stat().st_uid==os.geteuid() and p.stat().st_mode&0o022==0 for p in (root,state,folder))
            and all(p.stat().st_mode&0o077==0 for p in (state,folder)),'cleanup_permissions_invalid')
    return root,home,state,folder


def assert_guard(guard):
    try:held=guard() is True
    except Exception:held=False
    require(held,'cleanup_activity_barrier_lost')


def assert_health(health):
    try:healthy=health() is True
    except Exception:healthy=False
    require(healthy,'cleanup_health_unverified')


def filter_assets(raw,targets):
    rows=parse(raw,LIMIT)
    require(isinstance(rows,list),'cleanup_asset_metadata_invalid')
    for row in rows:
        require(isinstance(row,dict) and isinstance(row.get('path'),str),'cleanup_asset_metadata_invalid')
    prefixes=tuple(t['path']+'/' for t in targets)
    return serialized([row for row in rows if not row['path'].startswith(prefixes)])


def after_metadata(asset,journal,targets,root):
    """Only obsolete asset rows and their rollback snapshot/hash are changed."""
    updated=deepcopy(journal);name=str(root/'asset-manifest.json')
    after=filter_assets(asset,targets)
    require(journal.get('phase')=='complete' and name in journal.get('afterMetadata',{})
        and journal['afterMetadata'][name]==digest(asset),'cleanup_installation_changed')
    snapshot=updated['beforeMetadata'][name]
    require(isinstance(snapshot,dict) and set(snapshot)=={'data','mode'},'cleanup_rollback_metadata_invalid')
    snapshot['data']=encoded(filter_assets(decoded(snapshot['data']),targets))
    updated['afterMetadata'][name]=digest(after)
    # Only this committed state and its filtered before-snapshot are valid for
    # subsequent rollback; obsolete intermediate metadata cannot be accepted.
    updated['allowedMetadata'][name]=[digest(after)]
    return after,serialized(updated)


def checked_record(folder,root,home,state,generation):
    record=parse(private_document(folder/'cleanup-current.json'),LIMIT)
    fields={'schemaVersion','kind','operationId','phase','root','home','state','generation',
            'selection','targets','beforeAsset','afterAsset','beforeJournal','afterJournal','assetMode'}
    require(isinstance(record,dict) and set(record)==fields and type(record['schemaVersion']) is int
        and record['schemaVersion']==1 and record['kind']=='signed-software-cleanup'
        and record['phase'] in PHASES and record['root']==str(root) and record['home']==str(home)
        and record['state']==str(state) and type(record['generation']) is int and record['generation']==generation
        and isinstance(record['operationId'],str) and re.fullmatch('[a-f0-9]{32}',record['operationId'])
        and type(record['assetMode']) is int and 0<=record['assetMode']<=0o777
        and (os.name=='nt' or record['assetMode']&0o022==0)
        and isinstance(record['targets'],list) and 0<len(record['targets'])<=1024,'cleanup_record_invalid')
    before=decoded(record['beforeAsset']);old=parse(decoded(record['beforeJournal']),LIMIT)
    require(old.get('root')==str(root) and old.get('home')==str(home)
        and old.get('previousInstallation')==record['selection'].get('previous')
        and old.get('releaseId')==record['selection'].get('current',{}).get('releaseId'),
        'cleanup_record_binding_invalid')
    after,new=after_metadata(before,old,record['targets'],root)
    require(after==decoded(record['afterAsset']) and new==decoded(record['afterJournal']),
            'cleanup_metadata_transform_invalid')
    names=[]
    for i,target in enumerate(record['targets']):
        require(isinstance(target,dict) and set(target)=={'path','quarantine','mode'}
            and isinstance(target['path'],str),'cleanup_target_invalid')
        parts=target['path'].split('/')
        require(len(parts)==2 and parts[0] in ('runtime','extensions') and parts[1] not in ('','.','..')
            and '\\' not in parts[1] and ':' not in parts[1]
            and target['quarantine']==parts[0]+'/.cleanup-'+record['operationId']+'-'+str(i)
            and type(target['mode']) is int and 0<=target['mode']<=0o777
            and (os.name=='nt' or target['mode']&0o022==0) and target['path'] not in names,'cleanup_target_invalid')
        names.append(target['path'])
        for key in ('path','quarantine'):
            path=plain(root/target[key]);require(path.parent.parent==root,'cleanup_target_invalid')
    require(names==[t['path'] for t in record['selection']['candidateDirectories']], 'cleanup_target_invalid')
    return record


def persist(folder,record):
    require(len(serialized(record))<=LIMIT,'cleanup_record_limit')
    save_json(folder/'cleanup-current.json',record)


def finish(folder,record,phase):
    record=deepcopy(record);record['phase']=phase
    evidence=plain(folder/'cleanup-history');evidence.mkdir(mode=0o700,exist_ok=True)
    if os.name!='nt':
        require(evidence.stat().st_uid==os.geteuid() and evidence.stat().st_mode&0o077==0,
                'cleanup_permissions_invalid')
    raw=serialized(record);path=plain(evidence/(digest(raw)+'.json'))
    if path.exists():require(private_document(path)==raw,'cleanup_history_conflict')
    else:
        # The generation lock serializes publication; atomic replacement avoids
        # a partially written receipt after interruption.
        codex.atomic(path,raw,0o600)
    persist(folder,record)
    return {'phase':phase,'directoriesRemoved':len(record['targets']) if phase=='complete' else 0,
            'userDataChanged':False,'receipt':path.name}


def authority(raw,keyring,anchor,record,*,root,home,state,folder,generation,node,channel,base):
    from cloud_release_contract import verify_release
    watermark=parse(private_document(state/'watermark.json'))
    manifest,trust=verify_release(raw,keyring,anchor,node,channel=channel,base=base,state=watermark)
    selected=record['selection']
    require(selected['current']=={'releaseId':manifest['releaseId'],'trust':trust}
        and selected['generation']==generation,'cleanup_release_changed')
    inspect_installation(expected_installation(manifest,trust,generation),root=root,home=home,state=state)
    records=history(folder,root,anchor,node,channel,base)
    previous=[r for r in records if r['descriptor']==selected['previous']]
    require(len(previous)==1 and selected['previous']['trust']['highestSequence']<trust['highestSequence'],
            'cleanup_predecessor_unverified')
    kept={'/'.join(directory(c)) for m in (manifest,previous[0]['manifest']) for c in m['components']}
    require(sorted(kept)==selected['retainedDirectories'],'cleanup_retained_changed')
    for component in previous[0]['manifest']['components']:
        require(verify_tree(component,plain(root.joinpath(*directory(component)))),'cleanup_previous_invalid')
    components={}
    for target in record['targets']:
        matching=[c for r in records if r['descriptor']['trust']['highestSequence']<selected['previous']['trust']['highestSequence']
                  for c in r['manifest']['components'] if '/'.join(directory(c))==target['path']]
        require(target['path'] not in kept and matching and all(c==matching[0] for c in matching),
                'cleanup_candidate_unsigned')
        components[target['path']]=matching[0]
    return components


def metadata_state(record,root,folder,*,committed):
    for path,before,after in ((root/'asset-manifest.json','beforeAsset','afterAsset'),
                              (folder/'transaction.json','beforeJournal','afterJournal')):
        value=plain(path).read_bytes()
        allowed=[decoded(record[after])] if committed else [decoded(record[before]),decoded(record[after])]
        require(value in allowed,'cleanup_concurrent_metadata_change')
    before=parse(decoded(record['beforeJournal']),LIMIT)
    for name,expected in before['afterMetadata'].items():
        if name==str(root/'asset-manifest.json'):continue
        require(Path(name) in (root/'extensions-manifest.json',Path(record['home'])/'.local/share/code-server/extensions/extensions.json'),
                'cleanup_metadata_scope_invalid')
        path=plain(Path(name))
        require((digest(path.read_bytes()) if path.exists() else None)==expected,'cleanup_concurrent_metadata_change')


def remaining(component,path):
    """Validate a partially purged tree against signed entries before deletion."""
    require(path.is_dir() and not path.is_symlink(),'cleanup_quarantine_invalid')
    expected={f['path']:f for f in component['files']}
    directories={str(Path(name).parent).replace('\\','/') for name in expected}
    directories={part for name in directories for part in [name,*[str(p).replace('\\','/') for p in Path(name).parents]] if part!='.'}
    files=[];folders=[];device=path.stat().st_dev
    def unreadable(error):raise error
    for current,dirs,names in os.walk(path,followlinks=False,onerror=unreadable):
        base=Path(current)
        for name in list(dirs)+names:
            item=base/name;info=item.lstat();relative=item.relative_to(path).as_posix()
            require(info.st_dev==device and not item.is_mount(),'cleanup_mount_invalid')
            if os.name!='nt':require(info.st_uid==os.geteuid() and (stat.S_ISLNK(info.st_mode) or info.st_mode&0o022==0),'cleanup_permissions_invalid')
            if stat.S_ISDIR(info.st_mode):
                require(relative in directories,'cleanup_unexpected_directory');folders.append(item);continue
            entry=expected.get(relative);require(entry is not None,'cleanup_unexpected_file')
            if 'linkTarget' in entry:
                require(item.is_symlink() and os.readlink(item)==entry['linkTarget'] and item.resolve().is_relative_to(path),
                        'cleanup_link_changed')
            else:
                require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_size==entry['bytes']
                    and codex.sha(item)==entry['sha256']
                    and (os.name=='nt' or stat.S_IMODE(info.st_mode)==entry['mode']),'cleanup_file_changed')
            files.append((item,info))
    return files,sorted(folders,key=lambda p:len(p.parts),reverse=True)


def forward(record,components,*,root,home,folder,guard,check):
    metadata_state(record,root,folder,committed=True)
    pending=[]
    for target in record['targets']:
        assert_guard(guard)
        require(not plain(root/target['path']).exists(),'cleanup_original_reappeared')
        quarantine=plain(root/target['quarantine'])
        if quarantine.exists():remaining(components[target['path']],quarantine);pending.append(target['quarantine'])
    check()
    if pending:
        references=inspect_references(root=root,home=home,candidate_directories=pending)
        require(references['status']=='clear','cleanup_references_unverified')
    check()
    for target in record['targets']:
        quarantine=plain(root/target['quarantine'])
        if not quarantine.exists():continue
        files,folders=remaining(components[target['path']],quarantine)
        for path,info in files:
            assert_guard(guard);plain(path.parent);now=path.lstat()
            require((now.st_dev,now.st_ino,now.st_size,now.st_mtime_ns,now.st_mode,now.st_nlink)==
                    (info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_mode,info.st_nlink),
                    'cleanup_file_changed')
            path.unlink()
        for path in folders:
            assert_guard(guard);plain(path).rmdir()
        assert_guard(guard);quarantine.rmdir();sync_directory(quarantine.parent)
    check();assert_guard(guard)
    return finish(folder,record,'complete')


def recover_cleanup(raw,keyring,anchor,*,root,home,state_dir,generation,node,channel,base,activity_barrier,health):
    root,home,state,folder=paths(root,home,state_dir,generation)
    with activity_barrier() as guard,locked(state),locked(folder):
        assert_guard(guard);assert_health(health)
        record=checked_record(folder,root,home,state,generation)
        components=authority(raw,keyring,anchor,record,root=root,home=home,state=state,folder=folder,
                             generation=generation,node=node,channel=channel,base=base)
        if record['phase'] in ('complete','rolled_back'):
            # A lost successful response must remain exportable on retry.
            # Read the immutable receipt; do not invent a replacement outcome.
            name=digest(serialized(record))+'.json'
            require(private_document(plain(folder/'cleanup-history'/name))==serialized(record),
                'cleanup_history_conflict')
            assert_health(health);assert_guard(guard)
            return {'phase':record['phase'],'changed':False,'userDataChanged':False,
                'directoriesRemoved':len(record['targets']) if record['phase']=='complete' else 0,'receipt':name}
        check=lambda: _inspect_locked(raw,keyring,anchor,root=root,home=home,state=state,folder=folder,
            generation=generation,node=node,channel=channel,base=base)
        if record['phase']=='committed':return forward(record,components,root=root,home=home,folder=folder,guard=guard,check=check)
        metadata_state(record,root,folder,committed=False)
        for target in record['targets']:
            original=plain(root/target['path']);quarantine=plain(root/target['quarantine'])
            require(original.exists()!=quarantine.exists(),'cleanup_recovery_target_conflict')
            require(verify_tree(components[target['path']],original if original.exists() else quarantine),
                    'cleanup_recovery_tree_invalid')
        # Restore only the two exact transaction-owned software metadata files.
        assert_guard(guard)
        codex.atomic(root/'asset-manifest.json',decoded(record['beforeAsset']),record['assetMode'])
        codex.atomic(folder/'transaction.json',decoded(record['beforeJournal']),0o600)
        for target in record['targets']:
            assert_guard(guard);original=plain(root/target['path']);quarantine=plain(root/target['quarantine'])
            if quarantine.exists():
                quarantine.chmod(target['mode']);quarantine.rename(original);sync_directory(original.parent)
        selected=_inspect_locked(raw,keyring,anchor,root=root,home=home,state=state,folder=folder,
                                 generation=generation,node=node,channel=channel,base=base)
        require(selected==record['selection'],'cleanup_recovery_selection_changed')
        assert_health(health);assert_guard(guard)
        return finish(folder,record,'rolled_back')


def cleanup_release(raw,keyring,anchor,*,root,home,state_dir,generation,node,channel,base,
                    observation_seconds,activity_barrier,health,operation_id=None):
    if operation_id is not None:
        require(isinstance(operation_id,str) and re.fullmatch("[a-f0-9]{32}",operation_id),"cleanup_operation_invalid")
    root,home,state,folder=paths(root,home,state_dir,generation)
    require(type(observation_seconds) is int and 0<observation_seconds<=2147483647,'cleanup_observation_invalid')
    with activity_barrier() as guard,locked(state),locked(folder):
        assert_guard(guard);assert_health(health)
        active=plain(folder/'cleanup-current.json')
        if active.exists():
            old=checked_record(folder,root,home,state,generation)
            require(old['phase'] in ('complete','rolled_back') and old['operationId']!=operation_id,'cleanup_recovery_required')
        selected=_inspect_locked(raw,keyring,anchor,root=root,home=home,state=state,folder=folder,
                                 generation=generation,node=node,channel=channel,base=base)
        require(selected['status']=='selected','cleanup_selection_unverified')
        if not selected['candidateDirectories']:return {'phase':'complete','changed':False,'directoriesRemoved':0,'userDataChanged':False}
        binding={'softwareRoot':str(root),'home':str(home),'stateDirectory':str(state),
                 'selection':selected,'observationSeconds':observation_seconds}
        observation=parse(private_document(folder/'retention-observation.json'))
        require(isinstance(observation,dict) and set(observation)=={'schemaVersion','kind','bindingSha256','bootId','firstHealthyNs','lastObservedNs'}
            and type(observation['schemaVersion']) is int and observation['schemaVersion']==1,'cleanup_observation_unverified')
        boot,now=observation_clock();first=observation.get('firstHealthyNs');last=observation.get('lastObservedNs')
        require(observation.get('kind')=='software-retention-observation' and observation.get('bindingSha256')==digest(serialized(binding))
            and isinstance(observation.get('bootId'),str)
            and re.fullmatch('[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',observation['bootId'])
            and type(first) is int and type(last) is int and 0<=first<=last
            and last-first>=observation_seconds*1000000000
            and (observation['bootId']!=boot or last<=now),'cleanup_observation_unverified')
        names=[c['path'] for c in selected['candidateDirectories']]
        require(inspect_references(root=root,home=home,candidate_directories=names)['status']=='clear','cleanup_references_unverified')
        operation=operation_id if operation_id is not None else uuid.uuid4().hex
        targets=[{'path':name,'quarantine':name.split('/')[0]+'/.cleanup-'+operation+'-'+str(i),
                  'mode':stat.S_IMODE(plain(root/name).stat().st_mode)} for i,name in enumerate(names)]
        asset=plain(root/'asset-manifest.json').read_bytes();journal=private_document(folder/'transaction.json')
        after,new=after_metadata(asset,parse(journal,LIMIT),targets,root)
        record={'schemaVersion':1,'kind':'signed-software-cleanup','operationId':operation,'phase':'prepared',
                'root':str(root),'home':str(home),'state':str(state),'generation':generation,'selection':selected,
                'targets':targets,'beforeAsset':encoded(asset),'afterAsset':encoded(after),
                'beforeJournal':encoded(journal),'afterJournal':encoded(new),'assetMode':stat.S_IMODE((root/'asset-manifest.json').stat().st_mode)}
        require(shutil.disk_usage(folder).free>=2*len(serialized(record))+16*1024*1024,'cleanup_state_space_insufficient')
        components=authority(raw,keyring,anchor,record,root=root,home=home,state=state,folder=folder,
                             generation=generation,node=node,channel=channel,base=base)
        for target in targets:require(not plain(root/target['quarantine']).exists(),'cleanup_quarantine_exists')
        persist(folder,record)
        for target in targets:
            assert_guard(guard);original=plain(root/target['path']);quarantine=plain(root/target['quarantine'])
            require(verify_tree(components[target['path']],original),'cleanup_candidate_changed')
            original.rename(quarantine);sync_directory(original.parent)
            quarantine.chmod(0o700)
        metadata_state(record,root,folder,committed=False);assert_guard(guard)
        codex.atomic(root/'asset-manifest.json',after,record['assetMode'])
        codex.atomic(folder/'transaction.json',new,0o600)
        _inspect_locked(raw,keyring,anchor,root=root,home=home,state=state,folder=folder,
                        generation=generation,node=node,channel=channel,base=base)
        assert_health(health);assert_guard(guard)
        check=lambda: _inspect_locked(raw,keyring,anchor,root=root,home=home,state=state,folder=folder,
            generation=generation,node=node,channel=channel,base=base)
        check()
        record['phase']='committed';persist(folder,record)
        return forward(record,components,root=root,home=home,folder=folder,guard=guard,check=check)
