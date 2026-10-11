"""Disposable private-SQL journal tests; no controller or deletion provider."""
from datetime import timedelta
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import psycopg
from psycopg.types.json import Jsonb


def verify(db, account, history, plan, advance, claim, accept, at, current, personal, parameters, name):
    def one(statement, args=()): return db.execute(statement, args).fetchone()[0]
    def rejected(callback, expected):
        try: callback()
        except psycopg.Error as error: assert error.diag.message_primary == expected, error.diag.message_primary
        else: raise AssertionError('expected ' + expected)
    def ready():
        at(6); owner = account(); case = plan(owner, history(owner))['case']
        notice = advance(case['id'])['notice']; claim(notice['id']); accept(notice['id'])
        at(7); assert advance(case['id'])['state'] == 'ready_for_resource_verification'
        history(owner)  # Fresh synthetic full-history evidence at physical verification.
        binding = one('select editorlm_private.credit_closure_binding(%s)', (owner[0],))
        inventory, action = str(uuid4()), str(uuid4())
        disk = '/subscriptions/' + str(uuid4()) + '/resourceGroups/test/providers/Microsoft.Compute/disks/docs'
        manifest = dict(controller_id=binding['controller_id'], workspace_id=owner[1],
                        resources=[dict(id=disk, kind='documents_disk'), dict(id=owner[1], kind='workspace')])
        db.execute('insert into editorlm_private.credit_closure_inventories values(%s,%s,%s,%s,%s,%s,%s,%s)',
            (inventory, owner[0], Jsonb(binding), Jsonb(manifest), 'a'*64, 'b'*64, current[0], current[0]+timedelta(minutes=10)))
        return owner, case, inventory, action, manifest
    def begin(values):
        owner, case, inventory, action, manifest = values
        return one('select editorlm_private.begin_trial_resource_removal(%s,%s,%s,%s)', (case['id'], action, inventory, 'c'*64))
    def permit(values, request=None, resource=None):
        return one('select editorlm_private.claim_trial_resource_removal(%s,%s,%s)',
                   (values[3], request or str(uuid4()), resource or values[4]['resources'][0]['id']))
    def grant(owner):
        db.execute("insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source) "
            "values(%s,%s,%s,1,%s,%s,'admin')", (str(uuid4()), owner[0], personal, current[0], current[0]+timedelta(days=30)))
    def abort(values):
        return one('select editorlm_private.abort_trial_resource_preparation(%s,%s,%s,%s)',
                   (values[1]['id'], values[3], values[2], 'c'*64))
    def hold(owner):
        db.execute('insert into public.editorlm_legal_holds(account_id,reason,actor_id,review_at) values(%s,%s,%s,%s)',
                   (owner[0], 'Synthetic hold', str(uuid4()), current[0]+timedelta(days=1)))

    first = ready(); original = begin(first); assert begin(first) == original
    rejected(lambda: one('select editorlm_private.begin_trial_resource_removal(%s,%s,%s,%s)',
        (first[1]['id'], str(uuid4()), first[2], 'c'*64)), 'trial_removal_conflict')
    rejected(lambda: grant(first[0]), 'trial_resource_removal_pending')
    rejected(lambda: db.execute('update editorlm_private.machine_billing_bindings set disk_gib=32 where account_id=%s',
        (first[0][0],)), 'trial_resource_removal_pending')
    hold(first[0]); assert permit(first)['send_allowed'] is False
    assert one('select count(*) from editorlm_private.trial_resource_permits where action_id=%s', (first[3],)) == 0
    assert one('select editorlm_private.cancel_unused_trial_resource_removal(%s)', (first[3],)) == {'cancelled': True}
    assert one('select editorlm_private.cancel_unused_trial_resource_removal(%s)', (first[3],)) == {'cancelled': True}
    assert permit(first)['send_allowed'] is False
    rejected(lambda: one('select editorlm_private.finish_trial_resource_removal(%s,%s,%s,%s)',
        (first[3], 'c'*64, Jsonb([dict(row, state='deleted') for row in first[4]['resources']]), 'd'*64)),
        'trial_removal_completion_invalid')
    grant(first[0])  # An unused intent can be released without reviving a delete.

    second = ready(); grant(second[0])
    rejected(lambda: begin(second), 'trial_removal_not_ready')
    assert one('select count(*) from editorlm_private.trial_resource_removals where case_id=%s', (second[1]['id'],)) == 0

    third = ready(); begin(third); request = str(uuid4())
    permission = permit(third, request)
    assert permission['send_allowed'] is True and permission['valid_for_seconds'] == 30
    assert permit(third, request)['send_allowed'] is False
    rejected(lambda: permit(third, request, third[0][1]), 'trial_removal_conflict')
    rejected(lambda: permit(third, resource='foreign'), 'trial_removal_resource_invalid')
    at(100)  # A lost permission remains unresolved indefinitely, not cancelled.
    assert one('select editorlm_private.cancel_unused_trial_resource_removal(%s)', (third[3],)) == {'cancelled': False}
    rejected(lambda: grant(third[0]), 'trial_resource_removal_pending')
    hold(third[0]); assert permit(third, resource=third[0][1])['send_allowed'] is False
    results = [dict(row, state='deleted') for row in third[4]['resources']]
    finish = 'select editorlm_private.finish_trial_resource_removal(%s,%s,%s,%s)'
    rejected(lambda: one(finish, (third[3], 'c'*64, Jsonb(results[:-1]), 'd'*64)), 'trial_removal_completion_invalid')
    rejected(lambda: one(finish, (third[3], 'c'*64, Jsonb([dict(row, state='preserved') for row in results]), 'd'*64)),
             'trial_removal_completion_invalid')
    receipt = one(finish, (third[3], 'c'*64, Jsonb(results), 'd'*64))
    assert receipt == one(finish, (third[3], 'c'*64, Jsonb(results), 'd'*64))
    rejected(lambda: one(finish, (third[3], 'c'*64, Jsonb(results), 'e'*64)), 'trial_removal_conflict')
    assert one('select state from editorlm_private.trial_retention_cases where id=%s', (third[1]['id'],)) == 'deleted'
    assert one('select status from public.editorlm_accounts where id=%s', (third[0][0],)) == 'active'
    assert one('select count(*) from auth.users where id=%s', (third[0][0],)) == 1
    grant(third[0])

    expired = ready(); at(8)
    rejected(lambda: begin(expired), 'trial_removal_inventory_invalid')
    receipt = abort(expired)
    assert receipt['aborted'] is True and abort(expired) == receipt
    rejected(lambda: begin(expired), 'trial_removal_aborted')
    assert one('select count(*) from editorlm_private.trial_resource_removals where action_id=%s', (expired[3],)) == 0
    grant(expired[0])
    rejected(lambda: one('select editorlm_private.abort_trial_resource_preparation(%s,%s,%s,%s)',
        (expired[1]['id'], expired[3], expired[2], 'd'*64)), 'trial_removal_conflict')
    unused = ready(); begin(unused)
    assert abort(unused)['aborted'] is True
    rejected(lambda: begin(unused), 'trial_removal_aborted')
    uncertain = ready(); begin(uncertain); permit(uncertain)
    assert abort(uncertain)['aborted'] is False
    assert one('select count(*) from editorlm_private.trial_resource_aborts where action_id=%s', (uncertain[3],)) == 0
    rejected(lambda: grant(uncertain[0]), 'trial_resource_removal_pending')

    for issued in (False, True):
        unsent = ready(); begin(unsent); request = str(uuid4()); resource = unsent[4]['resources'][0]['id']
        if issued: assert permit(unsent, request)['send_allowed'] is True
        args = (unsent[3], request, resource, 'c'*64, 'f'*64)
        statement = 'select editorlm_private.record_trial_resource_non_dispatch(%s,%s,%s,%s,%s)'
        recorded = one(statement, args)
        assert recorded['recorded'] is True and one(statement, args) == recorded
        assert permit(unsent, request)['send_allowed'] is False
        rejected(lambda: one(statement, args[:-1]+('a'*64,)), 'trial_removal_conflict')
        assert abort(unsent)['aborted'] is True
        assert one(statement, args) == recorded
        grant(unsent[0])

    competing_abort = ready(); start_abort = Barrier(2)
    def race_abort(which):
        with psycopg.connect(**parameters, dbname=name, autocommit=True) as connection:
            connection.execute("select set_config('editorlm.test_retention_time',%s,false)", (current[0].isoformat(),))
            start_abort.wait(timeout=10)
            try:
                function = 'begin_trial_resource_removal' if which == 'begin' else 'abort_trial_resource_preparation'
                return connection.execute('select editorlm_private.'+function+'(%s,%s,%s,%s)',
                    (competing_abort[1]['id'], competing_abort[3], competing_abort[2], 'c'*64)).fetchone()[0]
            except psycopg.Error as error:
                assert which == 'begin' and error.diag.message_primary == 'trial_removal_aborted'
                return None
    with ThreadPoolExecutor(max_workers=2) as pool:
        began, aborted = list(pool.map(race_abort, ('begin','abort')))
    assert aborted['aborted'] is True
    rejected(lambda: begin(competing_abort), 'trial_removal_aborted')
    grant(competing_abort[0])

    positive = ready(); begin(positive)
    history(positive[0], project=True)
    assert permit(positive)['send_allowed'] is False
    assert one('select editorlm_private.cancel_unused_trial_resource_removal(%s)', (positive[3],)) == {'cancelled': True}
    competing = ready(); start = Barrier(2)
    def race(which):
        with psycopg.connect(**parameters, dbname=name, autocommit=True) as connection:
            connection.execute("select set_config('editorlm.test_retention_time',%s,false)", (current[0].isoformat(),))
            start.wait(timeout=10)
            try:
                if which == 'removal':
                    connection.execute('select editorlm_private.begin_trial_resource_removal(%s,%s,%s,%s)',
                        (competing[1]['id'], competing[3], competing[2], 'c'*64))
                else:
                    connection.execute("insert into public.editorlm_plan_assignments(id,account_id,plan_id,plan_revision,starts_at,ends_at,source) "
                        "values(%s,%s,%s,1,%s,%s,'admin')", (str(uuid4()), competing[0][0], personal,
                        current[0], current[0]+timedelta(days=30)))
                return which, 'committed'
            except psycopg.Error as error:
                assert error.diag.message_primary in ('trial_removal_not_ready', 'trial_resource_removal_pending')
                return which, error.diag.message_primary
    with ThreadPoolExecutor(max_workers=2) as pool: raced = dict(pool.map(race, ('removal', 'grant')))
    assert list(raced.values()).count('committed') == 1, raced
    if raced['removal'] == 'committed':
        assert one('select editorlm_private.cancel_unused_trial_resource_removal(%s)', (competing[3],)) == {'cancelled': True}
    for role in ('anon','authenticated','service_role','editorlm_account_web','editorlm_payment_worker',
                 'editorlm_payment_monitor','editorlm_trial_notifier'):
        for name in ('begin_trial_resource_removal(uuid,uuid,uuid,text)','claim_trial_resource_removal(uuid,uuid,text)',
                     'cancel_unused_trial_resource_removal(uuid)','abort_trial_resource_preparation(uuid,uuid,uuid,text)',
                     'record_trial_resource_non_dispatch(uuid,uuid,text,text,text)',
                     'finish_trial_resource_removal(uuid,text,jsonb,text)'):
            assert one("select has_function_privilege(%s,%s,'execute')", (role,'editorlm_private.'+name)) is False
    print('PASS trial removal serializes concurrent grants and resource rebinding, rechecks legal/history guards, never reissues the same lost permit, and records physical completion without deleting Auth')
