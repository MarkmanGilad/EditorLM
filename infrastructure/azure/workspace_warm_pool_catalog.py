"""Private durable single-use slot catalog; cloud and funding decisions are external.

The caller holds the controller process lease for the lifetime of this object.
The shared controller lock serializes warm reconciliation and user admission.
A claimed slot is never returned to the ready set, even after a lost reply.
"""
from copy import deepcopy
import json
import os
from pathlib import Path
import stat
import tempfile

from workspace_billing import identifier
from workspace_warm_pool_contract import checked_intent, continuous, current_intent, intent_configurations, policy, require, user_eligible

TRANSITIONS = {
    'planned': {'planned', 'creating', 'retired', 'quarantined'},
    'creating': {'creating', 'ready', 'retiring', 'quarantined'},
    'ready': {'ready', 'creating', 'claimed', 'retiring', 'quarantined'},
    'claimed': {'claimed', 'quarantined'},
    'retiring': {'retiring', 'retired', 'quarantined'},
    'retired': {'retired'},
    'quarantined': {'quarantined'},
}


class WarmCatalog:
    def __init__(self, folder, configuration, lock):
        self.folder = Path(folder)
        self.configuration, self.lock = configuration, lock
        intent_configurations(configuration)
        require(self.folder.is_absolute() and all(not p.is_symlink() for p in (self.folder,*self.folder.parents)))
        self.folder.mkdir(mode=0o700,parents=True,exist_ok=True)
        info = self.folder.stat()
        require(stat.S_ISDIR(info.st_mode))
        if os.name == 'posix':
            require(info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0)
        self.file = self.folder/'catalog.json'
        self.selected = policy(configuration)
        require(self.selected is not None)

    def read(self):
        with self.lock:
            require(not self.file.is_symlink())
            try:
                fd = os.open(self.file,os.O_RDONLY | getattr(os,'O_NOFOLLOW',0))
            except FileNotFoundError:
                return dict(schemaVersion=1,revision=0,poolId=self.selected['poolId'],slots=[])
            with os.fdopen(fd,'rb') as stream:
                info = os.fstat(stream.fileno())
                require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 1024*1024)
                if os.name == 'posix':require(info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0)
                raw = stream.read(1024*1024+1)
            def pairs(items):
                result = {}
                for key,value in items:
                    require(key not in result);result[key]=value
                return result
            result=json.loads(raw,object_pairs_hook=pairs)
            self.validate(result)
            return result

    def validate(self, value):
        require(isinstance(value,dict) and set(value)=={'schemaVersion','revision','poolId','slots'}
                and type(value['schemaVersion']) is int and value['schemaVersion']==1
                and type(value['revision']) is int and 0<=value['revision']<2**63
                and value['poolId']==self.selected['poolId'] and isinstance(value['slots'],list) and len(value['slots'])<=256)
        seen=set();names=set();claims=set()
        for slot in value['slots']:
            require(isinstance(slot,dict) and set(slot)=={'intent','phase','observation','claim'})
            intent=checked_intent(self.configuration,slot['intent'])
            require(intent['slotId'] not in seen and intent['vmName'] not in names)
            seen.add(intent['slotId']);names.add(intent['vmName'])
            require(slot['phase'] in ('planned','creating','ready','claimed','retiring','retired','quarantined'))
            proof=slot['observation']
            if proof is not None:
                require(isinstance(proof,dict) and set(proof)=={'slotId','azureVmId','etag','observedAtUs','guestReceiptSha256'}
                        and proof['slotId']==intent['slotId'] and type(proof['observedAtUs']) is int
                        and intent['createdAtUs']<=proof['observedAtUs']<intent['expiresAtUs']
                        and isinstance(proof['etag'],str) and 1<=len(proof['etag'])<=256 and '\n' not in proof['etag'] and '\r' not in proof['etag'] and proof['etag']!='*')
                identifier(proof['azureVmId'])
                require(isinstance(proof['guestReceiptSha256'],str) and len(proof['guestReceiptSha256'])==64
                        and all(c in '0123456789abcdef' for c in proof['guestReceiptSha256']))
            if slot['phase'] in ('ready','claimed'):require(proof is not None)
            claim=slot['claim']
            if claim is not None:
                require(isinstance(claim,dict) and set(claim)=={'userId','workspaceId','instanceId','cycleId','claimedAtUs'})
                for key in ('userId','workspaceId','instanceId','cycleId'):identifier(claim[key])
                require(type(claim['claimedAtUs']) is int and intent['createdAtUs']<=claim['claimedAtUs']<intent['expiresAtUs'])
                key=(claim['userId'],claim['instanceId'],claim['cycleId']);require(key not in claims);claims.add(key)
                require(slot['phase'] in ('claimed','quarantined'))
            else:require(slot['phase']!='claimed')
        # Quarantining an already assigned machine must remain possible after
        # its replacement standby was planned. Its durable claim still bars reuse.
        require(sum(s['claim'] is None and s['phase']!='retired' for s in value['slots'])<=self.selected['maximumUnclaimed'])

    def save(self, previous, value):
        with self.lock:
            require(self.read()==previous and value['revision']==previous['revision']+1)
            self.validate(value)
            # Earlier intent and claim evidence cannot be erased or recycled.
            before={s['intent']['slotId']:s for s in previous['slots']}
            after={s['intent']['slotId']:s for s in value['slots']}
            require(set(before)<=set(after))
            for key in set(after)-set(before):
                require(after[key]['phase']=='planned' and after[key]['observation'] is None and after[key]['claim'] is None)
                require(current_intent(self.configuration, after[key]['intent']))
            for key,old in before.items():
                current=after[key];require(current['intent']==old['intent'])
                require(current['phase'] in TRANSITIONS[old['phase']])
                if old['observation'] is not None:
                    require(current['observation'] is not None
                            and current['observation']['azureVmId']==old['observation']['azureVmId']
                            and current['observation']['observedAtUs']>=old['observation']['observedAtUs'])
                if old['claim'] is not None:require(current==old or current==dict(old,phase='quarantined'))
                if old['phase']=='retired':require(current==old)
            self._write(value)

    def _write(self, value):
        raw=json.dumps(value,sort_keys=True,separators=(',',':')).encode()
        temporary=None
        try:
            with tempfile.NamedTemporaryFile(dir=self.folder,prefix='.catalog-',delete=False) as output:
                temporary=output.name;os.chmod(temporary,0o600);output.write(raw);output.flush();os.fsync(output.fileno())
            os.replace(temporary,self.file);temporary=None
            if os.name=='posix':
                fd=os.open(self.folder,os.O_RDONLY|os.O_DIRECTORY)
                try:os.fsync(fd)
                finally:os.close(fd)
        finally:
            if temporary is not None:os.unlink(temporary)

    def archived(self, name):
        return self.folder/'history'/name

    def compact(self, previous):
        """Move terminal evidence out of the hot catalog only after a durable copy."""
        with self.lock:
            require(continuous(self.selected))
            if len(previous['slots']) < 64:
                return previous
            require(self.read() == previous)
            keep = []
            folder = self.archived('').resolve()
            require(folder == self.folder/'history')
            folder.mkdir(mode=0o700, exist_ok=True)
            for slot in previous['slots']:
                claim = slot['claim']
                if slot['phase'] == 'claimed':
                    record_path = self.folder.parent/(claim['userId']+'.json')
                    if not record_path.is_file() or record_path.is_symlink():
                        keep.append(slot)
                        continue
                    record = json.loads(record_path.read_bytes())
                    current = (record.get('billingCompute') or {}).get('instanceId')
                    if (record.get('userId') != claim['userId'] or not current or current == claim['instanceId']
                            or record.get('operation') is not None):
                        keep.append(slot)
                        continue
                elif slot['phase'] != 'retired':
                    keep.append(slot)
                    continue
                names = [slot['intent']['vmName']]
                if claim:
                    names.append(identifier(claim['instanceId']))
                data = json.dumps(slot,sort_keys=True,separators=(',',':')).encode()
                with tempfile.NamedTemporaryFile(dir=folder) as tmp:
                    tmp.write(data); tmp.flush(); os.fsync(tmp.fileno())
                    for name in names:
                        dest = self.archived(name)
                        try:
                            os.link(tmp.name, dest)
                        except FileExistsError:
                            require(not dest.is_symlink() and dest.read_bytes() == data)
            if len(keep) == len(previous['slots']):
                return previous
            if os.name == 'posix':
                fd = os.open(folder, os.O_DIRECTORY)
                try: os.fsync(fd)
                finally: os.close(fd)
            updated = dict(previous, slots=keep, revision=previous['revision']+1)
            self.validate(updated)
            self._write(updated)
            return updated

    def claim(self, user, workspace, instance, cycle, now_us):
        """Persist selection only, after the coordinator verifies reserved admission."""
        binding=dict(userId=identifier(user),workspaceId=identifier(workspace),instanceId=identifier(instance),cycleId=identifier(cycle))
        require(type(now_us) is int and 0<=now_us<2**63)
        with self.lock:
            previous=self.read()
            archived = self.archived(instance)
            if archived.exists():
                require(not archived.is_symlink())
                slot = json.loads(archived.read_bytes())
                require(slot['phase']=='claimed' and all(slot['claim'][k]==v for k,v in binding.items()))
                return slot
            for slot in previous['slots']:
                claim=slot['claim']
                if claim and claim['instanceId']==instance:
                    require(all(claim[k]==v for k,v in binding.items()) and slot['phase']=='claimed')
                    return deepcopy(slot)
            # Recover a durable claim even after the pool expires or is disabled.
            # Only selection of a new slot is subject to current pool admission.
            if not self.selected['enabled'] or now_us>=self.selected['expiresAtUs']:return None
            require(user in self.selected['allowedUsers'])
            if not user_eligible(self.selected, user, now_us):return None
            ready=[s for s in previous['slots'] if s['phase']=='ready' and s['intent']['expiresAtUs']>now_us
                   and current_intent(self.configuration, s['intent'])
                   and 0<=now_us-s['observation']['observedAtUs']<=30_000_000]
            if not ready:return None
            chosen=min(ready,key=lambda s:(s['intent']['createdAtUs'],s['intent']['slotId']))
            value=deepcopy(previous);value['revision']+=1
            slot=next(s for s in value['slots'] if s['intent']['slotId']==chosen['intent']['slotId'])
            slot.update(phase='claimed',claim=binding|dict(claimedAtUs=now_us))
            self.save(previous,value)
            return deepcopy(slot)
