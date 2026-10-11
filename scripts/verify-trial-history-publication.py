"""Actual controller publication/retention against signed HTTP and disposable SQL.

The shared runner fixture supplies physical Azure/Coder observations and records
synthetic deletes only. No cloud host, provider credential or user file is used.
"""
from datetime import datetime,timezone

from test_workspace_billing import USER
from test_workspace_trial_history_publication import PublicationTests
from workspace_billing import BillingUnavailable
from workspace_billing_power import BillingPower
from workspace_trial_resource_runner import TrialResourceRunner


def verify(db,root,account,at,advance,claim,accept,current,controller,lose):
    test=PublicationTests();test.setUp()
    try:
        c,f,t=test.c,test.f,test.t
        c.configuration['billingControllerId']=controller
        record=c.read(USER)
        record['billingRegistration']['current']['controller_id']=controller
        c._write_record(record)
        epoch=datetime(1970,1,1,tzinfo=timezone.utc)
        def clock(days):
            at(days);elapsed=current[0]-epoch
            f.now=(elapsed.days*86400+elapsed.seconds)*1_000_000+elapsed.microseconds
        clock(6)
        owner=account((USER,record['workspaceId'],record['billingCompute']['instanceId']))
        test.history()
        class TrackedClient:
            def __getattr__(self,name):return getattr(root,name)
            def claim(self,scope,action,request,resource,plan):
                result=root.claim(scope,action,request,resource,plan)
                if result['send_allowed']:t.permits.append((resource,request))
                return result
        power=BillingPower(c,f.accounts,clock=lambda:f.now)
        runner=TrialResourceRunner(c,power,TrackedClient())
        scope=runner._binding(c.read(USER))
        old=root.status(scope);assert old['mode']=='standard'
        lose['operation']='history'
        try:runner.step(USER)
        except BillingUnavailable:pass
        else:raise AssertionError('lost publication response exposed success')
        pending=c.read(USER)['billingTrialHistoryDelivery']
        assert pending['recorded'] is False and c.read(USER).get('operation') is None and t.deletes==[]
        first=pending['request']
        assert db.execute('select count(*) from editorlm_private.trial_workspace_history where id=%s',
            (first['history_id'],)).fetchone()==(1,)
        assert runner.step(USER)=={'action':'wait'}
        recovered=c.read(USER)['billingTrialHistoryDelivery']
        assert recovered['request']==first and recovered['recorded'] is True
        selected=root.status(scope)
        assert selected['mode']=='empty' and selected['case_id']!=old['case_id']
        assert db.execute('select state from editorlm_private.trial_retention_cases where id=%s',
            (old['case_id'],)).fetchone()==('cancelled',)
        notice=advance(selected['case_id'])['notice'];claim(notice['id']);accept(notice['id'])
        clock(7)
        assert runner.step(USER)=={'action':'trial-removing'}
        for _ in range(2):runner.step(USER)
        assert c.read(USER)['billingTrialRemoval']['started'] is True and t.deletes==[]
        for index in range(24):
            # Force each next dispatch to renew history after earlier resources
            # have gone, through real HTTP/SQL rather than a permissive fake.
            clock(7+(index+1)*31/86400)
            if runner.step(USER)['action']=='trial-removed':break
        else:raise AssertionError('history-backed physical removal did not complete')
        assert [row[1] for row in t.deletes]==['vm','os_disk','network','documents_disk','workspace']
        assert db.execute('select state from editorlm_private.trial_retention_cases where id=%s',
            (selected['case_id'],)).fetchone()==('deleted',)
        rows=db.execute('select id::text,observed_at,complete_history from editorlm_private.trial_workspace_history where account_id=%s',
            (owner[0],)).fetchall()
        assert len(rows)>=5 and all(row[2] is True for row in rows),rows
        original=next(row for row in rows if row[0]==first['history_id'])
        assert original[1].astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')==first['observed_at'],(
            original[1].isoformat(),first['observed_at'])
        assert db.execute('select count(*) from auth.users where id=%s',(owner[0],)).fetchone()==(1,)
        print('PASS real controller publication through signed HTTP/SQL recovers lost history unchanged, replans standard to empty, refreshes during partial synthetic removal and retains Auth')
    finally:
        test.doCleanups()
