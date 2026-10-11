"""Real local SQL request, worker read and immutable audit recovery."""
from uuid import uuid4

from account_gateway import AccountFault
from adjustment_recheck import AdjustmentRecheck, recheck_arguments


def verify_adjustment_recheck(db, current, worker, store, enqueue, snapshot, authorized):
    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]

    class Gateway:
        ledger_unit = 'microcredits'
        lost = False

        def _rpc(self, name, token, args):
            assert token == 'recheck-probe'
            names = {'admin_preview_editorlm_adjustment_recheck': ('p_environment', 'p_adjustment'),
                     'admin_request_editorlm_adjustment_recheck': ('p_environment', 'p_adjustment', 'p_preview_sha256', 'p_action_id', 'p_reason'),
                     'admin_get_editorlm_adjustment_recheck_operation': ('p_environment', 'p_adjustment', 'p_preview_sha256', 'p_action_id', 'p_reason')}
            keys = names[name]
            value = authorized('select public.' + name + '(' + ','.join('%s' for _ in keys) + ')', tuple(args[k] for k in keys))
            if self.lost and name == 'admin_request_editorlm_adjustment_recheck':
                self.lost = False
                raise AccountFault('account_service_unavailable')
            return value

    def rejected(fn, expected):
        try:
            with db.transaction():
                fn()
        except Exception as error:
            assert expected in str(error), str(error)
        else:
            raise AssertionError('invalid recheck accepted: ' + expected)

    with db.transaction(force_rollback=True):
        before = snapshot()
        gateway = Gateway()
        service = AdjustmentRecheck(gateway)
        preview = service.preview('recheck-probe', 'sandbox', current['id'])
        from verify_refund_website import verify_refund_website
        with db.transaction(force_rollback=True):
            verify_refund_website(db,authorized,current['id'],preview['account_id'],
                'bd000000-0000-4000-8000-000000000001',rechecking=True)
        args = recheck_arguments('sandbox', current['id'], preview['preview_sha256'], str(uuid4()), 'Verify current provider evidence')
        assert service.operation('recheck-probe', args) == {'state': 'not_confirmed'}
        enqueue(); assert worker.process_one() == 'attention'
        rejected(lambda: service.request('recheck-probe', args), 'refund_preview_changed')
        preview = service.preview('recheck-probe', 'sandbox', current['id'])
        args['p_preview_sha256'] = preview['preview_sha256']
        count = scalar('select count(*) from editorlm_private.payment_events')
        db.execute("create function public.fail_recheck_probe() returns trigger language plpgsql as $$begin raise exception 'recheck_audit_failure';end$$")
        db.execute('create trigger recheck_probe after insert on editorlm_private.adjustment_recheck_requests for each row execute function public.fail_recheck_probe()')
        try:
            rejected(lambda: service.request('recheck-probe', args), 'recheck_audit_failure')
            assert scalar('select count(*) from editorlm_private.payment_events') == count
            assert scalar('select count(*) from editorlm_private.adjustment_recheck_requests') == 0
            assert service.operation('recheck-probe', args) == {'state': 'not_confirmed'}
        finally:
            db.execute('drop trigger recheck_probe on editorlm_private.adjustment_recheck_requests')
            db.execute('drop function public.fail_recheck_probe()')
        db.execute("create function public.fail_recheck_final_audit() returns trigger language plpgsql as $$begin raise exception 'recheck_final_audit_failure';end$$")
        db.execute("create trigger recheck_final_probe before insert on public.editorlm_admin_audit for each row when (new.action like 'adjustment_recheck:%') execute function public.fail_recheck_final_audit()")
        try:
            rejected(lambda: service.request('recheck-probe', args), 'recheck_final_audit_failure')
            assert scalar('select count(*) from editorlm_private.payment_events') == count
            assert scalar('select count(*) from editorlm_private.adjustment_recheck_requests') == 0
            assert service.operation('recheck-probe', args) == {'state': 'not_confirmed'}
        finally:
            db.execute('drop trigger recheck_final_probe on public.editorlm_admin_audit')
            db.execute('drop function public.fail_recheck_final_audit()')
        gateway.lost = True
        try:
            service.request('recheck-probe', args)
        except AccountFault as error:
            assert error.code == 'account_service_unavailable'
        else:
            raise AssertionError('lost reply was not simulated')
        result = service.operation('recheck-probe', args)
        assert result['state'] == 'committed'
        result = result['result']
        assert service.request('recheck-probe', args) == result
        assert scalar('select count(*) from editorlm_private.payment_events') == count + 1
        assert scalar('select count(*) from editorlm_private.adjustment_recheck_requests') == 1
        rejected(lambda: service.preview('recheck-probe', 'sandbox', current['id']), 'adjustment_recheck_pending')
        for key, value in (('p_reason', 'Changed reason'), ('p_adjustment', 'adj_' + 'z'*26), ('p_preview_sha256', 'f'*64)):
            rejected(lambda: service.request('recheck-probe', args | {key: value}), 'action_conflict')
            rejected(lambda: service.operation('recheck-probe', args | {key: value}), 'action_conflict')
        stmt = 'select public.admin_request_editorlm_adjustment_recheck(%s,%s,%s,%s,%s)'
        values = tuple(args[k] for k in ('p_environment', 'p_adjustment', 'p_preview_sha256', 'p_action_id', 'p_reason'))
        rejected(lambda: authorized(stmt, values, aal='aal1'), 'admin_mfa_required')
        rejected(lambda: authorized(stmt, values, actor=preview['account_id']), 'admin_required')
        for role in ('anon', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor'):
            for function in ('admin_preview_editorlm_adjustment_recheck(text,text)',
                             'admin_request_editorlm_adjustment_recheck(text,text,text,uuid,text)',
                             'admin_get_editorlm_adjustment_recheck_operation(text,text,text,uuid,text)'):
                assert not scalar('select has_function_privilege(%s,%s,\'EXECUTE\')', (role, 'public.' + function))
        for statement in ('update editorlm_private.adjustment_recheck_requests set reason=reason',
                          'delete from editorlm_private.adjustment_recheck_requests', 'truncate editorlm_private.adjustment_recheck_requests'):
            rejected(lambda: db.execute(statement), 'payment_evidence_immutable')
        # The real worker performs a new GET even if the provider body is
        # unchanged. The journal row identifies this exact operator request.
        jobs = db.execute("select to_jsonb(e) from editorlm_private.claim_payment_events('sandbox',%s,100,120) e", (worker.worker_id,)).fetchall()
        store.job = next(job[0] for job in jobs if job[0]['event_id'] == result['event_id'])
        assert worker.process_one() == 'attention', store.last_error
        assert scalar('select count(*) from editorlm_private.adjustment_read_evidence e join editorlm_private.adjustment_recheck_requests r '
                      'using(environment,event_id) where e.recorded_at>=r.requested_at') == 1
        assert scalar("select code from public.editorlm_incidents where operation_key=%s", ('payment-adjustment:sandbox:' + current['id'],)) == 'payment_adjustment_observation_conflict'
        assert snapshot() == before
        assert service.request('recheck-probe', args) == result
        assert scalar('select count(*) from editorlm_private.payment_events') == count + 1
        fresh = service.preview('recheck-probe', 'sandbox', current['id'])
        next_args = recheck_arguments('sandbox', current['id'], fresh['preview_sha256'], str(uuid4()), 'Second independent check')
        second = service.request('recheck-probe', next_args)
        assert second['event_id'] != result['event_id']
        assert scalar('select count(*) from editorlm_private.adjustment_recheck_requests') == 2
        print('PASS MFA audited fresh-read request, stale preview rejection, late audit rollback, exact lost-reply recovery, single pending job, immutable history and real worker GET without conflict self-clear')
