"""Invoked only by scripts/test-accounts-auth.cjs with synthetic localhost data.

Exercises the product adapter and private store against the actual GoTrue API.
Input secrets arrive over stdin, never command arguments, files or output.
"""
import json
import secrets
import sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

from auth_provider import AuthProvider
from flow_store import FlowStore
from secret_records import RecordCipher, record_id


def smoke_identity_probe(config):
    """Pin product requests as usual, remapping ONLY this test's two local servers."""
    import httpx
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skill-service"))
    from deployment_smoke import SmokeIdentity, SUPABASE_ORIGIN
    from smoke_service import SmokeFailure
    for value in (config["auth_url"], config["rest_url"]):
        target = urlsplit(value)
        if (target.scheme != "http" or target.hostname not in {"127.0.0.1", "localhost"}
                or target.username or target.password or target.path not in {"", "/"}
                or target.query or target.fragment):
            raise RuntimeError("local_auth_probe_only")
    with httpx.Client(timeout=10, trust_env=False, follow_redirects=False) as local:
        def remap(request):
            url = str(request.url)
            if url.startswith(SUPABASE_ORIGIN + "/auth/v1/"):
                target = config["auth_url"] + url.removeprefix(SUPABASE_ORIGIN + "/auth/v1")
            elif url.startswith(SUPABASE_ORIGIN + "/rest/v1/"):
                target = config["rest_url"] + url.removeprefix(SUPABASE_ORIGIN + "/rest/v1")
            else:
                raise RuntimeError("unexpected_smoke_identity_origin")
            return local.request(request.method, target, content=request.content,
                                 headers={key: value for key, value in request.headers.items() if key != "host"})
        with httpx.Client(transport=httpx.MockTransport(remap), trust_env=False, follow_redirects=False) as client:
            identity = SmokeIdentity(client, "sb_publishable_synthetic", config["email"], config["password"], config["user_id"])
            denied = False
            try:
                with identity.session():
                    pass
            except SmokeFailure as error:
                if error.args != ("smoke_identity_must_be_non_admin",):
                    raise
                denied = True
            assert denied is bool(config.get("expect_admin_denied"))
    print("Dedicated deployment smoke identity verified against local Auth and PostgREST.")


def main():
    config = json.loads(sys.stdin.read(65536))
    dsn = urlsplit(config["dsn"])
    if dsn.hostname != "127.0.0.1" or not dsn.path.startswith("/editorlm_auth_test_"):
        raise RuntimeError("local_auth_probe_only")
    if config.get("smoke_identity_only"):
        smoke_identity_probe(config)
        return
    if config.get("authority_only"):
        store = FlowStore(config["dsn"], RecordCipher("test", {"test": secrets.token_bytes(32)}))
        store.verify_authority()
        print("Restricted database authority verified.")
        return
    provider = AuthProvider(config["auth_url"], "sb_publishable_synthetic", config["web_origin"],
                            config["client_id"], config["client_secret"], local_test=True)
    try:
        first = provider.create_browser_session(config["desktop_access"])
        second = provider.refresh_browser(first.refresh_token, first.user_id)
        assert first.user_id == second.user_id == config["user_id"]
        # A repeat handoff uses GoTrue's previous-consent auto-approval response.
        third = provider.create_browser_session(config["desktop_access"])
        assert third.refresh_token != second.refresh_token
        assert third.user_id == first.user_id
        store = FlowStore(config["dsn"], RecordCipher("test", {"test": secrets.token_bytes(32)}))
        store.verify_authority()
        identifier = record_id(secrets.token_urlsafe(32))
        with store.transaction() as tx:
            tx.put("browser_session", identifier, {"refresh_token": second.refresh_token}, None, account_id=second.user_id)
        def consume():
            with store.transaction() as tx:
                item = tx.get("browser_session", identifier)
                if item:
                    tx.delete("browser_session", identifier)
                return item is not None
        with ThreadPoolExecutor(max_workers=2) as workers:
            assert sum(workers.map(lambda _: consume(), range(2))) == 1
        print("Product Auth adapter: separate OAuth session, refresh, prior consent and restricted PostgreSQL row locking passed.")
        if config.get("serve_port"):
            import uvicorn
            from email_signin import EmailSignIn
            from web_app import create_app
            from account_gateway import AccountGateway
            port = config["serve_port"]
            if type(port) is not int or not 1024 <= port <= 65535:
                raise RuntimeError("local_auth_probe_only")
            gateway = AccountGateway(config["rest_url"], "sb_publishable_synthetic", local_test=True)
            app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32)), config["web_origin"], gateway)
            print("account-probe-ready", flush=True)
            uvicorn.run(app, host="127.0.0.1", port=port, access_log=False, log_level="critical")
    finally:
        provider.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Only synthetic test failures; never dump request/response or input data.
        diagnostic = getattr(getattr(error, "diag", None), "message_primary", "")
        print("Live adapter probe failed: " + type(error).__name__ + (": " + diagnostic if diagnostic else ""), file=sys.stderr)
        sys.exit(1)
