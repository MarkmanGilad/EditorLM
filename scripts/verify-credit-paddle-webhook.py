"""Real HTTP/store/inbox probe in the harness's disposable localhost database."""
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import secrets
import sys
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import make_conninfo
from psycopg.types.json import Jsonb

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gateway" / "account-service"))
from fastapi.testclient import TestClient
from email_signin import EmailSignIn
from flow_store import FlowStore
from paddle_webhook import PaddleWebhook, WebhookConfiguration, WEBHOOK_PATH
from test_auth import FakeProvider
from test_paddle_webhook import body, signature, NOW, SECRET, DEPLOYMENT
from web_app import create_app


def main():
    if len(sys.argv) != 3 or not re.fullmatch(r"editorlm_billing_test_[a-f0-9]{16}_credits", sys.argv[1]):
        raise ValueError("disposable_database_required")
    port = int(sys.argv[2])
    if not 1024 <= port <= 65535:
        raise ValueError("local_port_required")
    params = {"host": "127.0.0.1", "port": port, "dbname": sys.argv[1], "connect_timeout": 5}
    role = "webhook_probe_" + secrets.token_hex(8)
    store = FlowStore(make_conninfo(**params, user=role), None, ledger_unit="microcredits")
    service = PaddleWebhook(store, WebhookConfiguration(DEPLOYMENT, "sandbox", SECRET), clock=lambda: NOW)
    flow = EmailSignIn(store, FakeProvider(), b"r" * 32)
    payload = body(event_id="evt_" + "9" * 26)
    event_id = "evt_" + "9" * 26
    with psycopg.connect(**params, user="postgres", autocommit=True) as admin:
        admin.execute(sql.SQL("create role {} login inherit").format(sql.Identifier(role)))
        try:
            admin.execute(sql.SQL("grant editorlm_account_web to {}").format(sql.Identifier(role)))
            # No API key, provider account, customer record or open checkout is needed.
            assert admin.execute("select checkout_enabled from public.embedding_service_config where singleton").fetchone() == (False,)
            before_ledger = admin.execute("select count(*) from public.credit_ledger").fetchone()

            def state():
                return admin.execute("select event_sha256,deliveries,state from editorlm_private.payment_events where environment='sandbox' and event_id=%s", (event_id,)).fetchone()

            def deliveries():
                return admin.execute('select notification_id,body_sha256,event_sha256 from editorlm_private.payment_deliveries where event_id=%s', (event_id,)).fetchall()

            # This probe is restricted to a disposable localhost database.
            # Check the store directly so a test failure identifies authority
            # versus connectivity before production's startup redaction.
            store.verify_authority()
            with TestClient(create_app(flow, DEPLOYMENT.web_origin, paddle_webhook=service), base_url=DEPLOYMENT.web_origin) as client:
                def send(data=payload, signed=None):
                    return client.post(WEBHOOK_PATH, content=data, headers={"Content-Type": "application/json",
                        "Paddle-Signature": signed if signed is not None else signature(data)})
                assert send(signed=signature(payload, secret=SECRET + "wrong")).status_code == 401
                assert state() is None
                assert send().status_code == 200
                original = state()
                assert original[1:] == (1, "queued")
                assert deliveries() == [('ntf_' + '1' * 26, hashlib.sha256(payload).hexdigest(), original[0])]
                # Inject uncertainty after the real SQL transaction committed.
                receive = store.receive_paddle_event
                def lost_reply(target, event):
                    receive(target, event)
                    raise RuntimeError("synthetic post-commit transport failure")
                store.receive_paddle_event = lost_reply
                assert send().status_code == 503
                assert state()[1] == 2
                store.receive_paddle_event = receive
                assert send().status_code == 200
                assert state()[1] == 3
                assert len(deliveries()) == 1
                lease = str(uuid4())
                admin.execute("update editorlm_private.payment_events set state='processing',lease_owner=%s,lease_token=%s,"
                              "lease_until=clock_timestamp()+interval '120 seconds' where event_id=%s", (str(uuid4()), lease, event_id))
                assert send(payload + b" ").status_code == 200
                assert state() == (original[0], 4, "processing")
                redelivered = json.loads(payload)
                redelivered['notification_id'] = 'ntf_' + '7' * 26
                redelivered['occurred_at'] = '2026-10-10T03:00:00.123456+03:00'
                assert send(json.dumps(redelivered, sort_keys=True, indent=2).encode()).status_code == 200
                assert state() == (original[0], 5, 'processing')
                assert len(deliveries()) == 3
                assert {item[2] for item in deliveries()} == {original[0]}
                assert str(admin.execute('select lease_token from editorlm_private.payment_events where event_id=%s', (event_id,)).fetchone()[0]) == lease
                assert admin.execute('select count(*) from editorlm_private.payment_event_conflicts where event_id=%s', (event_id,)).fetchone() == (0,)
                redelivered['data']['amount'] = '1001'
                assert send(json.dumps(redelivered).encode()).status_code == 200
                assert state() == (original[0], 6, 'attention')
                assert admin.execute("select count(*) from editorlm_private.payment_event_conflicts where event_id=%s", (event_id,)).fetchone() == (1,)
                assert admin.execute('select lease_token from editorlm_private.payment_events where event_id=%s', (event_id,)).fetchone() == (None,)
                assert len(deliveries()) == 4
                # A failed delivery receipt rolls back the event too, so HTTP
                # never acknowledges event identity without its signed proof.
                admin.execute("""create function editorlm_private.synthetic_delivery_failure() returns trigger language plpgsql as $$
                    begin raise exception 'synthetic_delivery_failure'; end $$;
                    create trigger synthetic_delivery_failure before insert on editorlm_private.payment_deliveries
                    for each row execute function editorlm_private.synthetic_delivery_failure();""")
                failed_id = 'evt_' + '8' * 26
                try:
                    assert send(body(event_id=failed_id)).status_code == 503
                    assert admin.execute('select count(*) from editorlm_private.payment_events where event_id=%s', (failed_id,)).fetchone() == (0,)
                finally:
                    admin.execute('drop trigger synthetic_delivery_failure on editorlm_private.payment_deliveries; drop function editorlm_private.synthetic_delivery_failure()')
                # SQL compares all three immutable deployment coordinates.
                event = service.configuration.target
                from paddle_webhook import project_event
                for target in [event | {"environment": "live"}, event | {"project_ref": "z" * 20},
                               event | {"account_origin": "https://other-account.editorlm.com"}, event | {"extra": True}]:
                    try:
                        store.receive_paddle_event(target, project_event(payload))
                    except psycopg.Error:
                        pass
                    else:
                        raise AssertionError("foreign payment target accepted")
                for malformed in [project_event(payload) | {"personal": "private@example.invalid"},
                                  project_event(payload) | {"resource_kind": "subscription"},
                                  project_event(payload) | {"body_sha256": None},
                                  project_event(payload) | {"event_sha256": 'wrong'},
                                  project_event(payload) | {"notification_id": 'wrong'}]:
                    try:
                        store.receive_paddle_event(event, malformed)
                    except psycopg.Error:
                        pass
                    else:
                        raise AssertionError("invalid inbox projection accepted")
            for caller in ("anon", "authenticated", "service_role"):
                with admin.transaction():
                    admin.execute(sql.SQL("set local role {}").format(sql.Identifier(caller)))
                    try:
                        with admin.transaction():
                            admin.execute("select editorlm_web.receive_paddle_event(%s,%s)",
                                          (Jsonb(service.configuration.target), Jsonb(project_event(payload))))
                    except psycopg.errors.InsufficientPrivilege:
                        pass
                    else:
                        raise AssertionError("non-website role can inject events")
            assert admin.execute("select count(*) from public.credit_ledger").fetchone() == before_ledger
            assert state()[1] == 6
        finally:
            admin.execute(sql.SQL("drop owned by {}").format(sql.Identifier(role)))
            admin.execute(sql.SQL("drop role {}").format(sql.Identifier(role)))
    print("PASS local Paddle HTTP signature and durable SQL inbox")
    print('PASS distinct delivery fingerprints preserve one event lease and actual snapshot conflicts retain evidence')


if __name__ == "__main__":
    if len(sys.argv) == 2:
        # Optional fast entry through the same isolated checkout fixture.
        root = Path(__file__).resolve().parents[1]
        spec = importlib.util.spec_from_file_location('isolated_checkout', root / 'scripts' / 'verify-credit-checkout-isolated.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        def probe(db, *_):
            db.execute('update public.embedding_service_config set checkout_enabled=false')
            previous = sys.argv
            try:
                sys.argv = [__file__, db.info.dbname, str(db.info.port)]
                main()
            finally:
                sys.argv = previous
        module.main(after_checkout=probe)
    else:
        main()
