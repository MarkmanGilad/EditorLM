"""Called by the disposable credit-DB suite; never connects outside localhost."""
from pathlib import Path
import re
import sys

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gateway" / "account-service"))
from flow_store import FlowStore


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r"editorlm_billing_test_[a-f0-9]{16}_credits", database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError("disposable_local_database_required")
    role = "credit_probe_" + database.split("_")[-2]
    params = dict(host="127.0.0.1", hostaddr="127.0.0.1", port=port, dbname=database, sslmode="disable", password="", connect_timeout="5")
    store = FlowStore(make_conninfo(**params, user=role), None, ledger_unit="microcredits")
    with psycopg.connect(**params, user="postgres", autocommit=True) as admin:
        admin.execute(sql.SQL("create role {} login inherit").format(sql.Identifier(role)))
        try:
            admin.execute(sql.SQL("grant editorlm_account_web to {}").format(sql.Identifier(role)))
            admin.execute(sql.SQL("revoke create on database {} from public").format(sql.Identifier(database)))
            store.verify_authority()
            def rejected(candidate=store):
                try:
                    candidate.verify_authority()
                except RuntimeError:
                    return
                raise AssertionError("invalid startup authority accepted")
            rejected(FlowStore(store.dsn, None, ledger_unit="tokens"))
            admin.execute("delete from editorlm_private.accounting_contract")
            rejected()
            admin.execute("insert into editorlm_private.accounting_contract values(true,'microcredits',1000000)")
            store.verify_authority()
            for privilege, revoke in [
                ("grant select on auth.users to {}", "revoke select on auth.users from {}"),
                ("grant execute on function editorlm_web.preview_trial(uuid,text,text,boolean) to {}",
                 "revoke execute on function editorlm_web.preview_trial(uuid,text,text,boolean) from {}"),
                ("grant create on schema public to {}", "revoke create on schema public from {}"),
                ("grant service_role to {}", "revoke service_role from {}"),
            ]:
                admin.execute(sql.SQL(privilege).format(sql.Identifier(role)))
                try:
                    rejected()
                finally:
                    admin.execute(sql.SQL(revoke).format(sql.Identifier(role)))
                store.verify_authority()
            for signature in (
                'editorlm_web.catalog_sync(jsonb,uuid,uuid,text,jsonb)',
                'editorlm_web.checkout_readiness(jsonb,uuid,uuid,text,jsonb)',
                'editorlm_web.activate_credit_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamptz,jsonb,text)',
                'editorlm_web.machine_cloud_retention_policy(uuid,uuid,uuid,uuid,bigint)',
                'editorlm_web.machine_storage_policy(uuid,uuid,uuid,uuid,integer)',
                'editorlm_web.record_machine_disk_observation(uuid,uuid,uuid,uuid,integer,text,uuid,integer)',
            ):
                admin.execute('revoke execute on function '+signature+' from editorlm_account_web')
                try:
                    rejected()
                finally:
                    admin.execute('grant execute on function '+signature+' to editorlm_account_web')
                store.verify_authority()
        finally:
            admin.execute(sql.SQL("drop owned by {}").format(sql.Identifier(role)))
            admin.execute(sql.SQL("drop role {}").format(sql.Identifier(role)))
    print("PASS local credit startup authority")


if __name__ == "__main__":
    from local_postgres_test import disposable_connection_budget
    with disposable_connection_budget(sys.argv[2]):
        main()
