"""Office-only encrypted records. No project bytes or existing-schema migrations."""
from contextlib import contextmanager
from datetime import datetime, timezone

from secret_records import record_id


class OfficeStore:
    def __init__(self, dsn, cipher):
        self.dsn, self.cipher = dsn, cipher

    @contextmanager
    def transaction(self):
        import psycopg
        with psycopg.connect(self.dsn, connect_timeout=5,
                             options="-c statement_timeout=20000 -c lock_timeout=5000") as db:
            yield OfficeTransaction(db, self.cipher)

    def verify_authority(self):
        with self.transaction() as tx:
            row = tx.db.execute("""select current_user = 'editorlm_office_app'
              and current_user = session_user
              and not exists(select 1 from pg_roles where rolname=current_user
                and (rolsuper or rolcreatedb or rolcreaterole or rolbypassrls or rolreplication))
              and not exists(select 1 from pg_roles where rolname <> current_user
                and pg_has_role(current_user,oid,'MEMBER'))
              and not has_database_privilege(current_user,current_database(),'CREATE')
              and not exists(select 1 from pg_namespace where nspname in
                ('public','auth','editorlm_web','editorlm_private','editorlm_office')
                and has_schema_privilege(current_user,oid,'CREATE'))
              and has_table_privilege(current_user,'editorlm_office.records','SELECT')
              and has_table_privilege(current_user,'editorlm_office.records','INSERT')
              and has_table_privilege(current_user,'editorlm_office.records','UPDATE')
              and has_table_privilege(current_user,'editorlm_office.records','DELETE')
              and not exists(select 1 from pg_class c join pg_namespace n on c.relnamespace=n.oid
                where n.nspname in ('auth','public','editorlm_web','editorlm_private')
                and c.relkind in ('r','p','v','m','f')
                and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass
                  and d.objid=c.oid and d.deptype='e')
                and has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
              and not exists(select 1 from pg_proc p join pg_namespace n on p.pronamespace=n.oid
                where n.nspname in ('public','editorlm_web','editorlm_private','editorlm_office')
                and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass
                  and d.objid=p.oid and d.deptype='e')
                and has_function_privilege(current_user,p.oid,'EXECUTE'))
            """).fetchone()
            if row != (True,):
                raise RuntimeError("office_storage_authority_invalid")


class OfficeTransaction:
    def __init__(self, db, cipher):
        self.db, self.cipher = db, cipher

    def lock(self, user):
        key = int(record_id('office:' + user)[:16], 16)
        self.db.execute('select pg_advisory_xact_lock(%s::bigint)', (key if key < 2**63 else key - 2**64,))

    def get(self, purpose, identifier):
        row = self.db.execute('''select sealed from editorlm_office.records
            where purpose=%s and id=%s and (expires_at is null or expires_at>clock_timestamp()) for update''',
            (purpose, identifier)).fetchone()
        return self.cipher.open(purpose, identifier, row[0]) if row else None

    def put(self, purpose, identifier, value, expires_at=None, *, account_id=None):
        expiry = datetime.fromtimestamp(expires_at, timezone.utc) if expires_at is not None else None
        self.db.execute('''insert into editorlm_office.records(purpose,id,sealed,expires_at,account_id)
            values(%s,%s,%s,%s,%s) on conflict(purpose,id) do update set
            sealed=excluded.sealed,expires_at=excluded.expires_at,account_id=excluded.account_id''',
            (purpose, identifier, self.cipher.seal(purpose, identifier, value), expiry, account_id))

    def delete(self, purpose, identifier):
        self.db.execute('delete from editorlm_office.records where purpose=%s and id=%s', (purpose, identifier))

    def delete_user(self, user):
        self.db.execute('delete from editorlm_office.records where account_id=%s', (user,))
