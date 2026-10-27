"""Real PostgreSQL checks for the explicitly approved second NEW administrator."""
import importlib.util
import json
import re
import sys
from pathlib import Path

import psycopg

spec = importlib.util.spec_from_file_location("additional_admin", Path(__file__).with_name("add-new-credit-administrator.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
TARGET = "ac000000-0000-4000-8000-000000000001"
ACTION = "ac000000-0000-4000-8000-000000000002"
OTHER = "ac000000-0000-4000-8000-000000000003"


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r"editorlm_billing_test_[a-f0-9]{16}_credits", database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError("disposable_local_database_required")
    with psycopg.connect(host="127.0.0.1", hostaddr="127.0.0.1", port=port, dbname=database, user="postgres", password="", sslmode="disable", connect_timeout=15, autocommit=True) as db:
        baseline = db.execute("select source_sha256 from editorlm_private.baseline_installation").fetchone()[0]

        def fixture():
            db.execute("select editorlm_private.bind_payment_deployment('sandbox',%s,%s)", (module.PROJECT, module.ORIGIN))
            db.execute("insert into auth.users values(%s,%s,now()),(%s,%s,now())", (module.EXISTING_ADMIN, module.EXISTING_EMAIL, TARGET, module.EMAIL))
            db.execute("update public.editorlm_accounts set status='active' where id=%s", (module.EXISTING_ADMIN,))
            db.execute("insert into public.editorlm_admins(account_id) values(%s)", (module.EXISTING_ADMIN,))

        def apply(account=TARGET, action=ACTION, source=baseline):
            return module.add_administrator(db, account, action, source)

        def rejects(call, expected):
            try:
                with db.transaction():
                    call()
            except (ValueError, psycopg.Error) as error:
                assert expected in str(error), (expected, str(error))
            else:
                raise AssertionError("unexpected_acceptance:" + expected)

        count = 0

        def check(name, action):
            nonlocal count
            with db.transaction(force_rollback=True):
                fixture()
                action()
            assert db.execute("select count(*) from auth.users").fetchone() == (0,)
            count += 1
            print("ok additional-admin", count, name)

        def success():
            before = db.execute("select to_jsonb(a) from public.editorlm_accounts a where id=%s", (module.EXISTING_ADMIN,)).fetchone()
            assert apply()["state"] == "added"
            assert db.execute("select count(*) from public.editorlm_admins where enabled").fetchone() == (2,)
            assert db.execute("select to_jsonb(a) from public.editorlm_accounts a where id=%s", (module.EXISTING_ADMIN,)).fetchone() == before
            assert db.execute("select count(*) from public.credit_ledger").fetchone() == (0,)
            assert db.execute("select signup_enabled,grants_enabled,checkout_enabled from public.embedding_service_config").fetchone() == (False, False, False)
            assert db.execute("select service_lifetime from editorlm_private.admin_operation_receipts where operation_key=%s", (module.OPERATION,)).fetchone() == (True,)
            assert apply()["state"] == "already_applied"
            with db.transaction(force_rollback=True):
                db.execute("set local role authenticated")
                db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({"sub": TARGET, "role": "authenticated", "aal": "aal1"}),))
                rejects(lambda: db.execute("select public.admin_lookup_editorlm_credit_account(%s)", (module.EMAIL,)), "mfa_required")
                db.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({"sub": TARGET, "role": "authenticated", "aal": "aal2"}),))
                db.execute("select public.admin_lookup_editorlm_credit_account(%s)", (module.EMAIL,))

        check("verified addition preserves existing admin, zero credits, closed signup and MFA", success)
        cases = [
            ("unverified", "update auth.users set email_confirmed_at=null where id=%s", (TARGET,), "verified_new_invited_owner_required"),
            ("wrong-email", "update auth.users set email='other@example.invalid' where id=%s", (TARGET,), "verified_new_invited_owner_required"),
            ("active-target", "update public.editorlm_accounts set status='active' where id=%s", (TARGET,), "verified_new_invited_owner_required"),
            ("suspended-target", "update public.editorlm_accounts set status='suspended' where id=%s", (TARGET,), "verified_new_invited_owner_required"),
            ("disabled-old-admin", "update public.editorlm_admins set enabled=false", (), "existing_administrator_changed"),
            ("wrong-old-email", "update auth.users set email='other@example.invalid' where id=%s", (module.EXISTING_ADMIN,), "existing_administrator_changed"),
            ("unverified-old-admin", "update auth.users set email_confirmed_at=null where id=%s", (module.EXISTING_ADMIN,), "existing_administrator_changed"),
            ("open-registration", "update public.embedding_service_config set signup_enabled=true", (), "closed_registration_required"),
            ("nonzero-balance", "update public.embedding_entitlements set allowance_tokens=1 where account_id=%s", (TARGET,), "unused_target_required"),
        ]
        for name, sql, params, expected in cases:
            def case(sql=sql, params=params, expected=expected):
                db.execute(sql, params)
                rejects(apply, expected)
            check(name, case)
        check("wrong-baseline", lambda: rejects(lambda: apply(source="0" * 64), "reviewed_baseline_mismatch"))
        check("wrong-target", lambda: rejects(lambda: apply(account=OTHER), "verified_new_invited_owner_required"))

        def restricted_role():
            db.execute("set local role editorlm_account_web")
            rejects(apply, "database_operator_required")
        check("website-role-denied", restricted_role)

        def failed_audit():
            db.execute("create function public.reject_add_admin() returns trigger language plpgsql as $$ begin raise exception 'synthetic_audit_failure'; end $$")
            db.execute("create trigger reject_add_admin before insert on public.editorlm_admin_audit for each row execute function public.reject_add_admin()")
            rejects(apply, "synthetic_audit_failure")
            assert db.execute("select status from public.editorlm_accounts where id=%s", (TARGET,)).fetchone() == ("invited",)
            assert db.execute("select count(*) from public.editorlm_admins").fetchone() == (1,)
        check("late-audit-failure-rolls-back-activation-and-role", failed_audit)

        def replay():
            apply()
            db.execute("update public.editorlm_accounts set status='suspended' where id=%s", (TARGET,))
            db.execute("update public.editorlm_admins set enabled=false where account_id=%s", (TARGET,))
            db.execute("delete from public.editorlm_admin_audit where operation_key=%s", (module.OPERATION,))
            assert apply()["state"] == "already_applied"
            assert db.execute("select enabled from public.editorlm_admins where account_id=%s", (TARGET,)).fetchone() == (False,)
            assert db.execute("select status from public.editorlm_accounts where id=%s", (TARGET,)).fetchone() == ("suspended",)
            rejects(lambda: apply(action=OTHER), "action_conflict")
            rejects(lambda: apply(account=OTHER), "action_conflict")
        check("durable-retry-never-reactivates-and-rejects-changed-intent", replay)
        with db.transaction(force_rollback=True):
            db.execute("select editorlm_private.bind_payment_deployment('sandbox','abcdefghijklmnopqrst',%s)", (module.ORIGIN,))
            rejects(apply, "isolated_sandbox_binding_required")
            count += 1
        print("PASS", count, "additional-administrator checks")


if __name__ == "__main__":
    main()
