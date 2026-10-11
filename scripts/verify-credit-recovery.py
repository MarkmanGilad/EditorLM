"""Encrypted dump/restore of the populated fresh-credit localhost fixture only.

No production backup, migration, provider client, or deployment capability.
The encryption key and all records here are synthetic and discarded afterwards.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from datetime import timezone
from tempfile import TemporaryDirectory, gettempdir
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = (
    'public.editorlm_accounts', 'public.embedding_entitlements', 'public.credit_ledger',
    'public.embedding_requests', 'public.editorlm_plan_assignments', 'public.editorlm_trial_activations',
    'editorlm_private.machine_credit_hours', 'editorlm_private.paid_credit_allocations',
    'editorlm_private.paid_credit_holds', 'editorlm_private.purchase_intents',
    'editorlm_private.settled_purchases', 'editorlm_private.paid_period_receipts',
    'editorlm_private.payment_events', 'editorlm_private.payment_event_results',
    'editorlm_private.managed_service_calls',
    'editorlm_private.cost_quotes', 'editorlm_private.cost_quote_versions',
    'editorlm_private.resource_cost_samples',
)


def main():
    if (len(sys.argv) != 3 or not re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits', sys.argv[1])
            or not sys.argv[2].isdigit() or not 1024 <= int(sys.argv[2]) <= 65535):
        raise ValueError('fresh_localhost_fixture_required')
    source, port = sys.argv[1:]
    restored = 'editorlm_billing_test_' + secrets.token_hex(8) + '_restore'
    params = dict(host='127.0.0.1', hostaddr='127.0.0.1', port=port, user='postgres', password='',
                  sslmode='disable', connect_timeout=15)
    psql = Path(os.environ.get('EDITORLM_TEST_PSQL', str(ROOT / '.test-postgres/pgsql/bin/psql.exe'))).resolve(strict=True)
    suffix = '.exe' if os.name == 'nt' else ''
    dump, restore = (psql.parent / (name + suffix) for name in ('pg_dump', 'pg_restore'))
    if not dump.is_file() or not restore.is_file(): raise ValueError('existing_postgres_tools_required')
    environment = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    environment.update(PGHOSTADDR='127.0.0.1', PGHOST='127.0.0.1', PGPORT=port, PGUSER='postgres',
                       PGPASSWORD='', PGPASSFILE=os.devnull, PGSSLMODE='disable', PGCONNECT_TIMEOUT='15', PGCLIENTENCODING='UTF8')

    def tool(binary, args, *, content=None):
        result = subprocess.run([str(binary), '--no-password', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', *args],
            input=content, capture_output=True, env=environment, cwd=ROOT, timeout=120)
        # Do not print dump bytes or SQL result rows on failure.
        if result.returncode: raise RuntimeError('local_recovery_tool_failed:' + Path(binary).name)
        return result.stdout

    fingerprint_sql = (ROOT / 'scripts/accounts-restore-fingerprint.sql').read_bytes()
    def fingerprint(name):
        return json.loads(tool(psql, ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', name],
                               content=fingerprint_sql))
    def equal(actual, expected, label):
        if actual != expected:
            a = {(v['kind'], v['item']): v['value'] for v in actual}
            b = {(v['kind'], v['item']): v['value'] for v in expected}
            changed = [kind + ':' + name for kind, name in sorted(a.keys() | b.keys())
                       if a.get((kind, name)) != b.get((kind, name))]
            raise AssertionError(label + ': ' + ', '.join(changed[:12]))

    with psycopg.connect(**params, dbname=source, autocommit=True) as db:
        assert db.execute('select unit from editorlm_private.accounting_contract').fetchone()[0] == 'microcredits'
        assert db.execute('select count(*) from editorlm_private.payment_deployment where environment<>\'sandbox\'').fetchone()[0] == 0
        # Exercise recovery of an actual content-free admission record as well
        # as its schema. This is an already-populated synthetic fixture only.
        actor = str(db.execute('select id from public.editorlm_accounts order by id limit 1').fetchone()[0])
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",
                       (json.dumps({'sub': actor, 'role': 'authenticated', 'aal': 'aal2'}),))
            receipt = db.execute("select public.authorize_editorlm_managed_call(%s,'workflow','2.6.50')", (str(uuid4()),)).fetchone()[0]
            assert receipt['recorded'] is True
        cost_actor = db.execute("select a.id from public.editorlm_accounts a join public.editorlm_admins m on m.account_id=a.id "
            "join auth.users u on u.id=a.auth_user_id where a.status='active' and m.enabled and u.email_confirmed_at is not null order by a.id limit 1").fetchone()
        assert cost_actor, 'active_recovery_administrator_required'
        cost_id = str(uuid4())
        cost_definition = dict(kind='machine', resource='synthetic-recovery-machine', region='israelcentral',
            provider_sku='Synthetic_Recovery_VM', measure='microseconds', cost_microusd='200000', basis_quantity='3600000000',
            capacity_gib=None, fee_basis_points=None, fee_base=None, source_reference='Synthetic recovery quote', source_date='2026-01-01', enabled=True)
        with db.transaction():
            db.execute('set local role authenticated')
            db.execute("select set_config('request.jwt.claims',%s,true)",
                       (json.dumps({'sub': str(cost_actor[0]), 'role': 'authenticated', 'aal': 'aal2'}),))
            cost_original = db.execute('select public.admin_put_editorlm_cost_quote(%s,0,%s,%s,%s)',
                (cost_id, Jsonb(cost_definition), str(uuid4()), 'Synthetic initial recovery price')).fetchone()[0]
            cost_current = db.execute('select public.admin_put_editorlm_cost_quote(%s,1,%s,%s,%s)',
                (cost_id, Jsonb(cost_definition | {'cost_microusd': '300000'}), str(uuid4()), 'Synthetic later recovery price')).fetchone()[0]
        binding_row = db.execute("select controller_id,account_id,receipt from editorlm_private.machine_binding_operations "
            "where receipt->>'target'='dedicated-test' order by created_at limit 1").fetchone()
        assert binding_row, 'registered_resource_recovery_fixture_required'
        resource_controller, resource_account, binding = binding_row
        previous = db.execute('select id from editorlm_private.resource_cost_samples where account_id=%s order by sampled_at desc,id desc limit 1', (resource_account,)).fetchone()
        resource_at = db.execute('select clock_timestamp()').fetchone()[0].astimezone(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')
        empty_resource = dict(physical_id=None,provider_sku=None,region=None,resource=None,capacity_gib=None,power=None,used_bytes=None)
        resource_sample = dict(id=str(uuid4()),previous_id=str(previous[0]) if previous else None,account_id=str(resource_account),
            workspace_id=binding['workspace_id'],instance_id=binding['instance_id'],binding_revision=binding['revision'],sampled_at=resource_at,
            resources=[empty_resource | dict(role='machine',state='present',physical_id=str(uuid4()),provider_sku='Synthetic_Recovery_VM',
                region='israelcentral',resource='synthetic-recovery-machine',power='deallocated'),
                empty_resource | dict(role='os_disk',state='unknown'),empty_resource | dict(role='documents_disk',state='unknown')])
        with db.transaction():
            db.execute('set local role editorlm_account_web')
            resource_receipt = db.execute('select editorlm_web.record_resource_cost_sample(%s,%s)',
                (resource_controller,json.dumps(resource_sample))).fetchone()[0]
        resource_evidence = db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (resource_sample['id'],)).fetchone()[0]
        assert resource_evidence[0]['quote'] == cost_current
    before = fingerprint(source)
    assert {item['item'] for item in before if item['kind'] == 'schema'} >= {
        'auth', 'public', 'editorlm_private', 'editorlm_web', 'editorlm_payments', 'editorlm_monitor', 'editorlm_retention'}
    tables = {item['item']: item['value']['rows'] for item in before if item['kind'] == 'table'}
    for table in REQUIRED:
        if tables.get(table, 0) <= 0: raise AssertionError('populated_recovery_fixture_required:' + table)
    created = False
    with psycopg.connect(**params, dbname='postgres', autocommit=True) as manager, TemporaryDirectory(prefix='editorlm-credit-recovery-') as temporary:
        try:
            directory = Path(temporary)
            assert directory.resolve().parent == Path(gettempdir()).resolve()
            assert directory.name.startswith('editorlm-credit-recovery-')
            plain = tool(dump, ['--format=custom', '--dbname=' + source])
            digest = hashlib.sha256(plain).hexdigest()
            cipher = AESGCM(AESGCM.generate_key(bit_length=256)); nonce = secrets.token_bytes(12)
            binding = ('synthetic-credit-recovery:' + source).encode('ascii')
            encrypted = nonce + cipher.encrypt(nonce, plain, binding)
            archive = directory / 'synthetic.dump.aesgcm'; archive.write_bytes(encrypted)
            del plain, encrypted
            stored = archive.read_bytes()
            for wrong, aad in ((stored[:-1] + bytes([stored[-1] ^ 1]), binding), (stored, binding + b'-wrong')):
                try: cipher.decrypt(wrong[:12], wrong[12:], aad)
                except InvalidTag: pass
                else: raise AssertionError('corrupt_or_foreign_backup_accepted')
            decoded = cipher.decrypt(stored[:12], stored[12:], binding)
            assert hashlib.sha256(decoded).hexdigest() == digest
            recovered = directory / 'recovered.dump'; recovered.write_bytes(decoded); del decoded
            manager.execute(sql.SQL('create database {}').format(sql.Identifier(restored))); created = True
            tool(restore, ['--exit-on-error', '--single-transaction', '--dbname=' + restored, str(recovered)])
            recovered.unlink()
            equal(fingerprint(restored), before, 'restored_data_or_authority_changed')
            equal(fingerprint(source), before, 'backup_changed_source')
            print('PASS encrypted fresh-credit dump/restore preserves populated ledger, holds, payments, consent, sequences, RLS and SQL authority; tampering fails closed')

            with psycopg.connect(**params, dbname=restored, autocommit=True) as db:
                assert db.execute("select editorlm_private.cost_quote_at('machine','synthetic-recovery-machine','israelcentral',%s)",
                                  (cost_original['effective_at'],)).fetchone()[0] == cost_original
                assert db.execute("select editorlm_private.cost_quote_at('machine','synthetic-recovery-machine','israelcentral',%s)",
                                  (cost_current['effective_at'],)).fetchone()[0] == cost_current
                assert db.execute('select cost_evidence from editorlm_private.resource_cost_samples where id=%s', (resource_sample['id'],)).fetchone()[0] == resource_evidence
                with db.transaction():
                    db.execute('set local role editorlm_account_web')
                    assert db.execute('select editorlm_web.record_resource_cost_sample(%s,%s)',
                        (resource_controller,json.dumps(resource_sample))).fetchone()[0] == resource_receipt
                with db.transaction(force_rollback=True):
                    def usage_version(version):
                        db.execute("insert into editorlm_private.managed_service_calls(call_id,account_id,operation,client_version,decision) "
                                   "values(%s,%s,'workflow',%s,'entitlement_required')", (str(uuid4()), actor, version))
                    usage_version('1.0.0')
                    usage_version('1.0.0-' + 'a' * 58)
                    for version in ('', None, '1.0.0-' + 'a' * 59, 'private request content'):
                        try:
                            with db.transaction(): usage_version(version)
                        except (psycopg.errors.CheckViolation, psycopg.errors.NotNullViolation): pass
                        else: raise AssertionError('restored_managed_version_constraint_weakened')
                # Explicit comparisons preserve the same 1..8/no-null contract
                # without BETWEEN's nested AND deparser changing after restore.
                with db.transaction(force_rollback=True):
                    def signing_key(label, controllers):
                        db.execute("insert into editorlm_private.machine_provisioning_keys(key_id,secret,audience,controller_ids) "
                                   "values(%s,decode(repeat('a',64),'hex'),'synthetic-recovery',%s::uuid[])", (label, controllers))
                    signing_key('synthetic-recovery-one', [str(uuid4())])
                    signing_key('synthetic-recovery-eight', [str(uuid4()) for _ in range(8)])
                    for controllers in ([], [str(uuid4()) for _ in range(9)], [None], None):
                        try:
                            with db.transaction(): signing_key('synthetic-recovery-invalid', controllers)
                        except (psycopg.errors.CheckViolation, psycopg.errors.NotNullViolation): pass
                        else: raise AssertionError('restored_controller_key_constraint_weakened')
                # Recovery does not replay business actions. Read-only financial
                # reconciliation and real role restrictions must still hold.
                with db.transaction():
                    db.execute('set local role service_role')
                    db.execute("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true)")
                    assert db.execute('select count(*) from public.reconcile_editorlm_credit()').fetchone()[0] == 0
                for role in ('anon', 'authenticated', 'service_role', 'editorlm_account_web', 'editorlm_payment_worker', 'editorlm_payment_monitor', 'editorlm_trial_notifier'):
                    with db.transaction():
                        db.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
                        for table in ('editorlm_private.settled_purchases', 'editorlm_private.paid_credit_allocations', 'public.credit_ledger',
                                      'editorlm_private.managed_service_calls', 'editorlm_private.cost_quotes', 'editorlm_private.cost_quote_versions',
                                      'editorlm_private.resource_cost_samples'):
                            try:
                                with db.transaction(): db.execute(sql.SQL('delete from {} where false').format(sql.Identifier(*table.split('.'))))
                            except psycopg.errors.InsufficientPrivilege: pass
                            else: raise AssertionError('restored_role_has_direct_financial_write:' + role)
                # A new connection cannot infer provider replay permission from
                # elapsed backup time; existing operation rows remain byte-bound.
            equal(fingerprint(restored), before, 'read_only_recovery_checks_changed_restored_data')
            equal(fingerprint(source), before, 'recovery_changed_source')
            print('PASS restored financial reconciliation and runtime-role write refusals leave both ledgers and all operation receipts unchanged')
        finally:
            if created:
                manager.execute(sql.SQL('drop database {} with (force)').format(sql.Identifier(restored)))


if __name__ == '__main__': main()
