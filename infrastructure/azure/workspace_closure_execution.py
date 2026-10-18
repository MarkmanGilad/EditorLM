"""Durable preparation for the shared resource executor, not a deletion API.

The reviewed inventory and fresh closing consent are pinned before a resource
writer may act. Every resource keeps its physical incarnation, including NICs.
Provider execution and final outcome evidence are separate subsequent steps.
"""
from copy import deepcopy
from datetime import datetime,timezone

from workspace_billing import BillingConflict,identifier
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_closure_inventory import digest,require


PINNED=('userId','email','workspaceId','coderOwnerId','generation','billingCompute','billingComputeHistory',
        'billingRegistration','diskId','diskUniqueId','filesystemUuid','diskContract',
        'billingIdentity','computeOwnerId','url')
CONSENT=('action_id','inventory_id','scope','confirmed_at','confirmed_credit_units')


def consent(value):
    from workspace_billing_identity import checked_closing_inventory
    require(isinstance(value,dict) and set(value)=={'userId','email','closure'})
    identifier(value['userId'])
    closure=value['closure']
    require(isinstance(closure,dict))
    checked_closing_inventory(closure,closure.get('inventory_id'))
    if set(closure['blockers'])-{'resource_confirmation_pending'}:
        raise BillingConflict('closure_execution_not_ready')
    return {key:closure[key] for key in CONSENT}


def incarnations(observation):
    evidence=observation['evidence']
    rows=evidence['resources'];seen=set();result=[]
    require(isinstance(rows,list))
    for item in rows:
        require(isinstance(item,dict) and set(item)=={'id','kind','etag','identity'}
            and item['kind'] in {'vm','documents_disk','os_disk','network'}
            and isinstance(item['id'],str) and item['id'].casefold() not in seen
            and ((isinstance(item['etag'],str) and bool(item['etag']))
                 or (item['kind'] in {'documents_disk','os_disk'} and item['etag'] is None)))
        identifier(item['identity'])
        seen.add(item['id'].casefold())
        result.append({key:item[key] for key in ('id','kind','identity')})
    workspace=observation['payload']['workspace_id'] if 'payload' in observation else observation['workspace_id']
    if workspace is not None:
        identifier(workspace)
        result.insert(0,dict(id=workspace,kind='workspace',identity=workspace))
    return result


class ClosureExecutionPreparation(ClosureInventoryDelivery):
    """Reuse protected compare-and-replace I/O in a separate execution folder.

    The inherited inventory owner/collection paths are not used here. Keeping
    the original inventory file intact preserves the exact consent evidence.
    """
    def __init__(self,inventory,*,read_only=False):
        super().__init__(inventory.c,inventory.observer,inventory.client,clock=inventory.clock,read_only=read_only)
        from workspace_billing_runtime import directory
        self.inventory=inventory
        self.root=directory(self.c.root/'closure-executions',create=not read_only)

    def authority(self,token,inventory_id,expected=None):
        value=self.c.verify.closure_authority(token,inventory_id)
        current=consent(value)
        require(current['inventory_id']==inventory_id)
        if expected is not None and (value['userId'],value['email'],current)!=expected:
            raise BillingConflict('closure_execution_consent_changed')
        return value['userId'],value['email'],current

    def validate(self,journal,user,inventory_id):
        require(isinstance(journal,dict) and set(journal)=={'schemaVersion','state','plan','planSha256'}
            and type(journal['schemaVersion']) is int and journal['schemaVersion']==1
            and journal['state']=='prepared' and isinstance(journal['plan'],dict)
            and digest(journal['plan'])==journal['planSha256'])
        plan=journal['plan']
        require(set(plan)=={'accountId','email','controllerId','consent','inventorySha256','manifestSha256',
                           'resources','context','observationSha256','preparedAt'}
            and plan['accountId']==user and plan['controllerId']==self.controller
            and plan['consent']['inventory_id']==inventory_id)
        identifier(plan['consent']['action_id'])
        require(plan['consent']['scope'] in {'retain_documents','delete_documents'}
            and set(plan['consent'])==set(CONSENT) and isinstance(plan['resources'],list))
        seen=set()
        for item in plan['resources']:
            require(isinstance(item,dict) and set(item)=={'id','kind','identity','action'}
                and item['kind'] in {'workspace','vm','documents_disk','os_disk','network'}
                and isinstance(item['id'],str) and item['id'].casefold() not in seen
                and item['action']==('preserve' if item['kind']=='documents_disk'
                    and plan['consent']['scope']=='retain_documents' else 'delete'))
            identifier(item['identity']);seen.add(item['id'].casefold())

    def prepare(self,token,inventory_id):
        identifier(inventory_id)
        with self.c.lock:
            owner=self.authority(token,inventory_id);user,email,approval=owner
            original_path=self.inventory.root/(user+'-'+inventory_id+'.json')
            original=self.inventory._read(original_path)
            require(original is not None)
            self.inventory._validate(original,user,inventory_id)
            require(original['receipt'] is not None and original['evidence']['context'].get('email')==email)
            path=self.root/(user+'-'+inventory_id+'.json')
            journal=self._read(path)
            if journal is not None:
                self.validate(journal,user,inventory_id)
                expected=[item|dict(action='preserve' if item['kind']=='documents_disk' and approval['scope']=='retain_documents' else 'delete')
                          for item in incarnations(original)]
                if (journal['plan']['consent']!=approval or journal['plan']['email']!=email
                    or journal['plan']['inventorySha256']!=digest(original)
                    or journal['plan']['manifestSha256']!=original['receipt']['manifest_sha256']
                    or journal['plan']['resources']!=expected
                    or not expected and journal['plan']['context']!=original['evidence']['context']
                    or any(journal['plan']['context'].get(key)!=original['evidence']['context'].get(key) for key in PINNED)):
                    raise BillingConflict('closure_execution_consent_changed')
                # This recovers a plan, not an authorization to skip the next
                # provider identity or current-account check before execution.
                return deepcopy(journal)
            observed=self.observer.collect(user,email=email)
            require(observed['resources']==original['payload']['resources']
                and observed['workspace_id']==original['payload']['workspace_id']
                and observed['binding_revision']==original['payload']['binding_revision']
                and observed['evidence']['power'] in {'deallocated','absent'}
                and observed['evidence_sha256']==digest(observed['evidence']))
            require(all(observed['evidence']['context'].get(key)==original['evidence']['context'].get(key) for key in PINNED))
            if not observed['resources']:
                require(observed['evidence']['context']==original['evidence']['context'])
            resources=incarnations(original)
            require(resources==incarnations(observed))
            require(self.authority(token,inventory_id,owner)==owner)
            at=self.clock();require(isinstance(at,datetime) and at.tzinfo is not None)
            require(datetime.fromisoformat(approval['confirmed_at'].replace('Z','+00:00'))<=at)
            plan=dict(accountId=user,email=email,controllerId=self.controller,consent=approval,
                inventorySha256=digest(original),manifestSha256=original['receipt']['manifest_sha256'],
                resources=[item|dict(action='preserve' if item['kind']=='documents_disk' and approval['scope']=='retain_documents' else 'delete') for item in resources],
                context=deepcopy(observed['evidence']['context']),observationSha256=observed['evidence_sha256'],
                preparedAt=at.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ'))
            journal=dict(schemaVersion=1,state='prepared',plan=plan,planSha256=digest(plan))
            self.validate(journal,user,inventory_id)
            self._write(path,journal,None)
            return deepcopy(journal)

    def recorded_plan(self,user,inventory_id):
        """Read a protected plan for local acknowledgement recovery only.

        This is not current deletion authority and performs no provider calls.
        A caller must additionally prove the completion receipt and local fence.
        """
        identifier(user);identifier(inventory_id)
        original=self.inventory._read(self.inventory.root/(user+'-'+inventory_id+'.json'))
        require(original is not None)
        self.inventory._validate(original,user,inventory_id)
        require(original['receipt'] is not None)
        journal=self._read(self.root/(user+'-'+inventory_id+'.json'))
        self.validate(journal,user,inventory_id)
        plan=journal['plan']
        expected=[item|dict(action='preserve' if item['kind']=='documents_disk'
                  and plan['consent']['scope']=='retain_documents' else 'delete') for item in incarnations(original)]
        require(plan['email']==original['evidence']['context'].get('email')
            and plan['inventorySha256']==digest(original)
            and plan['manifestSha256']==original['receipt']['manifest_sha256']
            and plan['resources']==expected
            and all(plan['context'].get(key)==original['evidence']['context'].get(key) for key in PINNED)
            and (expected or plan['context']==original['evidence']['context']))
        return journal
