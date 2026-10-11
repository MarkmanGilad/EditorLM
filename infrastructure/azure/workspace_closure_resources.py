"""Exact-incarnation Azure/Coder observations and bounded deletion dispatch.

Only a durable resource coordinator may call submit. A successful HTTP response
is never resource completion; subsequent authoritative reads must prove it.
"""
from workspace_billing import BillingUnavailable,identifier
from workspace_billing_observer import VM_API,DISK_API,same_resource
from workspace_closure_inventory import NIC_API,digest,require


def check_terminal(value,item,request_id,provider_operation):
    identifier(request_id)
    if item['kind']=='workspace':
        identifier(provider_operation)
        require(isinstance(value,dict) and set(value)=={'provider','status','buildId','workspaceId'}
            and value['provider']=='coder' and value['status'] in {'Failed','Canceled'}
            and value['buildId']==provider_operation and value['workspaceId']==item['id'])
    else:
        from workspace_billing_azure_activity import check_receipt
        require(provider_operation is None)
        check_receipt(value,request_id)


class ClosureResources:
    def __init__(self,inventory):
        self.inventory=inventory
        self.c=inventory.c
        self.target=inventory.target

    def _workspace(self,plan):
        workspace=plan['context']['workspaceId']
        try:status,_,value=self.c.coder.closure_workspace(workspace)
        except Exception:raise BillingUnavailable('closure_provider_unavailable') from None
        require(type(status) is int and status in (200,404))
        if status==404:return None
        require(isinstance(value,dict) and value.get('id')==workspace
            and value.get('owner_id')==plan['context']['coderOwnerId']
            and value.get('template_id')==self.c.configuration['templateId']
            and value.get('name')=='integration-workspace' and type(value.get('deleted')) is bool)
        build=value.get('latest_build')
        require(isinstance(build,dict) and build.get('workspace_id')==workspace and isinstance(build.get('job'),dict))
        identifier(build.get('id'))
        return value

    def observe(self,plan,item):
        if item['kind']=='workspace':
            value=self._workspace(plan)
            if plan['context'].get('coderOnly') is True:
                from workspace_closure_coder_only import inventories
                inventories(self.inventory, plan['context'], absent=value is None or value.get('deleted') is True)
            if value is None:return self._evidence(item,'deleted',{'status':404})
            build=value['latest_build'];state=build.get('status');job=build['job'].get('status')
            if value['deleted'] or state=='deleted':
                require(build.get('transition')=='delete' and job=='succeeded')
                return self._evidence(item,'deleted',{'buildId':build['id'],'job':job})
            require(job in {'succeeded','failed','canceled','pending','running','canceling'})
            if build.get('transition')=='delete' and job in {'failed','canceled'}:
                return self._evidence(item,'failed',{'buildId':build['id'],'job':job})
            return self._evidence(item,'pending' if job in {'pending','running','canceling'} else 'present',
                                  {'buildId':build['id'],'job':job,'state':state})
        api=VM_API if item['kind']=='vm' else NIC_API if item['kind']=='network' else DISK_API
        try:status,_,value=self.c.azure.call('GET',item['id']+api)
        except Exception:raise BillingUnavailable('closure_provider_unavailable') from None
        require(type(status) is int and status in (200,404))
        if status==404:
            require(item['action']=='delete')
            return self._evidence(item,'deleted',{'status':404})
        field='vmId' if item['kind']=='vm' else 'resourceGuid' if item['kind']=='network' else 'uniqueId'
        props=value.get('properties') if isinstance(value,dict) else None
        require(isinstance(props,dict) and same_resource(value.get('id'),item['id'])
            and value.get('location')==self.target.location and props.get(field)==item['identity'])
        tags=value.get('tags') or {}
        require(isinstance(tags,dict) and tags.get('ownerId',plan['accountId'])==plan['accountId']
            and tags.get('workspaceId',plan['context']['workspaceId'])==plan['context']['workspaceId'])
        if item['kind'] in {'vm','documents_disk'}:
            require(tags.get('product')=='EditorLM' and tags.get('ownerId')==plan['accountId']
                and tags.get('workspaceId')==plan['context']['workspaceId'])
        if props.get('provisioningState')=='Deleting':return self._evidence(item,'pending',{'provisioningState':'Deleting'})
        require(props.get('provisioningState')=='Succeeded')
        if item['kind']=='vm':
            require(not value.get('identity') and tags.get('billingInstanceId')==plan['context']['billingCompute']['instanceId'])
            power=[x.get('code') for x in props.get('instanceView',{}).get('statuses',[]) if isinstance(x,dict) and str(x.get('code','')).startswith('PowerState/')]
            require(power==['PowerState/deallocated'])
            storage=props.get('storageProfile',{});data=storage.get('dataDisks')
            expected={r['kind']:r['id'] for r in plan['resources']}
            require(isinstance(data,list) and len(data)==1 and data[0].get('deleteOption')=='Detach'
                and same_resource(data[0].get('managedDisk',{}).get('id'),expected.get('documents_disk')))
            os_disk=storage.get('osDisk',{})
            require(os_disk.get('deleteOption')=='Delete' and same_resource(os_disk.get('managedDisk',{}).get('id'),expected.get('os_disk')))
            network=props.get('networkProfile',{}).get('networkInterfaces')
            require(isinstance(network,list) and len(network)==1 and network[0].get('properties',{}).get('deleteOption')=='Delete'
                and same_resource(network[0].get('id'),expected.get('network')))
            # VM deletion also deletes its attached OS disk and NIC. Pin their
            # physical identities again before that implicit provider action,
            # including the document disk that must be detached intact.
            for linked in plan['resources']:
                if linked['kind'] not in {'os_disk','network','documents_disk'}: continue
                detail=self.inventory._detail(linked['id'],NIC_API if linked['kind']=='network' else DISK_API)
                require(detail is not None)
                properties=detail['properties']
                key='resourceGuid' if linked['kind']=='network' else 'uniqueId'
                require(properties.get(key)==linked['identity'])
                owner_tags=detail.get('tags') or {}
                require(isinstance(owner_tags,dict) and owner_tags.get('ownerId',plan['accountId'])==plan['accountId']
                    and owner_tags.get('workspaceId',plan['context']['workspaceId'])==plan['context']['workspaceId'])
                if linked['kind']=='network':
                    require(same_resource(properties.get('virtualMachine',{}).get('id'),item['id']))
                else:
                    require(same_resource(detail.get('managedBy'),item['id']) and not detail.get('managedByExtended'))
        elif item['kind']=='network':
            require(not props.get('virtualMachine'))
        else:
            require(not value.get('managedBy') and not value.get('managedByExtended'))
            if item['kind']=='documents_disk':
                require(props.get('diskState')=='Unattached' and type(props.get('diskSizeGB')) is int
                    and props['diskSizeGB']>=plan['context']['billingCompute']['diskGiB'])
        return self._evidence(item,'preserved' if item['action']=='preserve' else 'present',
            {'identity':props[field],'etag':value.get('etag'),'provisioningState':props['provisioningState']})

    def _evidence(self,item,state,facts):
        value={'state':state,'evidence_sha256':digest({'id':item['id'],'kind':item['kind'],
            'identity':item['identity'],'state':state,'facts':facts})}
        if item['kind']=='workspace':value['provider_operation_id']=facts.get('buildId')
        return value

    def submit(self,plan,item,request_id,*,retry_operation=None,authorize_send=None):
        require(item['action']=='delete');identifier(request_id)
        # The coordinator has saved the dispatch intent and renewed authority.
        # Recheck this exact incarnation immediately before the provider write.
        observation=self.observe(plan,item)
        if retry_operation is not None:
            identifier(retry_operation)
            require(item['kind']=='workspace')
            if observation['state']=='deleted':return {'status':None,'observation':observation}
            require(observation['state']=='failed' and observation.get('provider_operation_id')==retry_operation)
        elif observation['state']!='present':return {'status':None,'observation':observation}
        # Callers with a one-shot permit obtain it after the potentially slow
        # incarnation reads, immediately before the single provider request.
        if authorize_send is not None: authorize_send()
        try:
            if item['kind']=='workspace':status,_,value=self.c.coder.closure_workspace(item['id'],delete=True)
            else:status,_,value=self.c.azure.delete_billing_resource(item['id'],item['kind'],request_id)
        except Exception:raise BillingUnavailable('closure_delete_outcome_unknown') from None
        require(type(status) is int and 100<=status<=599)
        operation=None
        if item['kind']=='workspace' and 200<=status<300:
            require(isinstance(value,dict) and value.get('workspace_id')==item['id'] and value.get('transition')=='delete')
            operation=identifier(value.get('id'))
            require(operation!=observation.get('provider_operation_id'))
        # Retain a digest, never the provider response containing agent secrets.
        return {'status':status,'evidence_sha256':digest({'status':status,'response':value}),'provider_operation_id':operation}

    def complete(self,plan):
        if plan['context'].get('coderOnly') is True:
            from workspace_closure_coder_only import inventories
            require(plan['resources'] == [dict(id=plan['context']['workspaceId'], kind='workspace',
                identity=plan['context']['workspaceId'], action='delete')])
            proofs = [self.observe(plan, plan['resources'][0])]
            require(proofs[0]['state'] == 'deleted')
            coder, azure = inventories(self.inventory, plan['context'], absent=True)
            return digest({'proofs': proofs, 'coder': coder, 'azure': azure})
        before=self.inventory._associated(self.inventory._collection(),plan['context']) if plan['context'].get('workspaceId') is not None else None
        proofs=[self.observe(plan,item) for item in plan['resources']]
        require(all(p['state']==('preserved' if r['action']=='preserve' else 'deleted') for r,p in zip(plan['resources'],proofs)))
        if plan['context'].get('workspaceId') is not None:
            remaining=self.inventory._associated(self.inventory._collection(),plan['context'])
            require(remaining==before and set(remaining)=={r['id'].casefold() for r in plan['resources'] if r['action']=='preserve'})
        else:
            # Empty closure requires a fresh complete absence observation too.
            from workspace_closure_unprovisioned import UnprovisionedInventory
            reader=UnprovisionedInventory(self.inventory)
            coder=reader._coder(plan['accountId'],plan['email']);azure=reader._azure(plan['accountId'])
            require(reader._coder(plan['accountId'],plan['email'])==coder and reader._azure(plan['accountId'])==azure)
            proofs.append({'state':'absent','evidence_sha256':digest({'coder':coder,'azure':azure})})
        return digest(proofs)

    def terminal_attempt(self,item,request_id,since_us,until_us,*,plan=None,provider_operation=None):
        """Only correlated, complete Activity Log evidence can permit retry."""
        if item['kind']=='workspace':
            if provider_operation is None:return None
            identifier(provider_operation)
            value=self._workspace(plan)
            if value is None:return None
            build=value['latest_build'];state=build['job'].get('status')
            if build['id']!=provider_operation or build.get('transition')!='delete' or state not in {'failed','canceled'}:return None
            result={'provider':'coder','status':'Failed' if state=='failed' else 'Canceled',
                    'buildId':provider_operation,'workspaceId':item['id']}
            check_terminal(result,item,request_id,provider_operation)
            return result
        from workspace_billing_azure_activity import check_receipt
        try:
            result=self.c.azure.read_delete_activity(item['id'],item['kind'],request_id,since_us,until_us)
        except Exception:raise BillingUnavailable('closure_provider_unavailable') from None
        if result is not None:
            try:check_receipt(result,request_id)
            except ValueError:raise BillingUnavailable('closure_provider_evidence_invalid') from None
        return result
