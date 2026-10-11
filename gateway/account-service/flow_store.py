"""PostgreSQL row-lock ownership, shared across account-service replicas."""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import psycopg

from secret_records import RecordCipher


class FlowStore:
    def __init__(self, dsn: str, cipher: RecordCipher):
        self.dsn, self.cipher = dsn, cipher

    @contextmanager
    def transaction(self):
        # No provider credential or project content is passed to this database.
        with psycopg.connect(self.dsn, connect_timeout=5,
                             options="-c statement_timeout=15000 -c lock_timeout=5000") as connection:
            yield FlowTransaction(connection, self.cipher)

    def verify_authority(self) -> None:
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
              -- The website may preview/activate a verified trial, but cannot
              -- inherit arbitrary future definer functions in its state schema.
              and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                where n.nspname='editorlm_web' and has_function_privilege(current_user,p.oid,'EXECUTE')
                  and p.oid::regprocedure::text not in (
                    'editorlm_web.preview_trial(uuid,text,text,boolean)',
                    'editorlm_web.signin_policy(text)',
                    'editorlm_web.report_trial_identity_failure(text)',
                    'editorlm_web.transfer_trial(uuid,text,uuid,text,text,uuid,integer,jsonb,text,text,timestamp with time zone)',
                    'editorlm_web.activate_trial(uuid,text,uuid,text,text,uuid,integer,text,text,timestamp with time zone,jsonb,text)'))
              and not exists(select 1 from
                (values ('editorlm_web.records'), ('editorlm_web.rate_limits')) as t(name)
                cross join unnest(array['SELECT','INSERT','UPDATE','DELETE']) as rights(privilege)
                where not has_table_privilege(current_user, t.name, rights.privilege))
            """).fetchone()
            if row != (True,):
                raise RuntimeError("account_web_database_authority_invalid")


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
