"""Offline operator diagnosis of saved closure state, never mutation authority.

No credentials, HTTP clients, lease creation, threads or provider reads are
constructed. Every result is labelled as saved evidence, not current cloud state.
"""
import argparse
import json
from pathlib import Path
import threading
from types import SimpleNamespace

from workspace_billing import identifier
from workspace_billing_runtime import checked_configuration,directory,protected_json
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_closure_execution import ClosureExecutionPreparation
from workspace_closure_inventory import digest,require
from workspace_closure_runner import ClosureRunner
from workspace_resource_steps import MAX_ATTEMPTS
from workspace_billing_observer import MachineObserver
from workspace_target import target
from workspace_trial_resource_runner import TrialResourceRunner


class OfflineResources:
    def __getattr__(self,name):raise ValueError('closure_inspection_is_read_only')


def step_report(journal):
    return [dict(kind=row['resource']['kind'],resourceId=row['resource']['id'],
        physicalId=row['resource']['identity'],action=row['resource']['action'],state=row['state'],
        requestId=row['requestId'],submittedAtUs=row['submittedAtUs'],responseCode=row['responseCode'],
        providerOperationId=row['providerOperationId'],failedAttempts=row['failedAttempts'])
        for row in journal['steps']] if journal is not None else []


def next_resource_action(steps, caller):
    current=next((row for row in steps if row['state']!='done'),None)
    if current is None:return caller+'_continue_to_reconcile_completion'
    if current['state']=='rejected':return 'operator_review_rejected_request'
    if current['state'] in {'submitted','accepted'}:return 'inspect_provider_operation_without_resending'
    if len(current['failedAttempts'])>=MAX_ATTEMPTS:return 'operator_review_attempt_limit'
    if current['state']=='retryable':return caller+'_continue_after_recorded_terminal_failure'
    return caller+'_continue_with_fresh_'+('consent_and_identity_checks' if caller=='owner' else 'retention_and_identity_checks')


class ClosureInspection:
    def __init__(self,configuration,root):
        configuration=checked_configuration(configuration)
        root=directory(Path(root),create=False)
        self.control=SimpleNamespace(configuration=configuration,root=root,lock=threading.RLock(),
            read=lambda user:protected_json(root/(identifier(user)+'.json'),131072))
        inventory=ClosureInventoryDelivery(self.control,None,None,read_only=True)
        self.preparation=ClosureExecutionPreparation(inventory,read_only=True)
        self.runner=ClosureRunner(self.preparation,OfflineResources())

    def inspect(self,user,inventory):
        user=identifier(user);inventory=identifier(inventory)
        prepared=self.preparation.recorded_plan(user,inventory)
        record=self.runner._fence(prepared)
        path=self.preparation.root/(user+'-'+inventory+'.progress.json')
        journal=self.preparation._read(path)
        if journal is not None:self.runner._validate(journal,prepared)
        steps=step_report(journal)
        if journal is not None and journal['receipt'] is not None:
            completed=(record.get('lifecycle')=='closed' and record.get('status')=='closed'
                and record.get('computeReserved') is False and record.get('bootstrapped') is False and record.get('vmName') is None)
            next_action='no_resource_action' if completed else 'restart_controller_to_finish_local_acknowledgement'
        else:
            next_action=next_resource_action(steps,'owner')
        # The running controller may change files while this independent tool
        # reads them. Refuse an inconsistent combination, without taking a lock
        # or modifying the live controller's admission/lifecycle state.
        require(self.preparation.recorded_plan(user,inventory)==prepared
            and self.preparation._read(path)==journal and self.control.read(user)==record)
        return dict(schemaVersion=1,evidenceSource='saved_controller_journal',controllerId=prepared['plan']['controllerId'],
            accountId=user,inventoryId=inventory,actionId=prepared['plan']['consent']['action_id'],
            scope=prepared['plan']['consent']['scope'],planSha256=prepared['planSha256'],
            journalSha256=digest(journal) if journal is not None else None,
            localStatus=record.get('lifecycle'),receiptRecorded=journal is not None and journal['receipt'] is not None,
            steps=steps,nextAction=next_action)


class TrialRemovalInspection:
    """The same offline tool, using the trial runner's actual journal contract.

    This deliberately has no live worker registry or provider client. Reported
    state is saved evidence only, never permission to continue a deletion.
    """
    def __init__(self,configuration,root):
        configuration=checked_configuration(configuration)
        root=directory(Path(root),create=False)
        self.control=SimpleNamespace(configuration=configuration,root=root,lock=threading.RLock(),jobs={},
            azure=SimpleNamespace(scope=target(configuration).scope),
            read=lambda user:protected_json(root/(identifier(user)+'.json'),131072))
        power=SimpleNamespace(c=self.control,observer=MachineObserver(self.control),client=OfflineResources())
        self.runner=TrialResourceRunner(self.control,power,client=OfflineResources())
        self.runner.resources=OfflineResources()

    def inspect(self,user,action):
        user=identifier(user);action=identifier(action)
        record=self.control.read(user)
        journal=record.get('billingTrialRemoval')
        self.runner._validate(journal)
        require(journal['id']==action and journal['plan']['accountId']==user)
        require(self.runner._fence(user,journal)==record)
        steps=step_report(journal)
        if journal['recorded']:next_action='no_resource_action'
        elif journal['pendingNonDispatch'] is not None:next_action='controller_resume_saved_non_dispatch_receipt'
        elif journal['abortRequested']:next_action='controller_reconcile_abort_receipt'
        elif not journal['started']:next_action='controller_resume_retention_preparation'
        elif journal['completion'] is not None:next_action='controller_reconcile_completion_receipt'
        else:next_action=next_resource_action(steps,'controller')
        # Refuse a mixed snapshot. No locks or writes are applied to the running
        # controller, and no claim is made about its current in-memory jobs.
        require(self.control.read(user)==record)
        pending=journal['pendingNonDispatch']
        return dict(schemaVersion=1,evidenceSource='saved_controller_journal',purpose='trial-resource-removal',
            controllerId=journal['plan']['controllerId'],accountId=user,actionId=action,
            caseId=journal['plan']['caseId'],inventoryId=journal['plan']['inventoryId'],
            planSha256=journal['planSha256'],journalSha256=digest(journal),localStatus=record.get('lifecycle'),
            receiptRecorded=journal['recorded'],abortRequested=journal['abortRequested'],abortRecorded=journal['aborted'],
            pendingNonDispatchEvidence=None if pending is None else {key:pending[key]
                for key in ('requestId','resourceId','evidenceSha256')},steps=steps,nextAction=next_action)


def main(argv=None):
    parser=argparse.ArgumentParser(description='Read saved closure or trial-removal evidence only; no provider calls or changes')
    parser.add_argument('--configuration',default='/etc/editorlm-billing/controller.json')
    parser.add_argument('--state',default='/srv/editorlm/billing-workspaces')
    parser.add_argument('--account',required=True)
    mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--inventory')
    mode.add_argument('--trial-removal')
    args=parser.parse_args(argv)
    try:
        reader=TrialRemovalInspection if args.trial_removal is not None else ClosureInspection
        inspection=reader(protected_json(Path(args.configuration),16384),Path(args.state))
        result=inspection.inspect(args.account,args.trial_removal if args.trial_removal is not None else args.inventory)
    except Exception:
        print(json.dumps({'error':'closure_inspection_unavailable'}));return 1
    print(json.dumps(result,sort_keys=True));return 0


if __name__=='__main__':raise SystemExit(main())
