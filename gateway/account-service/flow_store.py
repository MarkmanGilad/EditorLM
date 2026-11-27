"""PostgreSQL row-lock ownership, shared across account-service replicas."""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.types.json import Jsonb

from secret_records import RecordCipher


class FlowStore:
    def __init__(self, dsn: str, cipher: RecordCipher, *, ledger_unit="tokens"):
        if ledger_unit not in {"tokens", "microcredits"}:
            raise ValueError("account_ledger_unit_invalid")
        self.dsn, self.cipher = dsn, cipher
        self.ledger_unit = ledger_unit

    @contextmanager
    def transaction(self):
        # No provider credential or project content is passed to this database.
        with psycopg.connect(self.dsn, connect_timeout=5,
                             options="-c statement_timeout=15000 -c lock_timeout=5000") as connection:
            yield FlowTransaction(connection, self.cipher)

    def verify_authority(self) -> None:
        trial = "credit_trial" if self.ledger_unit == "microcredits" else "trial"
        functions = [
            f"editorlm_web.preview_{trial}(uuid,text,text,boolean)",
            "editorlm_web.signin_policy(text)",
            "editorlm_web.report_trial_identity_failure(text)",
            f"editorlm_web.transfer_{trial}(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamp with time zone)",
            f"editorlm_web.activate_{trial}(uuid,text,uuid,text,text,uuid,integer,text,text,timestamp with time zone,jsonb,text)",
        ]
        if self.ledger_unit == "microcredits":
            functions.extend([
                "editorlm_web.credit_accounting_contract()",
                "editorlm_web.payment_monitor_health(jsonb)",
                "editorlm_web.trial_notifier_health(jsonb)",
                "editorlm_web.reserve_machine_credit_hour(uuid,uuid,uuid,uuid,uuid,uuid,integer,text)",
                "editorlm_web.finish_machine_credit_hour(uuid,uuid,uuid,bigint,boolean)",
                "editorlm_web.admit_machine_start(uuid,uuid,uuid)",
                "editorlm_web.machine_cloud_retention_policy(uuid,uuid,uuid,uuid,bigint)",
                "editorlm_web.machine_idle_policy(uuid,uuid,uuid,uuid)",
                "editorlm_web.machine_grace_policy(uuid,uuid,uuid,uuid)",
                "editorlm_web.machine_credit_warning_policy(uuid,uuid,uuid,uuid)",
                "editorlm_web.machine_storage_policy(uuid,uuid,uuid,uuid,integer)",
                "editorlm_web.record_machine_disk_observation(uuid,uuid,uuid,uuid,integer,text,uuid,integer)",
                "editorlm_web.record_resource_cost_sample(uuid,text)",
                "editorlm_web.machine_provisioning_offer(text,text)",
                "editorlm_web.bind_machine_workspace(text,text)",
                "editorlm_web.record_credit_closure_inventory(text,text,text)",
                "editorlm_web.record_credit_closure_resources(text,text,text)",
                "editorlm_web.trial_resource_operation(text,text,text)",
                "editorlm_web.ocr_credit_operation(uuid,text,text,jsonb)",
                "editorlm_web.receive_paddle_event(jsonb,jsonb)",
                "editorlm_web.paddle_checkout(jsonb,uuid,uuid,text,jsonb)",
                "editorlm_web.subscription_upgrade(jsonb,uuid,uuid,text,jsonb)",
                "editorlm_web.renewal_change(jsonb,uuid,uuid,text,jsonb)",
                "editorlm_web.addon_change(jsonb,uuid,uuid,text,jsonb)",
                "editorlm_web.catalog_sync(jsonb,uuid,uuid,text,jsonb)",
                "editorlm_web.checkout_readiness(jsonb,uuid,uuid,text,jsonb)",
            ])
        from desktop_policy import public_desktop
        desktop_functions = [
            "editorlm_web.preview_desktop_credit_trial(uuid,text,text,boolean)",
            "editorlm_web.desktop_signin_policy(text)",
            "editorlm_web.activate_desktop_credit_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamp with time zone,jsonb,text)",
            "editorlm_web.run_desktop_trial_campaigns(integer)",
            "editorlm_web.machine_cloud_availability(uuid)",
            "editorlm_web.public_trial_cloud_availability()",
        ] if self.ledger_unit == 'microcredits' else []
        allowed_functions = functions + desktop_functions
        required_functions = functions + (desktop_functions if public_desktop() else [])
        with self.transaction() as tx:
            row = tx.connection.execute("""select
              current_user = session_user
              and pg_has_role(current_user, 'editorlm_account_web', 'USAGE')
              and not has_database_privilege(current_user, current_database(), 'CREATE')
              and not exists(select 1 from pg_roles where rolname=current_user
                and (rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication))
              -- NOINHERIT membership can still allow SET ROLE: reject it too.
              and not exists(select 1 from pg_roles where rolname not in (current_user, 'editorlm_account_web')
                and pg_has_role(current_user, oid, 'MEMBER'))
              and not exists(select 1 from pg_namespace where nspname in
                ('public', 'auth', 'editorlm_private', 'editorlm_web')
                and has_schema_privilege(current_user, oid, 'CREATE'))
              and not has_schema_privilege(current_user, 'editorlm_private', 'USAGE')
              -- Read-only Auth grants can expose credentials. Every direct Auth
              -- or application-table privilege is outside the web-store role.
              and not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
                where n.nspname in ('auth', 'public') and c.relkind in ('r', 'p', 'v', 'm', 'f')
                  and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass
                    and d.objid=c.oid and d.deptype='e')
                  and has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
              and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                where n.nspname='public' and not exists(select 1 from pg_depend d
                  where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
                  and has_function_privilege(current_user, p.oid, 'EXECUTE'))
              and has_schema_privilege(current_user, 'editorlm_web', 'USAGE')
              -- Only reviewed trial, scoped controller and OCR metadata functions belong
              -- here; future definer functions are never inherited implicitly.
              and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                where n.nspname='editorlm_web' and has_function_privilege(current_user,p.oid,'EXECUTE')
                  and p.oid::regprocedure::text <> all(%s::text[]))
              and not exists(select 1 from unnest(%s::text[]) as required(signature)
                where to_regprocedure(signature) is null
                  or not has_function_privilege(current_user,to_regprocedure(signature),'EXECUTE'))
              and not exists(select 1 from
                (values ('editorlm_web.records'), ('editorlm_web.rate_limits')) as t(name)
                cross join unnest(array['SELECT','INSERT','UPDATE','DELETE']) as rights(privilege)
                where not has_table_privilege(current_user, t.name, rights.privilege))
            """, (allowed_functions, required_functions)).fetchone()
            if row != (True,):
                raise RuntimeError("account_web_database_authority_invalid")
            if self.ledger_unit == "microcredits":
                contract = tx.connection.execute("select editorlm_web.credit_accounting_contract()").fetchone()
                if contract != ({"balance_unit": "microcredits", "units_per_credit": "1000000"},):
                    raise RuntimeError("account_web_database_contract_invalid")

    def run_desktop_trial_campaigns(self):
        if self.ledger_unit != 'microcredits':
            raise ValueError('accounting_contract_mismatch')
        with self.transaction() as tx:
            return tx.connection.execute('select editorlm_web.run_desktop_trial_campaigns(25)').fetchone()[0]

    def public_trial_cloud_available(self):
        if self.ledger_unit != 'microcredits': raise ValueError('accounting_contract_mismatch')
        with self.transaction() as tx:
            value = tx.connection.execute('select editorlm_web.public_trial_cloud_availability()').fetchone()[0]
        if type(value) is not bool: raise ValueError('cloud_availability_invalid')
        return value

    def payment_monitor_health(self, target):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with psycopg.connect(self.dsn, connect_timeout=2,
                             options="-c statement_timeout=2000 -c lock_timeout=1000") as connection:
            row = connection.execute("select editorlm_web.payment_monitor_health(%s)", (Jsonb(target),)).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("payment_health_receipt_invalid")
        return row[0]

    def trial_notifier_health(self, target):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with psycopg.connect(self.dsn, connect_timeout=2,
                             options="-c statement_timeout=2000 -c lock_timeout=1000") as connection:
            row = connection.execute("select editorlm_web.trial_notifier_health(%s)", (Jsonb(target),)).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("trial_health_receipt_invalid")
        return row[0]

    def receive_paddle_event(self, target, event):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        # Acknowledge only after commit. Short timeouts leave delivery retries
        # to Paddle and do not invoke the slower Auth/registration transaction.
        with psycopg.connect(self.dsn, connect_timeout=2,
                             options="-c statement_timeout=2000 -c lock_timeout=1000") as connection:
            row = connection.execute("select editorlm_web.receive_paddle_event(%s,%s)",
                                     (Jsonb(target), Jsonb(event))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("paddle_inbox_receipt_invalid")
        return row[0]

    def checkout_readiness(self, target, actor, request, action, data):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with self.transaction() as tx:
            row = tx.connection.execute("select editorlm_web.checkout_readiness(%s,%s,%s,%s,%s)",
                (Jsonb(target), actor, request, action, Jsonb(data))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("checkout_control_receipt_invalid")
        return row[0]

    def catalog_sync(self, target, actor, operation, action, data):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with self.transaction() as tx:
            row = tx.connection.execute("select editorlm_web.catalog_sync(%s,%s,%s,%s,%s)",
                (Jsonb(target), actor, operation, action, Jsonb(data))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("catalog_sync_receipt_invalid")
        return row[0]

    def paddle_checkout(self, target, owner, intent, action, data):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with self.transaction() as tx:
            row = tx.connection.execute("select editorlm_web.paddle_checkout(%s,%s,%s,%s,%s)",
                (Jsonb(target), owner, intent, action, Jsonb(data))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("paddle_checkout_receipt_invalid")
        return row[0]


    def subscription_upgrade(self, target, owner, operation, action, data):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with self.transaction() as tx:
            row = tx.connection.execute("select editorlm_web.subscription_upgrade(%s,%s,%s,%s,%s)",
                (Jsonb(target), owner, operation, action, Jsonb(data))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("subscription_upgrade_receipt_invalid")
        return row[0]


    def renewal_change(self, target, owner, operation, action, data):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with self.transaction() as tx:
            row = tx.connection.execute("select editorlm_web.renewal_change(%s,%s,%s,%s,%s)",
                (Jsonb(target), owner, operation, action, Jsonb(data))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("renewal_change_receipt_invalid")
        return row[0]


    def addon_change(self, target, owner, operation, action, data):
        if self.ledger_unit != "microcredits":
            raise ValueError("accounting_contract_mismatch")
        with self.transaction() as tx:
            row = tx.connection.execute("select editorlm_web.addon_change(%s,%s,%s,%s,%s)",
                (Jsonb(target), owner, operation, action, Jsonb(data))).fetchone()
        if not row or len(row) != 1:
            raise RuntimeError("addon_change_receipt_invalid")
        return row[0]


class FlowTransaction:
    def __init__(self, connection, cipher: RecordCipher):
        self.connection, self.cipher = connection, cipher

    def get(self, purpose: str, identifier: str) -> dict | None:
        row = self.connection.execute("""select sealed from editorlm_web.records
          where purpose=%s and id=%s and (expires_at is null or expires_at > clock_timestamp()) for update""",
                                      (purpose, identifier)).fetchone()
        return self.cipher.open(purpose, identifier, row[0]) if row else None

    def put(self, purpose: str, identifier: str, value: dict, expires_at: float | None, *,
            account_id: str | None = None, replace: bool = True) -> None:
        # UTC arithmetic also supports durable dates beyond the Windows C-runtime
        # timestamp range; PostgreSQL and Python datetime support these dates.
        expiry = datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=expires_at) if expires_at is not None else None
        sealed = self.cipher.seal(purpose, identifier, value)
        conflict = """on conflict(purpose,id) do update set sealed=excluded.sealed,
          expires_at=excluded.expires_at, account_id=excluded.account_id, updated_at=now()""" if replace else ""
        self.connection.execute("""insert into editorlm_web.records(purpose,id,sealed,expires_at,account_id)
          values (%s,%s,%s,%s,%s) """ + conflict, (purpose, identifier, sealed, expiry, account_id))

    def delete(self, purpose: str, identifier: str) -> None:
        self.connection.execute("delete from editorlm_web.records where purpose=%s and id=%s", (purpose, identifier))

    def allow(self, identifier: str, limit: int, seconds: int) -> bool:
        attempts = self.connection.execute("""insert into editorlm_web.rate_limits(id,attempts,expires_at)
          values (%s,1,clock_timestamp()+make_interval(secs=>%s))
          on conflict(id) do update set
            attempts=case when editorlm_web.rate_limits.expires_at <= clock_timestamp() then 1
                          else least(editorlm_web.rate_limits.attempts+1,2147483647) end,
            expires_at=case when editorlm_web.rate_limits.expires_at <= clock_timestamp()
                            then clock_timestamp()+make_interval(secs=>%s) else editorlm_web.rate_limits.expires_at end
          returning attempts""", (identifier, seconds, seconds)).fetchone()[0]
        return attempts <= limit

    def rate_status(self, identifier: str) -> tuple[int, int]:
        """Serialize a bucket's first use without inserting a zero counter."""
        # The existing table permits only positive failure counts. Transaction
        # advisory locks cover absent rows too and need no schema/role change.
        key = int(identifier[:16], 16)
        if key >= 2**63:
            key -= 2**64
        self.connection.execute("select pg_advisory_xact_lock(%s::bigint)", (key,))
        return self.rate_read(identifier, lock=True)

    def rate_read(self, identifier: str, *, lock=False) -> tuple[int, int]:
        row = self.connection.execute("""select attempts,
          greatest(0,ceil(extract(epoch from expires_at-clock_timestamp())))::integer
          from editorlm_web.rate_limits where id=%s""" + (" for update" if lock else ""),
          (identifier,)).fetchone()
        return (row[0], row[1]) if row and row[1] > 0 else (0, 0)
