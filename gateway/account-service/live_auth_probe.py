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

from auth_provider import AuthFault, AuthProvider
from flow_store import FlowStore
from secret_records import RecordCipher, record_id


def cloud_approval_probe(store):
    """Exercise actual encrypted writes under the existing PostgreSQL constraints."""
    from uuid import uuid4
    from cloud_access import CloudConfiguration
    from cloud_onboarding import approve, has_approval, APPROVAL_EXPIRY
    from browser_sessions import BrowserContext, BrowserSessions
    context = BrowserContext(str(uuid4()), "synthetic-access", "c" * 43, "en", "synthetic@example.invalid")
    config = CloudConfiguration("https://cloud.example.invalid", str(uuid4()), frozenset())
    sessions = BrowserSessions(store, None)
    key = record_id("cloud-onboarding:" + context.user_id)
    try:
        assert not has_approval(sessions, context, config)
        approve(sessions, context, config, context.csrf, "yes", "yes")
        reloaded = BrowserSessions(FlowStore(store.dsn, store.cipher), None)
        assert has_approval(reloaded, context, config)
        with store.transaction() as tx:
            row = tx.connection.execute("select account_id,extract(epoch from expires_at) from editorlm_web.records where purpose=%s and id=%s", ("website_trial", key)).fetchone()
            assert str(row[0]) == context.user_id and float(row[1]) == APPROVAL_EXPIRY
        approve(reloaded, context, config, context.csrf, "yes", "yes")
        changed = CloudConfiguration(config.origin, str(uuid4()), frozenset())
        assert not has_approval(reloaded, context, changed)
    finally:
        with store.transaction() as tx:
            tx.delete("website_trial", key)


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


def serve_probe(config, provider, store):
    import uvicorn
    from email_signin import EmailSignIn
    from web_app import create_app
    from account_gateway import AccountGateway
    from trial_identity import TrialIdentity
    from trial_service import TrialService
    import base64
    from urllib.parse import urlencode
    port = config["serve_port"]
    if type(port) is not int or not 1024 <= port <= 65535:
        raise RuntimeError("local_auth_probe_only")
    gateway = AccountGateway(config["rest_url"], "sb_publishable_synthetic", local_test=True, ledger_unit=store.ledger_unit)
    # Local Auth has no external CAPTCHA credentials. First prove the
    # real adapter refuses it, then substitute only the human verdict
    # for this isolated HTTP/SMTP test. PKCE/OAuth/SQL remain real.
    try:
        provider.send_website_email("captcha-check@example.invalid", "a" * 64, "b" * 43, "fixture", create_user=True)
        raise AssertionError("unprotected_auth_must_not_send")
    except AuthFault as error:
        assert error.code == "authentication_human_unavailable"
    def fixture_email(email, state, challenge, captcha_token, *, create_user, send_allowed=True):
        if not captcha_token.startswith("local-human-fixture-"):
            raise AuthFault("authentication_human_required")
        if not send_allowed:
            return
        provider._request("POST", "/otp?" + urlencode({"redirect_to": config["web_origin"] +
            "/auth/website-complete?" + urlencode({"state": state})}), body={"email": email,
            "create_user": create_user, "code_challenge": challenge, "code_challenge_method": "s256"})
    provider.send_website_email = fixture_email
    identity = TrialIdentity("probe", {"probe": base64.b64decode(config["trial_identity_key"])})
    trial = TrialService(store, provider, identity, rate_key=secrets.token_bytes(32), ledger_unit=store.ledger_unit)
    desktop = store.ledger_unit == "microcredits"
    prefix = "desktop-trial-" if desktop else ""
    legal = {kind: {"version": prefix + kind + "-v1", "balance_unit": store.ledger_unit,
                    "url": "https://editorlm.com/" + kind + "/v1"} for kind in ("terms", "privacy")}
    # Origin metadata is checked by the public desktop form. Auth, callbacks,
    # the HTTP listener and the database all remain on loopback.
    site_origin = config["site_origin"] if desktop else config["web_origin"]
    options = {"site_key": "local-human-fixture-key", "legal": legal, "code_entry": desktop}
    app = create_app(EmailSignIn(store, provider, secrets.token_bytes(32)), site_origin, gateway,
                     trials=trial, website_options=options)
    print("account-probe-ready", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=port, access_log=False, log_level="critical")


def desktop_probe(config, provider):
    """Fresh credit ledger. Only the human check and the final storage hop are fixtures."""
    from types import SimpleNamespace
    from unittest.mock import patch

    def installer(version, platform, filename):
        # No storage credentials. The Node harness maps only this test URI to loopback.
        return ("https://editorlmpilotfilesilc.blob.core.windows.net/desktop-installers/"
                f"{version}/{platform}/{filename}?sp=r&sr=b&spr=https&sig=local-test")

    environment = {"EDITORLM_PUBLIC_TRIAL": "false", "EDITORLM_DESKTOP_PUBLIC_TRIAL": "true",
                   "EDITORLM_DESKTOP_LEASE_PRIVATE_KEY": config["desktop_lease_key"],
                   "EDITORLM_DESKTOP_RELEASE_CATALOG": config["catalog"],
                   "EDITORLM_DESKTOP_STORAGE_ACCOUNT": "localfixture", "EDITORLM_DESKTOP_COMPONENT_CATALOG": ""}
    with patch.dict("os.environ", environment), \
            patch("desktop_downloads.installer_store", return_value=SimpleNamespace(installer_sas=installer)):
        store = FlowStore(config["dsn"], RecordCipher("test", {"test": secrets.token_bytes(32)}),
                          ledger_unit="microcredits")
        store.verify_authority()
        serve_probe(config, provider, store)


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
    if config.get("cloud_approval_only"):
        store = FlowStore(config["dsn"], RecordCipher("test", {"test": secrets.token_bytes(32)}))
        store.verify_authority()
        cloud_approval_probe(store)
        print("Cloud approval persisted and reloaded under the existing restricted PostgreSQL role.")
        return
    provider = AuthProvider(config["auth_url"], "sb_publishable_synthetic", config["web_origin"],
                            config["client_id"], config["client_secret"], local_test=True)
    try:
        if config.get("desktop_lease_key"):
            desktop_probe(config, provider)
            return
        if config.get("trial_activation_only"):
            from datetime import datetime, timezone
            from uuid import uuid4
            from trial_identity import TrialIdentity
            from trial_service import TrialService
            store = FlowStore(config["dsn"], RecordCipher("test", {"test": secrets.token_bytes(32)}))
            store.verify_authority()
            # A website-owned email session is only a bootstrap. Its independent
            # browser session must keep working after bootstrap logout.
            browser = provider.create_browser_session(config["desktop_access"])
            provider.logout_local(config["desktop_access"])
            browser = provider.refresh_browser(browser.refresh_token, browser.user_id)
            import base64
            service = TrialService(store, provider, TrialIdentity("probe", {"probe": base64.b64decode(config["trial_identity_key"])}))
            offered = service.preview(browser.access_token)
            assert offered["state"] == "trial_available"
            approval = dict(action_id=str(uuid4()), offer=offered["offers"][0], terms_version=offered["terms_version"],
                            privacy_version=offered["privacy_version"], accepted_at=datetime.now(timezone.utc))
            with ThreadPoolExecutor(max_workers=2) as workers:
                results = list(workers.map(lambda _: service.activate(browser.access_token, **approval), range(2)))
            assert results[0] == results[1] and results[0]["state"] == "trial_activated"
            assert results[0]["tokens"] == 500000
            assert service.preview(browser.access_token)["state"] == "existing_account"
            provider.logout_local(browser.access_token)
            print("Verified website identity activated once through the restricted server capability.")
            return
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
        # Real restricted-role PostgreSQL acceptance for the group-code guard.
        from trial_service import TrialService
        from trial_identity import TrialFault
        guard_user = {"id": config["user_id"], "email": "guard@example.invalid", "email_confirmed_at": "verified"}
        guard_provider = type("Provider", (), {"verified_user": lambda _, token: guard_user})()
        guard = TrialService(store, guard_provider, None, rate_key=secrets.token_bytes(32))
        guard._call = lambda query, values: {"state": "existing_account"}
        for _ in range(12):
            guard.preview("synthetic", "ab2-jk9 ", source="203.0.113.20")
        with store.transaction() as tx:
            assert tx.rate_read(record_id("trial-group-account:" + guard_user["id"])) == (0, 0)
        def invalid_call(query, values):
            raise TrialFault("trial_group_unavailable")
        guard._call = invalid_call
        def guess(_):
            try:
                guard.preview("synthetic", "bad", source="203.0.113.20")
            except TrialFault as error:
                return error.code
        with ThreadPoolExecutor(max_workers=8) as workers:
            outcomes = list(workers.map(guess, range(24)))
        assert outcomes.count("trial_group_unavailable") == 10, outcomes
        assert outcomes.count("trial_group_rate_limited") == 14, outcomes
        with store.transaction() as tx:
            assert tx.rate_read(record_id("trial-group-account:" + guard_user["id"]))[0] == 10
            assert tx.rate_read(record_id("trial-group-global-v2"))[0] == 10
        print("Group-code guard: successful checks are free; real PostgreSQL parallel failure budget is atomic.")
        print("Product Auth adapter: separate OAuth session, refresh, prior consent and restricted PostgreSQL row locking passed.")
        if config.get("serve_port"):
            serve_probe(config, provider, store)
    finally:
        provider.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Only synthetic test failures; never dump request/response or input data.
        from traceback import extract_tb
        frames = extract_tb(error.__traceback__)
        source = " > ".join(f"{Path(frame.filename).name}:{frame.lineno}" for frame in frames[-4:])
        diagnostic = getattr(getattr(error, "diag", None), "message_primary", "")
        print("Live adapter probe failed: " + type(error).__name__ + " at " + source
              + (": " + diagnostic if diagnostic else ""), file=sys.stderr)
        sys.exit(1)
