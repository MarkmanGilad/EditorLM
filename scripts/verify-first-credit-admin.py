"""Real PostgreSQL acceptance for first-use admin setup; localhost fixtures only."""
import importlib.util
import json
import re
import sys
from pathlib import Path
import psycopg

spec=importlib.util.spec_from_file_location("first_admin",Path(__file__).with_name("initialize-new-credit-admin.py"))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
OWNER="ab000000-0000-4000-8000-000000000001"
OTHER="ab000000-0000-4000-8000-000000000002"
ACTION="ab000000-0000-4000-8000-000000000003"

def main():
    database,port=sys.argv[1:]
    if not re.fullmatch(r"editorlm_billing_test_[a-f0-9]{16}_credits",database) or not port.isdigit() or not 1024<=int(port)<=65535:
        raise ValueError("disposable_local_database_required")
    params=dict(host="127.0.0.1",hostaddr="127.0.0.1",port=port,dbname=database,user="postgres",password="",sslmode="disable",connect_timeout=15,autocommit=True)
    with psycopg.connect(**params) as db:
        baseline=db.execute("select source_sha256 from editorlm_private.baseline_installation").fetchone()[0]
        def fixture():
            db.execute("select editorlm_private.bind_payment_deployment('sandbox',%s,%s)",(module.PROJECT,module.ORIGIN))
            db.execute("insert into auth.users values(%s,%s,now())",(OWNER,module.OWNER_EMAIL))
        def initialize(account=OWNER,action=ACTION,source=baseline):
            return module.initialize(db,account,action,source)
        def rejects(call,expected):
            try:
                with db.transaction(): call()
            except (ValueError,psycopg.Error) as error:
                assert expected in str(error),(expected,type(error).__name__,str(error))
            else: raise AssertionError("unexpected_acceptance:"+expected)
        count=0
        def check(name,action):
            nonlocal count
            with db.transaction(force_rollback=True):
                fixture();action()
            assert db.execute("select count(*) from auth.users").fetchone()==(0,)
            assert db.execute("select count(*) from public.editorlm_admins").fetchone()==(0,)
            count+=1;print("ok first-admin",count,name)
        def success():
            assert initialize()["state"]=="initialized"
            assert db.execute("select status from public.editorlm_accounts").fetchone()==("active",)
            assert db.execute("select count(*) from public.editorlm_admins").fetchone()==(1,)
            assert db.execute("select count(*) from public.credit_ledger").fetchone()==(0,)
            assert db.execute("select signup_enabled,grants_enabled,checkout_enabled from public.embedding_service_config").fetchone()==(False,False,False)
            assert db.execute("select count(*) from editorlm_private.admin_operation_receipts where service_lifetime and operation_key='new-credit-first-admin:v1'").fetchone()==(1,)
            assert initialize()["state"]=="already_initialized"
            with db.transaction(force_rollback=True):
                db.execute("set local role authenticated")
                db.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({"sub":OWNER,"role":"authenticated","aal":"aal1"}),))
                rejects(lambda:db.execute("select public.admin_grant_editorlm_credits(%s,'1',now()+interval '1 day',%s,'MFA rejection probe')",(OWNER,OTHER)),"mfa_required")
        check("atomic verified assignment; zero grants; audited retry; MFA still required",success)
        for name,setup,expected in [
            ("unverified",lambda:db.execute("update auth.users set email_confirmed_at=null"),"verified_invited_owner_required"),
            ("wrong-email",lambda:db.execute("update auth.users set email='other@example.invalid'"),"verified_invited_owner_required"),
            ("extra-user",lambda:db.execute("insert into auth.users values(%s,'other@example.invalid',now())",(OTHER,)),"only_designated_identity_required"),
            ("open-signup",lambda:db.execute("update public.embedding_service_config set signup_enabled=true"),"closed_fresh_configuration_required"),
            ("existing-admin",lambda:db.execute("insert into public.editorlm_admins(account_id) values(%s)",(OWNER,)),"unused_deployment_required"),
            ("active-account",lambda:db.execute("update public.editorlm_accounts set status='active'"),"verified_invited_owner_required"),
            ("nonzero-balance",lambda:db.execute("update public.embedding_entitlements set allowance_tokens=1"),"zero_balance_required"),
        ]:
            def case(setup=setup,expected=expected):
                setup();rejects(initialize,expected)
            check(name,case)
        check("wrong-baseline",lambda:rejects(lambda:initialize(source="0"*64),"reviewed_baseline_mismatch"))
        check("wrong-account",lambda:rejects(lambda:initialize(account=OTHER),"verified_invited_owner_required"))
        def wrong_role():
            db.execute("set local role editorlm_account_web")
            rejects(initialize,"database_operator_required")
        check("website-role-rejected",wrong_role)
        def audit_failure():
            db.execute("create function public.reject_initial_admin_audit() returns trigger language plpgsql as $$ begin raise exception 'synthetic_audit_failure'; end $$")
            db.execute("create trigger reject_initial_admin_audit before insert on public.editorlm_admin_audit for each row execute function public.reject_initial_admin_audit()")
            rejects(initialize,"synthetic_audit_failure")
            assert db.execute("select status from public.editorlm_accounts").fetchone()==("invited",)
            assert db.execute("select count(*) from public.editorlm_admins").fetchone()==(0,)
        check("audit-failure-rolls-back-activation",audit_failure)
        def later_suspension():
            initialize();db.execute("update public.editorlm_accounts set status='suspended'")
            assert initialize()["state"]=="already_initialized"
            assert db.execute("select status from public.editorlm_accounts").fetchone()==("suspended",)
            rejects(lambda:initialize(action=OTHER),"action_conflict")
        check("retry-never-reactivates-or-reassigns",later_suspension)
        def conflicting_retry():
            initialize();rejects(lambda:initialize(account=OTHER),"action_conflict")
        check("receipt-identity-conflict",conflicting_retry)
        # Immutable binding is tested in a separate empty fixture transaction.
        with db.transaction(force_rollback=True):
            db.execute("select editorlm_private.bind_payment_deployment('sandbox','abcdefghijklmnopqrst',%s)",(module.ORIGIN,))
            rejects(initialize,"isolated_sandbox_binding_required")
            count+=1
        print("PASS",count,"first-administrator checks")

if __name__=="__main__": main()
