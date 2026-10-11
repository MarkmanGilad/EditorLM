"""Real local website/RPC/SQL operator evidence review; no provider calls."""
from datetime import timedelta
import html
import json
from pathlib import Path
import sys
from uuid import uuid4

import httpx
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'gateway/account-service'))
import test_payment_notice_admin as fixture
from test_admin_web import hidden_fields
from test_browser import USER
from trial_notice_admin_routes import PATH


def verify(db, account, plan, advance, claim, at, current):
    db.execute('update public.editorlm_accounts set ever_paid=true')
    account((USER, str(uuid4()), str(uuid4())))
    db.execute('insert into public.editorlm_admins(account_id) values(%s)', (USER,))

    class Website(fixture.NoticeAdminTests):
        aal = 'aal2'
        lose = False
        uncertain = False

        def rpc(self, request):
            assert request.url.host == '127.0.0.1'
            assert request.headers['authorization'] == 'Bearer browser-access'
            name = request.url.path.rsplit('/', 1)[-1]
            args = json.loads(request.content)
            assert name in {'get_editorlm_admin_context', 'admin_get_editorlm_trial_notice_queue',
                            'admin_resolve_editorlm_trial_notice', 'admin_get_editorlm_trial_notice_operation'}
            statement = sql.SQL('select public.{}({})').format(sql.Identifier(name), sql.SQL(',').join(
                sql.SQL('{} => %s').format(sql.Identifier(key)) for key in args))
            try:
                with db.transaction():
                    db.execute('set local role authenticated')
                    db.execute("select set_config('request.jwt.claims',%s,true)",
                               (json.dumps(dict(sub=USER, role='authenticated', aal=self.aal)),))
                    value = db.execute(statement, tuple(args.values())).fetchone()[0]
            except Exception as error:
                message = getattr(getattr(error, 'diag', None), 'message_primary', '')
                return httpx.Response(400, json={'message': message or 'synthetic_sql_error'})
            if name == 'admin_resolve_editorlm_trial_notice' and self.lose:
                raise httpx.ReadTimeout('synthetic lost committed decision')
            if name == 'admin_get_editorlm_trial_notice_operation' and self.uncertain:
                raise httpx.ReadTimeout('synthetic lost receipt lookup')
            return httpx.Response(200, json=value)

    website = Website()
    website.setUp()

    def scalar(statement, args=()):
        return db.execute(statement, args).fetchone()[0]

    def notice():
        owner = account()
        case = plan(owner)['case']
        row = advance(case['id'])['notice']
        assert claim(row['id'])['send_allowed']
        scalar('select editorlm_private.mark_trial_notice_uncertain(%s,%s)', (row['id'], 'b'*64))
        return owner, case, row

    def decision(row, outcome='accepted', provider=None):
        return dict(csrf=website.csrf, notice_id=row['id'], action_id=str(uuid4()), route='b'*64,
                    outcome=outcome, provider=(provider or str(uuid4())) if outcome == 'accepted' else '',
                    reference='Synthetic provider support <reference>', evidence='d'*64,
                    reason='Operator checked exact notice and retained evidence', confirmed='yes')

    def post(values):
        return website.client.post(PATH + '/resolve', data=values, headers={'origin': website.origin})

    def deadline(case):
        return scalar('select delete_not_before from editorlm_private.trial_retention_cases where id=%s', (case['id'],))

    try:
        at(61)
        owner, case, row = notice()
        values = decision(row)
        assert post(values).status_code == 409  # Permit may still be in flight.
        at(62)
        website.aal = 'aal1'
        assert post(values).headers['location'] == '/admin/mfa'
        website.aal = 'aal2'
        db.execute('update public.editorlm_admins set enabled=false where account_id=%s', (USER,))
        assert post(values).status_code != 200
        db.execute('update public.editorlm_admins set enabled=true where account_id=%s', (USER,))
        assert scalar('select count(*) from editorlm_private.trial_notice_resolutions') == 0
        # A durable unknown transport result must survive manual acceptance.
        target = dict(environment='sandbox', project_ref='a'*20, account_origin='https://billing-test.editorlm.com')
        scalar("select editorlm_retention.finish_notice(%s::jsonb,%s,%s,'unknown',null)",
               (json.dumps(target), row['id'], 'b'*64))
        website.lose = True
        unresolved = scalar('select editorlm_retention.status(%s::jsonb)', (json.dumps(target),))['unresolved']
        response = post(values)
        assert response.status_code == 200, response.text
        accepted_deadline = deadline(case)
        assert accepted_deadline >= current[0] + timedelta(days=row['lead_days'])
        receipt = scalar('select to_jsonb(r) from editorlm_private.trial_notice_resolutions r where notice_id=%s', (row['id'],))
        assert receipt['provider_id'] == values['provider'] and receipt['actor_id'] == USER
        assert scalar('select outcome from editorlm_private.trial_notice_results where notice_id=%s', (row['id'],)) == 'unknown'
        assert scalar('select editorlm_retention.status(%s::jsonb)', (json.dumps(target),))['unresolved'] == unresolved - 1
        at(63)
        assert post(values).status_code == 200 and deadline(case) == accepted_deadline
        assert post(values | {'evidence': 'e'*64}).status_code == 409
        assert post(values | {'action_id': str(uuid4())}).status_code == 409
        assert scalar('select count(*) from editorlm_private.trial_notice_resolutions where notice_id=%s', (row['id'],)) == 1
        print('PASS trial notice MFA review preserves unknown transport evidence; lost replies recover one immutable decision and never shorten or repeat its lead interval')

        website.lose = False
        rejected_owner, rejected_case, rejected_row = notice()
        at(64)
        assert post(decision(rejected_row, provider=values['provider'])).status_code == 409
        rejected_values = decision(rejected_row, 'not_accepted')
        website.lose = website.uncertain = True
        response = post(rejected_values)
        assert response.status_code == 503
        repeated = {key: html.unescape(value) for key, value in hidden_fields(response).items()}
        assert repeated == rejected_values
        website.lose = website.uncertain = False
        assert post(repeated).status_code == 200
        assert scalar('select state from editorlm_private.trial_retention_cases where id=%s', (rejected_case['id'],)) == 'cancelled'
        assert not claim(rejected_row['id'])['send_allowed']
        new_case = plan(rejected_owner)['case']
        new_notice = advance(new_case['id'])['notice']
        assert new_case['id'] != rejected_case['id'] and new_notice['id'] != rejected_row['id'] and new_notice['stage'] == 1
        assert advance(new_case['id'])['state'] == 'notice_pending'
        # Late old acceptance cannot alter this new case's deadline.
        before = deadline(new_case)
        unresolved = scalar('select editorlm_retention.status(%s::jsonb)', (json.dumps(target),))['unresolved']
        scalar("select editorlm_retention.finish_notice(%s::jsonb,%s,%s,'accepted',%s)",
               (json.dumps(target), rejected_row['id'], 'b'*64, str(uuid4())))
        assert deadline(new_case) == before
        assert scalar('select editorlm_retention.status(%s::jsonb)', (json.dumps(target),))['unresolved'] == unresolved + 1
        assert 'later provider acceptance conflicts' in website.client.get(PATH + '?reviewed=true').text
        print('PASS proven non-acceptance retains the old attempt, requires a fresh eligible schedule and all notices, and never reuses its send permit')

        protected, protected_case, protected_row = notice()
        at(65)
        db.execute('update public.editorlm_accounts set ever_paid=true where id=%s', (protected[0],))
        assert post(decision(protected_row)).status_code == 200
        assert scalar('select state from editorlm_private.trial_retention_cases where id=%s', (protected_case['id'],)) == 'cancelled'
        assert plan(protected)['state'] == 'protected'
        _, rollback_case, rollback_row = notice()
        at(66)
        rollback_values = decision(rollback_row)
        before = deadline(rollback_case)
        db.execute("""create function editorlm_private.test_trial_review_failure() returns trigger language plpgsql as $$
            begin raise exception 'synthetic_late_resolution_failure'; end $$;
            create trigger test_trial_review_failure before insert on editorlm_private.trial_notice_resolutions
              for each statement execute function editorlm_private.test_trial_review_failure()""")
        assert post(rollback_values).status_code == 503
        assert deadline(rollback_case) == before
        assert scalar('select state from editorlm_private.trial_retention_notices where id=%s', (rollback_row['id'],)) == 'uncertain'
        db.execute('drop trigger test_trial_review_failure on editorlm_private.trial_notice_resolutions; drop function editorlm_private.test_trial_review_failure()')
        assert post(rollback_values).status_code == 200
        reviewed = website.client.get(PATH + '?reviewed=true')
        assert reviewed.status_code == 200 and '&lt;reference&gt;' in reviewed.text
        assert 'name="confirmed"' not in reviewed.text
        for role in ('anon', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor', 'editorlm_trial_notifier'):
            assert not scalar("select has_function_privilege(%s,'public.admin_resolve_editorlm_trial_notice(uuid,uuid,text,text,text,uuid,text,text)','execute')", (role,))
        for role in ('authenticated', 'editorlm_account_web', 'editorlm_trial_notifier'):
            assert not scalar("select has_table_privilege(%s,'editorlm_private.trial_notice_resolutions','insert,update,delete,truncate')", (role,))
        try:
            db.execute('update editorlm_private.trial_notice_resolutions set reason=reason')
        except Exception as error:
            assert error.diag.message_primary == 'trial_history_immutable'
        else:
            raise AssertionError('resolution history was mutable')
        print('PASS trial notice decisions cannot revive paid cases; late SQL failure rolls back acceptance and deadline; history and privileges remain protected')
    finally:
        website.doCleanups()
