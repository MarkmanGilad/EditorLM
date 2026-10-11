"""Real administrator website and catalog SQL on one disposable localhost database.

Auth is synthetic. HTTP RPC transport runs the actual SQL as authenticated,
including its MFA and privileges. Provider confirmation is an explicitly
synthetic database-owner fixture, never a Paddle call.
"""
import html
import json
from pathlib import Path
import re
import secrets
import sys
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gateway" / "account-service"))
from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from sales_admin_routes import PATH
from sales_catalog import SalesCatalog
from test_auth import MemoryStore
from web_app import create_app

ADMIN = "bd000000-0000-4000-8000-000000000001"


class SyntheticAuth:
    def verified_user(self, token):
        assert token == "synthetic-sales-admin"
        return {"id": ADMIN, "email": "sales-admin@example.invalid", "email_confirmed_at": "2026-10-01T00:00:00Z", "factors": []}

    def close(self):
        pass


def hidden(response):
    return {key: html.unescape(value) for key, value in re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', response.text)}


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r"editorlm_billing_test_[a-f0-9]{16}_credits", database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError("disposable_local_database_required")
    params = dict(host="127.0.0.1", hostaddr="127.0.0.1", port=port, dbname=database, user="postgres", password="", sslmode="disable", connect_timeout=15)
    with psycopg.connect(**params, autocommit=True) as connection:
        state = {"aal": "aal2", "lost": None}
        calls = []
        allowed = {"get_editorlm_admin_context", "admin_get_editorlm_sales_prices", "admin_get_editorlm_sales_price",
                   "admin_put_editorlm_sales_price", "admin_publish_editorlm_sales_price", "admin_get_editorlm_sales_price_operation",
                   "admin_get_editorlm_sales_publication_operation"}

        def transport(request):
            assert request.url.host == "127.0.0.1" and request.headers["authorization"] == "Bearer synthetic-sales-admin"
            name = request.url.path.rsplit("/", 1)[-1]
            assert name in allowed
            args = json.loads(request.content)
            assert all(re.fullmatch(r"p_[a-z_]+", key) for key in args)
            calls.append((name, args))
            try:
                with connection.transaction():
                    connection.execute("set local role authenticated")
                    connection.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps({"sub": ADMIN, "role": "authenticated", "aal": state["aal"]}),))
                    statement = sql.SQL("select public.{}({})").format(sql.Identifier(name),
                        sql.SQL(",").join(sql.SQL("{} => %s").format(sql.Identifier(key)) for key in args))
                    result = connection.execute(statement, [Jsonb(value) if isinstance(value, dict) else value for value in args.values()]).fetchone()[0]
            except psycopg.Error as error:
                return httpx.Response(400, json={"message": error.diag.message_primary})
            if state["lost"] == name:
                state["lost"] = None
                raise httpx.ReadError("Synthetic lost reply after commit")
            return httpx.Response(200, json=result)

        def financial():
            return connection.execute("select (select count(*) from public.credit_ledger), (select count(*) from editorlm_private.paid_credit_allocations), (select jsonb_agg(to_jsonb(e) order by e.account_id) from public.embedding_entitlements e)").fetchone()

        before = financial()
        gateway = AccountGateway("http://127.0.0.1", "sb_publishable_fixture", local_test=True, ledger_unit="microcredits", transport=httpx.MockTransport(transport))
        store, provider = MemoryStore(lambda: 1000000), SyntheticAuth()
        sessions = BrowserSessions(store, provider, clock=lambda: 1000000)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("synthetic-sales-admin", "synthetic-refresh", 3600, ADMIN), "en")
        csrf = sessions.read(cookie).csrf
        origin = "https://test-account.editorlm.com"
        app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: 1000000), origin, gateway)
        try:
            with TestClient(app, base_url=origin, follow_redirects=False) as client:
                client.cookies.set(SESSION_COOKIE, cookie)
                catalog = SalesCatalog(gateway)
                price_id, action_id = str(uuid4()), str(uuid4())

                def post(suffix, fields):
                    return client.post(PATH + suffix, data=fields, headers={"origin": origin})

                fields = dict(csrf=csrf, action="draft", action_id=action_id, reason="Synthetic sales website validation", id=price_id,
                    expected_revision="0", environment="sandbox", kind="topup", name="Website credits", amount="25.50", credits="2750.000001",
                    billing_cycle="once", is_public="true", terms_version="sales-v1", privacy_version="privacy-v1",
                    plan_id="", plan_revision="", capability_id="", machine_resource="", storage_gib="")
                preview = post("/preview", fields)
                assert preview.status_code == 200, preview.text
                assert not any(name.startswith("admin_put") for name, _ in calls)
                approved = hidden(preview)
                state["lost"] = "admin_put_editorlm_sales_price"
                applied = post("/apply", approved)
                assert applied.status_code == 303, applied.text
                assert calls[-1][0] == "admin_get_editorlm_sales_price_operation"
                assert post("/apply", approved).status_code == 303
                row = catalog.get("synthetic-sales-admin", price_id)
                assert row["revision"] == 1 and row["credit_units"] == "2750000001" and row["amount_minor"] == "2550"
                assert row["provider_confirmed"] is False and row["enabled"] is False
                assert client.get(PATH).status_code == 200
                assert row in catalog.list("synthetic-sales-admin", "sandbox")["rows"]
                pub = dict(csrf=csrf, action="publish", action_id=str(uuid4()), reason="Synthetic publication", id=price_id,
                           revision="1", expected_published_revision="", enabled="true")
                assert post("/preview", pub).status_code == 400
                # A forged apply cannot bypass the actual SQL confirmation requirement.
                forged = dict(csrf=csrf, action="publish", action_id=pub["action_id"], reason=pub["reason"], confirmed="yes",
                    payload=json.dumps(dict(id=price_id, revision=1, expected_published_revision=None, enabled=True)))
                assert post("/apply", forged).status_code == 400
                observation = dict(environment="sandbox", product_id="synthetic_web_product", price_id="synthetic_web_price_" + price_id,
                    product_active=True, price_active=True, currency="USD", amount_minor="2550", tax_mode="included", billing_cycle="once",
                    quantity_min=1, quantity_max=1, trial=False)
                connection.execute("select editorlm_private.confirm_sales_price(%s,1,%s,%s,%s,%s)",
                    (price_id, observation["product_id"], observation["price_id"], Jsonb(observation), "a" * 64))
                preview = post("/preview", pub)
                assert preview.status_code == 200, preview.text
                publication = hidden(preview)
                state["aal"] = "aal1"
                assert post("/apply", publication).headers["location"] == "/admin/mfa"
                state["aal"] = "aal2"
                state["lost"] = "admin_publish_editorlm_sales_price"
                response = post("/apply", publication)
                assert response.status_code == 303, response.text
                assert calls[-1][0] == "admin_get_editorlm_sales_publication_operation"
                assert catalog.get("synthetic-sales-admin", price_id)["is_published"] is True
                fields.update(expected_revision="1", action_id=str(uuid4()), amount="30.00", credits="3000", name="Next version")
                second = hidden(post("/preview", fields))
                assert post("/apply", second).status_code == 303
                latest = catalog.get("synthetic-sales-admin", price_id)
                assert latest["revision"] == 2 and latest["published_revision"] == 1 and latest["is_published"] is False
                previous = catalog.get("synthetic-sales-admin", price_id, 1)
                assert previous["amount_minor"] == "2550" and previous["credit_units"] == "2750000001" and previous["is_published"] is True
                assert "Latest version is a draft" in client.get(PATH).text
                assert "Prepare the next version" not in client.get(PATH + "?environment=sandbox&price=" + price_id + "&revision=1").text
                # Original receipts may be read again without overwriting version two.
                assert post("/apply", approved).status_code == 303
                assert catalog.get("synthetic-sales-admin", price_id)["revision"] == 2
                assert financial() == before
        finally:
            gateway.close()
    print("PASS local sales website and real catalog SQL: draft, MFA, provider gate, publication, lost replies, immutable prior terms, unchanged funding")


if __name__ == "__main__":
    main()
