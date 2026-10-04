"""Production entry point. Run uvicorn with --no-access-log; URLs carry codes."""
import base64
import json
import os
from psycopg.conninfo import conninfo_to_dict

from auth_provider import AuthProvider
from account_gateway import AccountGateway
from email_signin import EmailSignIn
from flow_store import FlowStore
from secret_records import RecordCipher
from web_app import create_app
from trial_service import TrialService
from website_configuration import website_configuration
from support_reports import GitHubIssues, SupportService
from support_store import DownloadCounter, SupportStore


def support_delivery(environ):
    # Optional: without both settings, reports stay in the administrator list.
    # Invalid delivery settings must not stop sign-in and account pages.
    try:
        return GitHubIssues.from_environment(environ)
    except ValueError:
        return None


def configured_app():
    try:
        keys = json.loads(os.environ["EDITORLM_ACCOUNT_ENCRYPTION_KEYS"])
        cipher = RecordCipher(os.environ["EDITORLM_ACCOUNT_ACTIVE_KEY"],
                              {key: base64.b64decode(value, validate=True) for key, value in keys.items()})
        rate_key = base64.b64decode(os.environ["EDITORLM_ACCOUNT_RATE_KEY"], validate=True)
        provider = AuthProvider(os.environ["SUPABASE_URL"].rstrip("/") + "/auth/v1",
                                os.environ["SUPABASE_PUBLISHABLE_KEY"], "https://app.editorlm.com",
                                os.environ["EDITORLM_ACCOUNT_OAUTH_CLIENT_ID"], os.environ["EDITORLM_ACCOUNT_OAUTH_CLIENT_SECRET"])
        database_url = os.environ["EDITORLM_ACCOUNT_DATABASE_URL"]
        if conninfo_to_dict(database_url).get("sslmode") not in {"require", "verify-full"}:
            raise ValueError("database_tls_required")
        store = FlowStore(database_url, cipher)
        gateway = AccountGateway(os.environ["SUPABASE_URL"].rstrip("/") + "/rest/v1", os.environ["SUPABASE_PUBLISHABLE_KEY"])
        identity, website_options = website_configuration(os.environ)
        support = SupportService(SupportStore(store), rate_key, github=support_delivery(os.environ))
        return create_app(EmailSignIn(store, provider, rate_key), "https://app.editorlm.com", gateway,
                          trials=TrialService(store, provider, identity, rate_key=rate_key), website_options=website_options,
                          support=support, downloads=DownloadCounter(store))
    except Exception:
        raise RuntimeError("account_service_configuration_invalid") from None


app = configured_app()
