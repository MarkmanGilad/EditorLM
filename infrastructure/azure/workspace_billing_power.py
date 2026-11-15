"""Durable credit admission and Azure create/start dispatch for fresh records.

Uses the controller's existing operation fence, record writer and Azure client.
Provider uncertainty is reconciled by observation, never by blindly repeating a
power request. Shutdown/draining belongs to the existing lifecycle coordinator.
"""
from copy import deepcopy
import hashlib
import json
import re
from uuid import uuid4

from workspace import template
from workspace_billing import MachineBilling, BillingDenied, BillingUnavailable, BillingStateError, identifier
from workspace_billing_observer import MachineObserver, new_compute_intent, DEPLOYMENT_API
from workspace_registration import MachineRegistration, registered_binding, registration_state
from workspace_billing_azure_operation import capture_monitor, check_monitor, retry_delay, terminal_status
from workspace_billing_azure_activity import check_receipt as check_activity_receipt
from workspace_disk_growth import DiskGrowth
from workspace_billing_idle_policy import IdlePolicies
from workspace_compute_change import ComputeChange


def require(condition):
    if not condition:
        raise BillingStateError('billing_power_operation_invalid')


def digest(request):
    return hashlib.sha256(json.dumps(request,sort_keys=True,separators=(',',':')).encode()).hexdigest()


class BillingPower:
    def __init__(self, control, client, *, clock=None):
        self.c,self.client=control,client
        self.observer=MachineObserver(control)
        self.meter=MachineBilling(control,client,self.observer,clock=clock)
        self.registration=MachineRegistration(control,client,self.observer)

    def _record(self, user):
        record=self.c.read(identifier(user))
        require(isinstance(record,dict) and record.get('userId')==user)
        identifier(record.get('workspaceId')); identifier(record.get('coderOwnerId'))
        return record

    def _operation(self, record):
        operation=record.get('operation')
        if operation is None: return None
        if record.get('billingSoftwareCleanupWake') is not None:
            from workspace_software_cleanup_wake import checked_wake
            checked_wake(record)
        fields={'kind','id','instanceId','cycleId','action','phase','request','requestSha256','responseCode'}
        require(isinstance(operation,dict) and fields<=set(operation)<=fields|{'monitor','activity'})
        require(operation['kind']=='billing-power' and operation['action'] in ('create','start')
                and operation['phase'] in ('prepared','submitted','accepted','rejected'))
        identifier(operation['id']); identifier(operation['instanceId']); identifier(operation['cycleId'])
        require(operation['instanceId']==record['billingCompute']['instanceId']
                and operation['cycleId']==record['billing']['cycle_id']
                and isinstance(operation['request'],dict) and operation['requestSha256']==digest(operation['request']))
        code=operation['responseCode']
        require(code is None or type(code) is int and 100<=code<=599)
        if 'monitor' in operation:
            require(operation['action']=='start' and operation['phase']=='accepted' and code==202)
            try: check_monitor(operation['monitor'],self.observer.target)
            except ValueError: raise BillingStateError('billing_power_operation_invalid') from None
        if 'activity' in operation:
            activity=operation['activity']
            require(operation['action']=='start' and operation['phase']!='prepared'
                    and isinstance(activity,dict) and set(activity)=={'sinceUs','nextPollUs','receipt'}
                    and type(activity['sinceUs']) is int and type(activity['nextPollUs']) is int
                    and 0<=activity['sinceUs']<=activity['nextPollUs']<2**63)
            if activity['receipt'] is not None:
                try: check_activity_receipt(activity['receipt'],operation['id'])
                except ValueError: raise BillingStateError('billing_power_operation_invalid') from None
        return deepcopy(operation)

    def _save(self, record, value, expected):
        if value is None and record.get('billingSoftwareCleanupWake') is not None:
            from workspace_software_cleanup_wake import restore_after_power
            return restore_after_power(self,record,expected)
        record['operation']=deepcopy(value)
        self.c.save_billing_power(record,expected)

    def _request(self, record, action):
        compute=record['billingCompute']
        root=self.observer.target.scope+'/providers/'
        if action=='start':
            require(compute['azureVmId'] is not None)
            return {'method':'POST','path':root+'Microsoft.Compute/virtualMachines/'+compute['vmName']+'/start?api-version=2024-03-01','body':None}
        require(action=='create' and compute['azureVmId'] is None)
        restore={}
        if any(key in record for key in ('diskId','diskUniqueId','filesystemUuid','diskContract')):
            retained=self.observer.retained_binding(record)
            require(record.get('lifecycle')=='restoring' and record.get('bootstrapped') is False)
            restore={'existing_disk':retained,'filesystem_uuid':record['filesystemUuid']}
        configuration=self.c.configuration
        image_prefix=root+'Microsoft.Compute/galleries/'+self.observer.target.gallery+'/images/editorlmWorkspace/versions/'
        image=configuration.get('imageVersionId')
        require(isinstance(image,str) and image.startswith(image_prefix)
                and re.fullmatch(r'\d+\.\d+\.\d+',image[len(image_prefix):]))
        key=configuration.get('sshPublicKey')
        require(isinstance(key,str) and 30<=len(key)<=8192 and key.startswith('ssh-') and '\n' not in key and '\r' not in key)
        parameters={'workspaceName':compute['vmName'],'imageVersionId':image,'sshPublicKey':key,
                    'ownerId':record['userId'],'workspaceId':record['workspaceId']}
        body={'properties':{'mode':'Incremental',
                           'template':template(billing={key:compute[key] for key in ('instanceId','vmSize','diskGiB')},**restore),
                           'parameters':{key:{'value':value} for key,value in parameters.items()}}}
        return {'method':'PUT','path':root+'Microsoft.Resources/deployments/'+compute['deploymentName']+DEPLOYMENT_API,'body':body}

    def _fresh_resources(self, record):
        # A partially created/orphaned resource needs reconciliation; an empty
        # VM name is not permission to overwrite its data, OS disk or NIC.
        root=self.observer.target.scope+'/providers/'
        name=record['billingCompute']['vmName']
        restoring='diskId' in record
        if restoring:
            disk=self.observer.retained_disk(record,detached=True)
            require(disk['properties']['diskSizeGB']==record['billingCompute']['diskGiB'])
        for kind,suffix,version in (('Microsoft.Compute/disks/','-data','2024-03-02'),
                                    ('Microsoft.Compute/disks/','-os','2024-03-02'),
                                    ('Microsoft.Network/networkInterfaces/','-nic','2024-05-01')):
            if restoring and suffix=='-data': continue
            status,_=self.observer._get(root+kind+name+suffix+'?api-version='+version)
            if status!=404: raise BillingStateError('billing_existing_resource_requires_reconciliation')

    def _prepare_restore(self, user, owner_token):
        # Archive itself remains owned by the shared lifecycle. Only its
        # completed retained-disk contract can authorize a new incarnation.
        record,proof,_,billing=self.meter._load(user)
        require(record.get('lifecycle')=='archived' and record.get('bootstrapped') is False)
        if (proof['power']!='absent' or not proof['operation_terminal'] or billing is None
                or billing['phase']!='closed' or any(billing.get(key) for key in ('current','pending','queue'))):
            return {'action':'wait'}
        registration=registration_state(record,self.observer.controller)
        if registration['pending'] is not None or registration['current'] is None: return {'action':'wait'}
        require(registration['current']['instance_id']==record['billingCompute']['instanceId'])
        generation=record.get('generation')
        require(type(generation) is int and 1<=generation<2147483647)
        try:
            disk=self.observer.retained_disk(record,detached=True)
            offer=self.client.provisioning_offer(owner_token)
            from workspace_disk_observation import publish_disk_observation
            publish_disk_observation(self.client,self.observer.controller,record,proof)
        except BillingDenied: return {'action':'denied'}
        except BillingUnavailable: return {'action':'wait'}
        compute=new_compute_intent(record,offer,self.c.configuration)
        if compute['diskGiB']>disk['properties']['diskSizeGB']:
            return {'action':'configure','reason':'retained_disk_size','offer':deepcopy(offer)}
        # A reduced logical quota never shrinks or replaces the retained disk.
        compute['diskGiB']=disk['properties']['diskSizeGB']
        previous=deepcopy(record['billingCompute'])
        history=record.setdefault('billingComputeHistory',[])
        require(isinstance(history,list))
        history.append(previous)
        record.update(billingCompute=compute,vmName=compute['vmName'],generation=generation+1,
                      lifecycle='restoring',bootstrapped=False,status='pending')
        self.c.save_billing_restore(record,previous)
        return {'action':'prepared'}

    def _unchanged_stopped_machine(self, record, owner_token):
        # Share one observation only within this locked, read-only decision.
        # Admission and dispatch take new observations across their write fences.
        compute = record.get('billingCompute') or {}
        billing = record.get('billing') or {}
        if (record.get('diskContract') != 1 or not compute.get('azureVmId')
                or record.get('lifecycle') in {'archived', 'restoring'}
                or billing.get('phase') != 'closed' or any(billing.get(k) for k in ('current', 'pending', 'queue'))):
            return None
        proof = self.observer(record)
        if (proof['power'] != 'deallocated' or not proof['operation_terminal']
                or registered_binding(record, proof, self.observer.controller) is None):
            return None
        offer = self.client.provisioning_offer(owner_token)
        selected = new_compute_intent(record, offer, self.c.configuration)
        if (selected['resource'] == compute['resource'] and selected['vmSize'] == compute['vmSize']
                and selected['diskGiB'] <= compute['diskGiB']):
            return proof
        return None

    def launch(self, user, owner_token):
        with self.c.lock:
            record=self._record(user)
            operation=record.get('operation')
            if operation is not None:
                if isinstance(operation,dict) and operation.get('kind')=='billing-compute-change':
                    changed=ComputeChange(self).advance(user,owner_token)
                    if changed['action']!='configured':return changed
                    return self.launch(user,owner_token)
                if isinstance(operation,dict) and operation.get('kind')=='billing-disk-grow':
                    grown=DiskGrowth(self).advance(user,owner_token)
                    if grown['action']!='grown':return grown
                    return self.launch(user,owner_token)
                if not isinstance(operation,dict) or operation.get('kind')!='billing-power': return {'action':'wait'}
                return self.tick(user)
            try:
                bound_proof = self._unchanged_stopped_machine(record, owner_token)
            except BillingDenied: return {'action':'denied'}
            except BillingUnavailable: return {'action':'wait'}
            if bound_proof is None:
                changed=ComputeChange(self).prepare(user,owner_token)
                if changed is not None:
                    if changed['action']!='configured':return changed
                    record=self._record(user)
                grown=DiskGrowth(self).prepare(user,owner_token)
                if grown is not None:
                    if grown['action']!='grown':return grown
                    record=self._record(user)
                if record.get('lifecycle')=='archived':
                    restored=self._prepare_restore(user,owner_token)
                    if restored['action']!='prepared': return restored
                    record=self._record(user)
                if 'billingCompute' not in record:
                    try:
                        offer=self.client.provisioning_offer(owner_token)
                    except BillingDenied: return {'action':'denied'}
                    except BillingUnavailable: return {'action':'wait'}
                    record['billingCompute']=new_compute_intent(record,offer,self.c.configuration)
                    require(record.get('vmName')==record['billingCompute']['vmName'])
                    self.c.save_billing_fields(record,{'billingCompute'})
                proof=self.observer(record)
            else:
                proof = bound_proof
            if proof['power']=='running': return self.tick(user)
            last=record.get('billingPowerLast') or {}
            billing=record.get('billing') or {}
            if last.get('result') in ('rejected','stopped') and last.get('cycleId')==billing.get('cycle_id') and billing.get('phase')!='closed':
                return self.tick(user)
            if (proof['power']=='absent' and last.get('action')=='create'
                    and last.get('instanceId')==record['billingCompute']['instanceId']
                    and last.get('deploymentState') in ('Failed','Canceled')):
                retry=self._prepare_failed_create(user,owner_token)
                if retry['action']!='prepared': return retry
                record=self._record(user)
            if bound_proof is None:
                registered=self.registration.register(user,owner_token)
                if registered['action']!='bound': return registered
                record=self._record(user); proof=self.observer(record)
            if proof['power'] not in ('absent','deallocated') or not proof['operation_terminal']: return {'action':'wait'}
            action='create' if proof['power']=='absent' else 'start'
            try:
                request=self._request(record,action)
                if action=='create': self._fresh_resources(record)
            except BillingUnavailable: return {'action':'wait'}
            admission=self.meter.authorize_start(user)
            if admission['action']!='start': return admission
            record=self._record(user)
            if action=='create':
                from workspace_warm_pool_admission import select as select_warm
                selected=select_warm(self,user)
                if selected is not None:return selected
            operation={'kind':'billing-power','id':str(uuid4()),'instanceId':record['billingCompute']['instanceId'],
                       'cycleId':admission['cycle_id'],'action':action,'phase':'prepared','request':request,
                       'requestSha256':digest(request),'responseCode':None}
            self._save(record,operation,None)
            return self._dispatch(user)

    def _dispatch(self, user):
        record=self._record(user); operation=self._operation(record)
        require(operation is not None and operation['phase']=='prepared')
        proof=self.observer(record)
        if (proof['power']!=('absent' if operation['action']=='create' else 'deallocated')
                or not proof['infrastructure_terminal']): return {'action':'reconcile'}
        require(registered_binding(record,proof,self.observer.controller) is not None)
        require(operation['request']==self._request(record,operation['action']))
        try:
            if operation['action']=='create': self._fresh_resources(record)
            # Fetch before dispatch; a first account outage cannot leave a
            # running environment without an authenticated safe-idle policy.
            IdlePolicies(self.c,self.client).read(user,require_fresh=True)
            hold=record['billing']['current']
            require(isinstance(hold,dict) and hold.get('start') is None)
            MachineBilling._receipt(hold['intent'],hold['receipt'],'reserved')
            admission=self.client.admit(user,hold['intent']['id'])
            if (not isinstance(admission,dict) or type(admission.get('hour_number')) is not int
                    or admission.get('admitted') is not True or admission!=dict(hold['intent'],admitted=True)):
                raise BillingUnavailable('billing_admission_invalid')
        except BillingDenied:
            return self._finish_operation(user,operation,'rejected')
        except BillingUnavailable: return {'action':'wait'}
        # A crash on either side of the network call resumes only observation.
        # Neither a 404 nor a timeout proves that a submitted request was absent.
        submitted=dict(operation,phase='submitted')
        if operation['action']=='start':
            now=self.meter.clock()
            submitted['activity']={'sinceUs':now,'nextPollUs':now+60_000_000,'receipt':None}
        self._save(record,submitted,operation)
        request=submitted['request']
        try:
            if operation['action']=='start':
                status,headers,_=self.c.azure.start_billing_vm(record['billingCompute']['vmName'],operation['id'])
            else:
                status,headers,_=self.c.azure.call(request['method'],request['path'],request['body'])
        except Exception: return {'action':'reconcile'}
        record=self._record(user)
        if type(status) is not int or not 100<=status<=599: return {'action':'reconcile'}
        if status in (200,201,202,204): phase='accepted'
        elif 400<=status<500 and status not in (408,409,429): phase='rejected'
        else: return {'action':'reconcile'}
        received=dict(submitted,phase=phase,responseCode=status)
        if operation['action']=='start' and status==202:
            monitor=capture_monitor(headers,self.observer.target,self.meter.clock())
            if monitor is not None: received['monitor']=monitor
        self._save(record,received,submitted)
        return self.tick(user)

    def _poll_start(self, user, operation):
        monitor=operation.get('monitor')
        if not monitor or monitor['state']!='pending' or self.meter.clock()<monitor['nextPollUs']:
            return operation
        # Persist the throttle before I/O. A failed poll/crash cannot cause a
        # request storm, and a missing response never becomes a failed start.
        pending=deepcopy(operation)
        pending['monitor']['nextPollUs']=self.meter.clock()+15_000_000
        self._save(self._record(user),pending,operation)
        try: status,headers,body=self.c.azure.poll_compute_operation(monitor['url'])
        except Exception: return pending
        checked=deepcopy(pending)
        checked['monitor']['state']=terminal_status(monitor['kind'],status,body) or 'pending'
        checked['monitor']['nextPollUs']=self.meter.clock()+retry_delay(headers)
        self._save(self._record(user),checked,pending)
        return checked

    def _poll_start_activity(self, user, operation):
        activity=operation.get('activity')
        if not activity or activity['receipt'] is not None or self.meter.clock()<activity['nextPollUs']:
            return operation
        now=self.meter.clock(); pending=deepcopy(operation)
        pending['activity']['nextPollUs']=now+60_000_000
        record=self._record(user)
        self._save(record,pending,operation)
        try:
            receipt=self.c.azure.read_start_activity(record['billingCompute']['vmName'],operation['id'],activity['sinceUs'],now)
            if receipt is None: return pending
            check_activity_receipt(receipt,operation['id'])
        except Exception: return pending
        checked=deepcopy(pending); checked['activity']['receipt']=deepcopy(receipt)
        self._save(self._record(user),checked,pending)
        return checked

    def _prepare_failed_create(self, user, owner_token):
        record,proof,_,billing=self.meter._load(user)
        if (proof['power']!='absent' or not proof['operation_terminal']
                or proof.get('deployment_state') not in ('Failed','Canceled')
                or billing is None or billing['phase']!='closed'
                or any(billing.get(key) for key in ('current','pending','queue'))
                or record['billingCompute']['azureVmId'] is not None):
            return {'action':'reconcile'}
        registration=registration_state(record,self.observer.controller)
        if registration['pending'] is not None: return {'action':'wait'}
        try:
            # Never overwrite orphaned OS/data disks or NICs. Restores retain
            # only their already verified, detached personal disk.
            self._fresh_resources(record)
            offer=self.client.provisioning_offer(owner_token)
        except BillingDenied: return {'action':'denied'}
        except BillingUnavailable: return {'action':'wait'}
        compute=new_compute_intent(record,offer,self.c.configuration)
        if 'diskId' in record and compute['diskGiB']!=record['billingCompute']['diskGiB']:
            return {'action':'configure','reason':'retained_disk_size','offer':deepcopy(offer)}
        previous=deepcopy(record['billingCompute'])
        # A new deployment name prevents the old terminal failure from being
        # mistaken for the outcome of the retry. Register and reserve anew.
        record['billingCompute']=compute
        history=record.setdefault('billingComputeHistory',[])
        require(isinstance(history,list))
        history.append(previous)
        self.c.save_billing_create_retry(record,previous)
        return {'action':'prepared'}

    def _finish_operation(self, user, operation, result, *, deployment_state=None):
        record=self._record(user)
        record['billingPowerLast']={key:operation[key] for key in ('id','instanceId','cycleId','action','requestSha256')}
        record['billingPowerLast'].update(result=result,responseCode=operation['responseCode'])
        if operation.get('monitor'):
            record['billingPowerLast']['azureOperationStatus']=operation['monitor']['state']
        if (operation.get('activity') or {}).get('receipt'):
            record['billingPowerLast']['azureActivityReceipt']=deepcopy(operation['activity']['receipt'])
        if deployment_state is not None:
            require(operation['action']=='create' and deployment_state in ('Failed','Canceled'))
            record['billingPowerLast']['deploymentState']=deployment_state
        self._save(record,None,operation)
        # If this call crashes, the durable terminal receipt makes the next tick
        # finish the same financial cycle before any later launch is admitted.
        return self.meter.tick(user,failed_start=result in ('rejected','stopped'))

    def tick(self, user):
        with self.c.lock:
            record=self._record(user)
            if (record.get('operation') or {}).get('kind')=='billing-warm':
                # The assignment keeps its first hold while the canonical VM
                # remains absent; only the handoff owns this operation fence.
                return {'action':'wait'}
            if (record.get('operation') or {}).get('kind')=='billing-closure':return {'action':'closed'}
            if (record.get('operation') or {}).get('kind')=='billing-archive':return {'action':'archiving'}
            if (record.get('operation') or {}).get('kind')=='billing-trial-removal':return {'action':'trial-removing'}
            if (record.get('operation') or {}).get('kind')=='billing-compute-change':return ComputeChange(self).advance(user)
            if (record.get('operation') or {}).get('kind')=='billing-disk-grow':return DiskGrowth(self).advance(user)
            if record.get('lifecycle')=='archived':return {'action':'archived'}
            if record.get('operation') is not None:
                require(isinstance(record['operation'],dict))
                if record['operation'].get('kind')!='billing-power':
                    # Existing maintenance/transfer ownership blocks dispatch,
                    # not measurement and renewal of an already running VM.
                    return self.meter.tick(user)
            operation=self._operation(record)
            if operation is None:
                last=record.get('billingPowerLast') or {}; billing=record.get('billing') or {}
                failed=last.get('result') in ('rejected','stopped') and last.get('cycleId')==billing.get('cycle_id')
                return self.meter.tick(user,failed_start=failed)
            proof=self.observer(record)
            if proof['power']=='running':
                result=self.meter.tick(user)
                if proof['infrastructure_terminal']:
                    return self._finish_operation(user,operation,'running')
                return result
            if operation['phase']=='prepared': return self._dispatch(user)
            if operation['action']=='start' and operation['phase'] in ('submitted','accepted'):
                if operation.get('monitor'):
                    operation=self._poll_start(user,operation)
                    outcome=operation['monitor']['state']
                else:
                    if operation['responseCode']==200:
                        outcome='Succeeded'
                    else:
                        operation=self._poll_start_activity(user,operation)
                        outcome=((operation.get('activity') or {}).get('receipt') or {}).get('status','pending')
                if outcome!='pending':
                    # Observe again AFTER terminal evidence; the power state
                    # read before polling may have changed while Azure worked.
                    proof=self.observer(self._record(user))
                    if proof['power']=='running':
                        if proof['infrastructure_terminal']:
                            return self._finish_operation(user,operation,'running')
                        return self.meter.tick(user)
                    if proof['power']=='deallocated' and proof['infrastructure_terminal']:
                        return self._finish_operation(user,operation,'stopped' if outcome=='Succeeded' else 'rejected')
            if (operation['action']=='create' and proof.get('deployment_state') in ('Failed','Canceled')
                    and proof['power'] in ('absent','deallocated') and proof['infrastructure_terminal']):
                return self._finish_operation(user,operation,'rejected',deployment_state=proof['deployment_state'])
            if (operation['phase']=='rejected' and proof['power'] in ('absent','deallocated')
                    and proof['infrastructure_terminal']):
                return self._finish_operation(user,operation,'rejected')
            return {'action':'reconcile'}
