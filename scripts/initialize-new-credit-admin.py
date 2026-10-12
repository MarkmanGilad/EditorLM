"""One-time operator initialization for the isolated, empty Azure credit deployment.

No schema change, trial, credit, customer registration, or MFA bypass. The
identity must first be verified through Supabase Auth. Never targets production.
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
OWNER_EMAIL = "markman.gilad@gmail.com"
REASON = "Owner-approved first administrator initialization in the new isolated credit environment; no trial or credits"


def initialize(connection, account_id, action_id, baseline_sha256):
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
        connection.execute("lock table auth.users,public.editorlm_accounts,public.editorlm_admins in share row exclusive mode")
        if connection.execute("select environment,project_ref,account_origin from editorlm_private.payment_deployment where singleton").fetchone() != ("sandbox", PROJECT, ORIGIN):
            raise ValueError("isolated_sandbox_binding_required")
        if connection.execute("select source_sha256 from editorlm_private.baseline_installation where singleton").fetchone() != (baseline_sha256,):
            raise ValueError("reviewed_baseline_mismatch")
        if connection.execute("select unit,units_per_credit from editorlm_private.accounting_contract where singleton").fetchone() != ("microcredits", 1000000):
            raise ValueError("fresh_credit_contract_required")
        previous = connection.execute("select editorlm_private.get_admin_operation_result('new-credit-first-admin:v1',null,null,'initialize_credit_administrator',%s)", (REASON,)).fetchone()[0]
        if previous is not None:
            saved=json.loads(previous)
            if saved != {"accountId":account_id,"actionId":action_id}:
                raise ValueError("action_conflict")
            # An old receipt never reactivates a later suspended or removed admin.
            return {"state": "already_initialized", "accountId": account_id, "actionId": action_id}
        settings = connection.execute("select signup_enabled,grants_enabled,checkout_enabled,web_trial_mode,legacy_entitlement_fallback_enabled,signup_grant_tokens from public.embedding_service_config where singleton for update").fetchone()
        if settings != (False, False, False, True, False, 0):
            raise ValueError("closed_fresh_configuration_required")
        for table in ("public.editorlm_admins", "public.credit_ledger", "public.editorlm_plan_assignments", "public.editorlm_trial_activations", "public.embedding_requests", "editorlm_private.payment_events"):
            if connection.execute("select exists(select 1 from "+table+")").fetchone()[0]:
                raise ValueError("unused_deployment_required")
        if connection.execute("select exists(select 1 from editorlm_private.admin_operation_receipts where operation_key like 'bootstrap-admin:%')").fetchone()[0]:
            raise ValueError("first_administrator_already_initialized")
        counts = connection.execute("select (select count(*) from auth.users),(select count(*) from public.editorlm_accounts)").fetchone()
        if counts != (1, 1):
            raise ValueError("only_designated_identity_required")
        identity = connection.execute("select lower(u.email),u.email_confirmed_at is not null,a.status,a.auth_user_id=a.id from auth.users u join public.editorlm_accounts a on a.id=u.id where u.id=%s for update of u,a", (account_id,)).fetchone()
        if identity != (OWNER_EMAIL, True, "invited", True):
            raise ValueError("verified_invited_owner_required")
        if connection.execute("select allowance_tokens,used_tokens,reserved_tokens from public.embedding_entitlements where account_id=%s", (account_id,)).fetchone() != (0, 0, 0):
            raise ValueError("zero_balance_required")
        # First-use account activation and existing audited role assignment are
        # atomic. Auth verification and all MFA-protected RPCs are unchanged.
        connection.execute("update public.editorlm_accounts set status='active',updated_at=now() where id=%s", (account_id,))
        result = connection.execute("select editorlm_private.bootstrap_editorlm_admin(%s,%s,%s)", (account_id, action_id, REASON)).fetchone()[0]
        if result != "assigned":
            raise ValueError("administrator_assignment_failed")
        if connection.execute("select count(*) from public.credit_ledger").fetchone() != (0,):
            raise ValueError("unexpected_credit_grant")
        connection.execute("insert into public.editorlm_admin_audit(operation_key,action,reason,result) values('new-credit-first-admin:v1','initialize_credit_administrator',%s,%s)",
            (REASON,json.dumps({"accountId":account_id,"actionId":action_id},sort_keys=True)))
        connection.execute("update editorlm_private.admin_operation_receipts set service_lifetime=true where operation_key='new-credit-first-admin:v1'")
        return {"state": "initialized", "accountId": account_id, "actionId": action_id}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account-id", required=True)
    parser.add_argument("--action-id", required=True)
    parser.add_argument("--apply", action="store_true", required=True)
    args=parser.parse_args()
    operator=Path(os.environ["LOCALAPPDATA"])/"EditorLM/cloud-operator/azure-dedicated"
    config=json.loads((operator/"billing-supabase-operator.json").read_text(encoding="utf-8-sig"))
    baseline=json.loads((operator/"billing-baseline-receipt.json").read_text(encoding="utf-8-sig"))
    if config.get("projectRef") != PROJECT or baseline.get("projectRef") != PROJECT or baseline.get("verified") is not True:
        raise ValueError("isolated_operator_receipts_required")
    with psycopg.connect(host="aws-1-eu-west-3.pooler.supabase.com",port=5432,dbname="postgres",user="postgres."+PROJECT,
        password=config["databasePassword"],sslmode="verify-full",sslrootcert=str(operator/"supabase-root.crt"),connect_timeout=20,autocommit=True) as connection:
        result=initialize(connection,args.account_id,args.action_id,baseline["sourceSha256"])
    print(json.dumps(result))


if __name__ == "__main__":
    main()
