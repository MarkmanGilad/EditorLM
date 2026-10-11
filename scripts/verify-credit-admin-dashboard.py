"""Website reads and exact administrator actions on disposable localhost SQL."""
import json
from pathlib import Path
import re
import secrets
import sys
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gateway" / "account-service"))
from account_gateway import AccountGateway
from auth_provider import AuthSession
from browser_routes import SESSION_COOKIE
from browser_sessions import BrowserSessions
from email_signin import EmailSignIn
from test_auth import MemoryStore
from web_app import create_app

ADMIN = "bd000000-0000-4000-8000-000000000001"


class SyntheticAuth:
    def verified_user(self, token):
        assert token == "synthetic-dashboard-admin"
        return {"id": ADMIN, "email": "admin@example.invalid", "email_confirmed_at": "2026-10-01T00:00:00Z", "factors": []}

    def close(self):
        pass


def main():
    database, port = sys.argv[1:]
    if not re.fullmatch(r"editorlm_billing_test_[a-f0-9]{16}_credits", database) or not port.isdigit() or not 1024 <= int(port) <= 65535:
        raise ValueError("disposable_local_database_required")
    with psycopg.connect(host="127.0.0.1", hostaddr="127.0.0.1", port=port, dbname=database, user="postgres",
                          password="", sslmode="disable", connect_timeout=15, autocommit=True) as db:
        state = {"aal": "aal2", "lost": False}
        calls = []
        allowed = {"get_editorlm_admin_context", "admin_get_editorlm_credit_plans",
                   "admin_list_editorlm_credit_accounts", "admin_get_editorlm_credit_user_summary",
                   "admin_lookup_editorlm_credit_account", "admin_remove_editorlm_credits", "admin_set_editorlm_account_access"}

        def transport(request):
            assert request.url.host == "127.0.0.1" and request.headers["authorization"] == "Bearer synthetic-dashboard-admin"
            name = request.url.path.rsplit("/", 1)[-1]
            assert name in allowed
            args = json.loads(request.content)
            assert all(re.fullmatch(r"p_[a-z_]+", key) for key in args)
            calls.append(name)
            try:
                with db.transaction():
                    db.execute("set local role authenticated")
                    db.execute("select set_config('request.jwt.claims', %s, true)",
                               (json.dumps({"sub": ADMIN, "role": "authenticated", "aal": state["aal"]}),))
                    statement = sql.SQL("select public.{}({})").format(sql.Identifier(name),
                        sql.SQL(",").join(sql.SQL("{} => %s").format(sql.Identifier(key)) for key in args))
                    result = db.execute(statement, list(args.values())).fetchone()[0]
            except psycopg.Error as error:
                return httpx.Response(400, json={"message": error.diag.message_primary})
            if state["lost"] and name == "admin_remove_editorlm_credits":
                state["lost"] = False
                raise httpx.ReadError("Synthetic lost reply after commit")
            return httpx.Response(200, json=result)

        def financial():
            return db.execute("select (select count(*) from public.credit_ledger), (select jsonb_agg(to_jsonb(e) order by e.account_id) from public.embedding_entitlements e)").fetchone()

        before = financial()
        gateway = AccountGateway("http://127.0.0.1", "sb_publishable_fixture", local_test=True,
                                 ledger_unit="microcredits", transport=httpx.MockTransport(transport))
        store, provider = MemoryStore(lambda: 1000000), SyntheticAuth()
        sessions = BrowserSessions(store, provider, clock=lambda: 1000000)
        with store.transaction() as tx:
            cookie = sessions.issue(tx, AuthSession("synthetic-dashboard-admin", "synthetic-refresh", 3600, ADMIN), "en")
        origin = "https://test-account.editorlm.com"
        app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32), clock=lambda: 1000000), origin, gateway)
        try:
            # Validate each composed response directly so a contract failure has
            # its parser traceback instead of only the public generic error page.
            gateway.admin_user_summary("synthetic-dashboard-admin")
            catalog = gateway.admin_plans("synthetic-dashboard-admin")
            assert {row["deployment"] for row in catalog["plans"]} >= {"cloud", "customer", "unconfigured"}
            for row in catalog["plans"]:
                infrastructure = db.execute("select deployment,machine_resource,disk_gib from public.editorlm_plan_versions where plan_id=%s and revision=%s",
                                            (row["id"], row["revision"])).fetchone()
                assert tuple(row[key] for key in ("deployment", "machine_resource", "disk_gib")) == infrastructure
            gateway.admin_users("synthetic-dashboard-admin", filter="low_balance", threshold=9000002, search="dashboard-")
            with TestClient(app, base_url=origin, follow_redirects=False) as client:
                client.cookies.set(SESSION_COOKIE, cookie)
                response = client.get("/admin/users?filter=low_balance&threshold=9.000002&q=dashboard-")
                assert response.status_code == 200, response.text
                assert "dashboard-one@example.invalid" in response.text and "dashboard-two@example.invalid" not in response.text
                assert "9.000001" in response.text and "Available credits" in response.text
                assert "Estimated embedding cost this month" in response.text and "tokens" not in response.text.lower()
                assert response.headers["cache-control"] == "no-store"
                assert client.get("/admin/plans").status_code == 200
                owner = "bcd00000-0000-4000-8000-000000000002"
                detail = client.get("/admin?account=" + owner)
                assert detail.status_code == 200, detail.text
                assert "Available credits" in detail.text and "tokens" not in detail.text.lower()
                plans=client.get("/admin/plans?account=" + owner)
                assert plans.status_code == 200
                assert '/admin/resource-costs?account='+owner in plans.text
                # Existing signup probe has just exercised real trial activation.
                response = client.get("/admin/users?filter=all")
                assert response.status_code == 200, response.text
                state["aal"] = "aal1"
                count = len(calls)
                response = client.get("/admin/users")
                assert response.status_code == 303 and response.headers["location"] == "/admin/mfa"
                assert calls[count:] == ["get_editorlm_admin_context"]
                assert financial() == before
                state["aal"] = "aal2"
                fields = dict(csrf=sessions.read(cookie).csrf, account_id=owner, action_id=str(uuid4()), action="remove_credit",
                              amount="0.000001", reason="Exact website removal fixture", confirmation="")
                state["lost"] = True
                failed = client.post("/admin/action", data=fields, headers={"origin": origin})
                assert failed.status_code == 503 and fields["action_id"] in failed.text
                saved = financial()
                applied = client.post("/admin/action", data=fields, headers={"origin": origin})
                assert applied.status_code == 200 and "Change applied" in applied.text
                assert "99.999999" in applied.text and "tokens" not in applied.text.lower()
                assert financial() == saved
                assert db.execute("select count(*) from public.credit_ledger where operation_key=%s",
                                  ("admin-credit-removal:" + fields["action_id"],)).fetchone() == (1,)
                fields.update(action="suspend", action_id=str(uuid4()), amount="")
                assert client.post("/admin/action", data=fields, headers={"origin": origin}).status_code == 200
                assert db.execute("select status from public.editorlm_accounts where id=%s", (owner,)).fetchone() == ("suspended",)
                fields.update(action="reactivate", action_id=str(uuid4()))
                assert client.post("/admin/action", data=fields, headers={"origin": origin}).status_code == 200
                assert financial() == saved
        finally:
            gateway.close()
    print("PASS local credit administrator website and authenticated SQL with exact action recovery")


if __name__ == "__main__":
    main()
