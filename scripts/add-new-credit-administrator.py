"""Owner-approved additional administrator, pinned to the separate NEW sandbox.

Operator-only, after normal Auth email verification. Keeps the existing admin,
MFA, closed registration, balances and customer work unchanged. No schema work.
This is not the first-admin bootstrap and cannot reactivate an existing account.
"""
import argparse
import json
import os
import re
import uuid
from pathlib import Path

import psycopg

PROJECT = "yjpsfrrhmjhaxqwjakgr"
ORIGIN = "https://test-account.editorlm.com"
EMAIL = "gilad@markman.co.il"
EXISTING_ADMIN = "53e39fb0-6f66-4429-8202-aefbd35d8298"
EXISTING_EMAIL = "markman.gilad@gmail.com"
OPERATION = "new-credit-add-owner-administrator:v1"
ACTION = "add_new_credit_administrator"
REASON = "Owner approved gilad@markman.co.il as an additional NEW-only administrator on 2026-10-27; preserve existing admin, MFA, closed registration and all balances"


def add_administrator(connection, account_id, action_id, baseline_sha256):
    account_id, action_id = str(uuid.UUID(str(account_id))), str(uuid.UUID(str(action_id)))
    if not re.fullmatch(r"[a-f0-9]{64}", baseline_sha256):
        raise ValueError("reviewed_baseline_required")
    with connection.transaction():
        connection.execute("set local lock_timeout='5s'")
        connection.execute("set local statement_timeout='30s'")
        role = connection.execute("select current_user,session_user").fetchone()
        if role[0] != role[1] or role[0] not in ("postgres", "supabase_admin"):
            raise ValueError("database_operator_required")
        connection.execute("select pg_advisory_xact_lock(hashtextextended('editorlm-admin-bootstrap',0))")
        if connection.execute("select environment,project_ref,account_origin from editorlm_private.payment_deployment where singleton").fetchone() != ("sandbox", PROJECT, ORIGIN):
            raise ValueError("isolated_sandbox_binding_required")
        if connection.execute("select source_sha256 from editorlm_private.baseline_installation where singleton").fetchone() != (baseline_sha256,):
            raise ValueError("reviewed_baseline_mismatch")
        if connection.execute("select unit,units_per_credit from editorlm_private.accounting_contract where singleton").fetchone() != ("microcredits", 1000000):
            raise ValueError("fresh_credit_contract_required")
        previous = connection.execute("select editorlm_private.get_admin_operation_result(%s,null,%s,%s,%s)", (OPERATION, account_id, ACTION, REASON)).fetchone()[0]
        expected = {"accountId": account_id, "actionId": action_id, "existingAdministrator": EXISTING_ADMIN}
        if previous is not None:
            if json.loads(previous) != expected:
                raise ValueError("action_conflict")
            # A prior receipt never reactivates a later suspended/disabled admin.
            return dict(expected, state="already_applied")
        if connection.execute("select signup_enabled,grants_enabled,checkout_enabled,web_trial_mode from public.embedding_service_config where singleton for share").fetchone() != (False, False, False, True):
            raise ValueError("closed_registration_required")
        # Only this explicit second-admin operation, never general role editing.
        connection.execute("lock table public.editorlm_admins in share row exclusive mode")
        existing = connection.execute("select d.account_id::text,d.enabled,lower(u.email),u.email_confirmed_at is not null,a.status,a.auth_user_id=a.id from public.editorlm_admins d join public.editorlm_accounts a on a.id=d.account_id join auth.users u on u.id=a.auth_user_id for share of a,u").fetchall()
        if existing != [(EXISTING_ADMIN, True, EXISTING_EMAIL, True, "active", True)]:
            raise ValueError("existing_administrator_changed")
        identity = connection.execute("select lower(u.email),u.email_confirmed_at is not null,a.status,a.auth_user_id=a.id from auth.users u join public.editorlm_accounts a on a.id=u.id where u.id=%s for update of u,a", (account_id,)).fetchone()
        if identity != (EMAIL, True, "invited", True) or account_id == EXISTING_ADMIN:
            raise ValueError("verified_new_invited_owner_required")
        if connection.execute("select allowance_tokens,used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s for update", (account_id,)).fetchone() != (0, 0, 0):
            raise ValueError("unused_target_required")
        for table in ("public.credit_ledger", "public.editorlm_plan_assignments", "public.editorlm_trial_activations", "public.embedding_requests"):
            if connection.execute("select exists(select 1 from " + table + " where account_id=%s)", (account_id,)).fetchone()[0]:
                raise ValueError("unused_target_required")
        connection.execute("update public.editorlm_accounts set status='active',updated_at=now() where id=%s", (account_id,))
        connection.execute("insert into public.editorlm_admins(account_id) values(%s)", (account_id,))
        connection.execute("insert into public.editorlm_admin_audit(target_id,operation_key,action,reason,result) values(%s,%s,%s,%s,%s)",
                           (account_id, OPERATION, ACTION, REASON, json.dumps(expected, sort_keys=True)))
        connection.execute("update editorlm_private.admin_operation_receipts set service_lifetime=true where operation_key=%s", (OPERATION,))
        return dict(expected, state="added")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account-id", required=True)
    parser.add_argument("--action-id", required=True)
    parser.add_argument("--apply", action="store_true", required=True)
    args = parser.parse_args()
    root = Path(os.environ["LOCALAPPDATA"]) / "EditorLM/cloud-operator/azure-dedicated"
    config = json.loads((root / "billing-supabase-operator.json").read_text(encoding="utf-8-sig"))
    baseline = json.loads((root / "billing-baseline-receipt.json").read_text(encoding="utf-8-sig"))
    if config.get("projectRef") != PROJECT or baseline.get("projectRef") != PROJECT or baseline.get("verified") is not True:
        raise ValueError("isolated_operator_receipts_required")
    with psycopg.connect(host="aws-1-eu-west-3.pooler.supabase.com", port=5432, dbname="postgres", user="postgres." + PROJECT,
                         password=config["databasePassword"], sslmode="verify-full", sslrootcert=str(root / "supabase-root.crt"),
                         connect_timeout=20, autocommit=True) as db:
        result = add_administrator(db, args.account_id, args.action_id, baseline["sourceSha256"])
    print(json.dumps(result))


if __name__ == "__main__":
    main()
