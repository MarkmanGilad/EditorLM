"""Private prepared-update transaction; machine phase reports never authorize it."""
from copy import deepcopy
import secrets
from uuid import uuid4

from cloud_release_contract import parse, require, verify_failure_recovery
from workspace_billing import admission_current, identifier
from workspace_billing_recovery import installed_trust
from workspace_billing_software import expectations, installation_script

BOUND = ('userId','email','workspaceId','generation','billingCompute','billingDiskInstance',
         'billingBootstrap','billingSoftware','billingActivation','billingRecovery','releaseTrust',
         'billingRelease','billingMaintenance','billingPreparedUpdate','operation','diskId','diskUniqueId',
         'filesystemUuid','diskContract','lifecycle')


def response(output, action):
    prefix='EDITORLM_RELEASE_'+action.upper()+'='
    rows=[line[len(prefix):] for line in str(output).splitlines() if line.startswith(prefix)]
    require(len(rows)==1 and len(rows[0])<=4096,'update_guest_receipt_invalid')
    return parse(rows[0].encode())


class BillingPreparedUpdate:
    def __init__(self, control, provisioner, releases):
        require(control.configuration.get('deploymentTarget')=='dedicated-test' and provisioner.c is control
                and releases.c is control,'update_target_invalid')
        self.c,self.p,self.releases=control,provisioner,releases

    def _same(self, before):
        current=self.c.read(before['userId'])
        require(current is not None and all(current.get(k)==before.get(k) for k in BOUND), 'update_record_changed')
        require(current['billing']['cycle_id']==before['billing']['cycle_id']
                and current['billing']['phase']=='running' and current['billing']['drain'] is False,
                'update_billing_changed')
        proof=self.p.power.observer(current)
        require(proof['power']=='running' and proof['infrastructure_terminal'] is True,'update_machine_unavailable')
        return current

    def _selection(self, assignment, floor):
        require(isinstance(assignment,dict) and set(assignment)=={'schemaVersion','pointer','trust'}
                and type(assignment['schemaVersion']) is int and assignment['schemaVersion']==1,'update_assignment_invalid')
        selected=self.releases._checked(assignment['pointer'],floor)
        require(selected['trust']==assignment['trust'],'update_assignment_invalid')
        return selected

    def _authority(self, record, journal):
        require(journal['binding']==record['billingBootstrap']['binding']==journal['previousSoftware']['binding']
                and journal['binding']['generation']==record['generation']
                and journal['binding']['instanceId']==record['billingCompute']['instanceId']
                and record['billingRelease']==journal['target'],'update_binding_changed')
        selected=self._selection(journal['target'],record.get('releaseTrust'))
        previous=self._selection(journal['previousRelease'],journal['previousSoftware']['trust'])
        _,proof=verify_failure_recovery(selected['manifest'],selected['keyring'],previous['manifest'],previous['keyring'],
            selected['configuration']['trustAnchor'],selected['configuration']['node'],channel='sandbox',
            base=selected['configuration']['base'],failed_state=selected['trust'],previous_state=previous['trust'])
        require(proof==journal['recoveryProof'],'update_authority_changed')
        return selected,previous,proof

    def advance(self,user,agent_token):
        """Return None to keep the installed release, or (decision, selection)."""
        with self.c.lock:
            record=self.releases._record(user)
            journal=record.get('billingPreparedUpdate')
            active=isinstance(journal,dict) and journal.get('phase') in ('installing','recovering','installed','aborting','recovered')
            allowed=user in self.c.configuration.get('updateTestUsers',[]) and user in self.c.configuration.get('updateActivationTestUsers',[])
            if not allowed:return ({'action':'wait'},None) if active else None
        decision=self.p.power.tick(user)
        if decision.get('allow_new_work') is not True:return (decision,None) if active else None
        if not active:
            with self.c.lock:
                record=self.releases._record(user)
                maintenance=record.get('billingMaintenance') or {}; op=maintenance.get('operation') or {}
                software=record.get('billingSoftware') or {}; previous_activation=record.get('billingActivation') or {}
                if (record.get('operation') is not None or record.get('lifecycle')!='active'
                        or installed_trust(record) is None or previous_activation.get('trust')!=software.get('trust')
                        or previous_activation.get('binding')!=software.get('binding')
                        or maintenance.get('binding')!={'generation':record['generation'],'instanceId':record['billingCompute']['instanceId']}
                        or op.get('kind')!='update' or op.get('phase')!='prepared' or op.get('activationStarted') is not False
                        or op.get('generation')!=record['generation'] or op.get('vmId')!=record['billingCompute']['azureVmId']):return None
                previous_boot=(previous_activation.get('evidence') or {}).get('bootId')
            try:
                previous=self.releases.select(user)
                selected=self.releases._checked(op['releasePointer'],record['releaseTrust'])
                require(selected['trust']==op['releaseTrust'] and selected['trust']['highestSequence']>record['releaseTrust']['highestSequence'],
                        'update_candidate_not_new')
                _,proof=verify_failure_recovery(selected['manifest'],selected['keyring'],previous['manifest'],previous['keyring'],
                    selected['configuration']['trustAnchor'],selected['configuration']['node'],channel='sandbox',
                    base=selected['configuration']['base'],failed_state=selected['trust'],previous_state=previous['trust'])
                expected=expectations(selected['checked'],selected['trust'],record,secrets.token_hex(32))
                old_expected=expectations(previous['checked'],previous['trust'],record,expected['nonce'])
                if previous.get('recovery') is not None:old_expected['recovery']=previous['recovery']
                script=installation_script(expected,selected['configuration'],selected['pointer'],action='preflight',
                    previous=old_expected,previous_boot=previous_boot)
                with self.c.lock:self._same(record)
                evidence=response(self.c.azure.command(record['billingCompute']['vmName'],script),'preflight')
                boot=identifier(evidence.get('bootId'))
                checked={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
                checked.update(bootId=boot,manifestSha256=selected['trust']['manifestSha256'],
                    previousManifestSha256=previous['trust']['manifestSha256'],activationState='prepared')
                require(boot!=previous_boot and type(evidence.get('generation')) is int and evidence==checked,'update_guest_receipt_invalid')
            except Exception:
                # No assignment, floor or editor mutation preceded preflight.
                # The ordinary entry path can use the valid installed release.
                return None
            with self.c.lock:
                current=self._same(record)
                if self.p.power.meter.clock()>=current['billing']['coverage_end']:return None
                journal={'schemaVersion':1,'id':str(uuid4()),'phase':'installing','binding':deepcopy(software['binding']),
                    'target':{'schemaVersion':1,'pointer':selected['pointer'],'trust':selected['trust']},
                    'previousRelease':{'schemaVersion':1,'pointer':previous['pointer'],'trust':previous['trust']},
                    'previousSoftware':deepcopy(software),'recoveryProof':proof,'preflight':evidence,
                    'maintenance':deepcopy(maintenance),'previousBootId':previous_boot,'startedAtUs':self.p.power.meter.clock()}
                if current.get('billingPreparedUpdate') is not None:
                    current.setdefault('billingPreparedUpdateHistory',[]).append(current['billingPreparedUpdate'])
                current['billingPreparedUpdate']=journal;current['billingRelease']=deepcopy(journal['target'])
                current.pop('billingRecovery',None);current.pop('billingAdmission',None)
                current.update(bootstrapped=False,status='pending')
                self.c._write_record(current)
        with self.c.lock:
            record=self.releases._record(user);journal=deepcopy(record['billingPreparedUpdate'])
        selected,previous,proof=self._authority(record,journal)
        if journal['phase']=='aborting':return {'action':'activate'},selected
        if journal['phase']=='recovering':return self._recover(user,selected,previous,proof,journal)
        if journal['phase']=='recovered':return {'action':'activate'},self.releases.select(user)
        if journal['phase']=='installed':return {'action':'activate'},selected
        require(journal['phase']=='installing','update_state_invalid')
        try:
            result=self.p.install_software(user,record['email'],agent_token,selected['configuration'],
                selected['manifest'],selected['keyring'],selected['pointer'],prepared=True)
        except Exception:
            # A lost ARM reply may hide a completed installation. Independently
            # inspect it before considering restoration of previous software.
            try:
                result=self.p.verify_software(user,record['email'],agent_token,selected['configuration'],
                    selected['manifest'],selected['keyring'],prepared=True)
            except Exception:
                return self._recover(user,selected,previous,proof,journal)
        if result.get('action')!='activate':return result,None
        with self.c.lock:
            current=self.releases._record(user)
            require(current.get('billingPreparedUpdate')==journal and current.get('operation') is None
                    and current.get('billingSoftware',{}).get('trust')==selected['trust']
                    and current['releaseTrust']==selected['trust'],'update_record_changed')
            current['billingPreparedUpdate']=dict(journal,phase='installed')
            self.c._write_record(current)
        return {'action':'activate'},selected

    def activation_failure(self,user):
        """An uncertain/admitted tunnel is never stopped by an update retry."""
        from workspace_billing_activation import activation_script
        with self.c.lock:
            record=self.releases._record(user);journal=record.get('billingPreparedUpdate') or {}
            operation=record.get('operation') or {}
            if journal.get('phase') not in ('installed','aborting') or operation.get('kind')!='billing-activation':return None
        selected,previous,proof=self._authority(record,journal)
        require(operation.get('trust')==selected['trust'] and operation.get('releaseId')==selected['checked']['releaseId']
                and operation.get('binding')==journal['binding'],'update_activation_changed')
        with self.c.lock:
            current=self._same(record)
            if journal['phase']!='aborting':
                journal=dict(journal,phase='aborting',abortNonce=secrets.token_hex(32),
                             failedSoftware=deepcopy(current['billingSoftware']))
                current['billingPreparedUpdate']=journal;self.c._write_record(current);record=deepcopy(current)
        expected=expectations(selected['checked'],selected['trust'],record,journal['abortNonce'])
        grant={k:operation[k] for k in ('binding','cycleId','expiresAt','funding')};grant['activationId']=operation['id']
        script=activation_script(expected,grant,abort_recovery=proof)
        try:
            evidence=response(self.c.azure.command(record['billingCompute']['vmName'],script),'abort')
            boot=identifier(evidence.get('bootId'))
            checked={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
            checked.update(manifestSha256=selected['trust']['manifestSha256'],activationId=operation['id'],
                cycleId=operation['cycleId'],bootId=boot,activationState='aborted-before-admission')
            require(type(evidence.get('generation')) is int and evidence==checked,'update_guest_receipt_invalid')
        except Exception:
            # The next ordinary activation retry may prove an already-open
            # tunnel healthy. Never infer that a timeout permits rollback.
            return {'action':'wait'},None
        with self.c.lock:
            current=self._same(record)
            journal=dict(journal,phase='recovering',activationAbort=evidence)
            current['billingPreparedUpdate']=journal
            current['operation']={'kind':'billing-software','id':journal['id'],'binding':journal['binding'],
                'trust':selected['trust'],'releaseId':selected['checked']['releaseId'],'nonce':secrets.token_hex(32),'prepared':True}
            current.update(bootstrapped=False,status='pending');current.pop('billingAdmission',None)
            self.c._write_record(current)
        return self._recover(user,selected,previous,proof,journal)

    def _recover(self,user,selected,previous,proof,journal):
        decision=self.p.power.tick(user)
        if decision.get('allow_new_work') is not True:return decision,None
        with self.c.lock:
            record=self.releases._record(user)
            require(record.get('billingPreparedUpdate')==journal
                    and (record.get('operation') or {}).get('kind')=='billing-software'
                    and record.get('releaseTrust')==selected['trust']
                    and record.get('billingSoftware')==journal.get('failedSoftware',journal['previousSoftware']),'update_recovery_pending')
            current=self._same(record)
            if journal['phase']!='recovering':
                journal=dict(journal,phase='recovering')
                current['billingPreparedUpdate']=journal;self.c._write_record(current)
                record=deepcopy(current)
        expected=expectations(previous['checked'],previous['trust'],record,secrets.token_hex(32));expected['recovery']=proof
        if 'activationAbort' in journal:expected['activationAbort']=journal['activationAbort']
        script=installation_script(expected,previous['configuration'],None,action='recover')
        evidence=response(self.c.azure.command(record['billingCompute']['vmName'],script),'recover')
        checked={k:expected[k] for k in ('nonce','generation','vmId','releaseId')}
        checked.update(manifestSha256=previous['trust']['manifestSha256'],failedManifestSha256=selected['trust']['manifestSha256'],
            activationState='restored',componentsVerified=len(expected['components']),
            filesVerified=sum(c['inventory']['files'] for c in expected['components']))
        require(all(type(evidence.get(k)) is int for k in ('generation','componentsVerified','filesVerified'))
                and evidence==checked,'update_guest_receipt_invalid')
        with self.c.lock:
            current=self._same(record)
            current['billingSoftware']=deepcopy(journal['previousSoftware'])
            current['billingRecovery']={'schemaVersion':1,'updateId':journal['id'],'binding':deepcopy(journal['binding']),
                'previousRelease':deepcopy(journal['previousRelease']),'proof':proof,'evidence':evidence,
                'verifiedAtUs':self.p.power.meter.clock()}
            require(installed_trust(current)==previous['trust'],'update_recovery_invalid')
            current['operation']=None;current['billingPreparedUpdate']=dict(journal,phase='recovered')
            current.update(bootstrapped=False,status='pending');current.pop('billingAdmission',None)
            self.c._write_record(current)
        return {'action':'activate'},self.releases.select(user)

    def finish(self,user):
        """Only independently admitted services complete the maintenance lease."""
        with self.c.lock:
            record=self.releases._record(user);journal=record.get('billingPreparedUpdate') or {}
            if journal.get('phase') not in ('installed','aborting','recovered'):return False
            activation=record.get('billingActivation') or {};maintenance=record.get('billingMaintenance')
            require(activation.get('trust')==installed_trust(record) and activation.get('binding')==journal['binding']
                    and (activation.get('evidence') or {}).get('bootId')!=journal['previousBootId']
                    and activation.get('verifiedAtUs',-1)>=journal['startedAtUs']
                    and admission_current(record,self.p.power.meter.clock()) and maintenance==journal['maintenance'],
                    'update_admission_pending')
            op=maintenance['operation']
            last={k:op[k] for k in ('releaseId','manifestSha256','sequence','generation','vmId','reportNumber','tokenHash')}
            last.update(phase='rolled_back' if journal['phase']=='recovered' else 'complete',
                        independentlyVerifiedAt=self.p.power.meter.clock()/1000000)
            current=self._same(record);current['billingMaintenance']=dict(maintenance,operation=None,lastUpdate=last)
            current['billingPreparedUpdate']=dict(journal,phase='complete',outcome=last['phase'],
                                                completedAtUs=self.p.power.meter.clock())
            self.c._write_record(current)
            return True
