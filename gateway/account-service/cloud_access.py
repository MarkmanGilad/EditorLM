"""Cloud access for authenticated active accounts through the existing Supabase OIDC server.

No workspace credentials, provisioning API key, or project files enter this service.
This gates new OIDC authorizations; existing Coder sessions need separate revocation.
"""
from dataclasses import dataclass, field
import html
import json
import logging
import re
import time
from urllib.parse import urlsplit, parse_qs, urlencode
from uuid import UUID

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, JSONResponse, Response
from cloud_account_bridge import CloudAccountBridge
from cloud_workspace_client import prepare_workspace
from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN, NEW_WORKSPACE_DOMAIN

from account_gateway import AccountFault
from auth_provider import AuthFault
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from cloud_preferences import AGENTS, read_preferences, validate_preferences, preferences_form
from cloud_signout import register_cloud_signout
from cloud_onboarding import has_approval, approve, consent_fields, approved_starter

CLOUD_RETURN_COOKIE = "__Host-editorlm-cloud-return"


def cloud_return_response(request, *, cloud_enabled=False):
    # The original OAuth authorization can expire while the user reads the
    # email code. Start a fresh workspace/OIDC entry after sign-in instead.
    target = "/cloud/workspaces" if cloud_enabled else "/account"
    response = RedirectResponse(target, 303)
    response.delete_cookie(CLOUD_RETURN_COOKIE, path="/", secure=True, httponly=True, samesite="lax")
    return response


@dataclass(frozen=True)
class CloudConfiguration:
    origin: str
    client_id: str
    users: frozenset[str]
    template: str = "editorlm"
    emails: frozenset[str] = frozenset()
    editors: dict[str, str] = field(default_factory=dict)

    bridge_keys: dict[str, str] = field(default_factory=dict)
    automatic_workspaces: bool = False
    deployment: AccountDeployment | None = None

    @property
    def callback(self):
        return self.origin + "/api/v2/users/oidc/callback"

    def admits(self, context):
        if self.deployment is None or self.deployment.ledger_unit != "microcredits":
            return True
        return context.user_id in self.users or context.email.casefold() in self.emails


def cloud_configuration(environment, *, deployment=None):
    if deployment is not None and not isinstance(deployment, AccountDeployment):
        raise ValueError("account_deployment_invalid")
    if environment.get("EDITORLM_CLOUD_ENABLED", "false") != "true":
        return None
    credits = deployment is not None and deployment.ledger_unit == "microcredits"
    expected_origin = NEW_CLOUD_ORIGIN if credits else "https://cloud.editorlm.com"
    workspace_domain = NEW_WORKSPACE_DOMAIN if credits else "workspaces.editorlm.com"
    origin = environment.get("EDITORLM_CLOUD_CODER_ORIGIN", "")
    if credits and origin != expected_origin:
        raise ValueError("cloud_configuration_invalid")
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.port not in (None, 443) or parsed.path or parsed.query or parsed.fragment):
        raise ValueError("cloud_configuration_invalid")
    client = str(UUID(environment["EDITORLM_CLOUD_OAUTH_CLIENT_ID"]))
    values = json.loads(environment.get("EDITORLM_CLOUD_PILOT_USER_IDS", "[]"))
    emails = json.loads(environment.get("EDITORLM_CLOUD_ALLOWED_EMAILS", "[]"))
    if not isinstance(values, list) or not isinstance(emails, list) or not 0 <= len(values) + len(emails) <= 50:
        raise ValueError("cloud_pilot_users_invalid")
    if any(not isinstance(value, str) or len(value) > 254 or not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", value) for value in emails):
        raise ValueError("cloud_allowed_emails_invalid")
    normalized_emails = frozenset(value.casefold() for value in emails)
    if len(normalized_emails) != len(emails):
        raise ValueError("cloud_allowed_emails_invalid")
    users = frozenset(str(UUID(value)) for value in values)
    if len(users) != len(values):
        raise ValueError("cloud_pilot_users_invalid")
    template = environment.get("EDITORLM_CLOUD_TEMPLATE", "editorlm")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", template):
        raise ValueError("cloud_configuration_invalid")
    editors = json.loads(environment.get("EDITORLM_CLOUD_USER_EDITORS", "{}"))
    if not isinstance(editors, dict) or len(editors) > 50:
        raise ValueError("cloud_editors_invalid")
    for user, url in editors.items():
        if str(UUID(user)) != user or not isinstance(url, str):
            raise ValueError("cloud_editors_invalid")
        parsed_editor = urlsplit(url)
        if (parsed_editor.scheme != "https" or parsed_editor.username or parsed_editor.password
                or parsed_editor.port not in (None, 443) or parsed_editor.path not in ("", "/")
                or parsed_editor.query or parsed_editor.fragment
                or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}\." + re.escape(workspace_domain), parsed_editor.hostname or "")):
            raise ValueError("cloud_editors_invalid")
    keys = json.loads(environment.get("EDITORLM_CLOUD_BRIDGE_KEY_HASHES", "{}"))
    if (not isinstance(keys, dict) or len(keys) > 50
            or any(user not in editors or not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest)
                   for user, digest in keys.items()) or len(set(keys.values())) != len(keys)):
        raise ValueError("cloud_bridge_keys_invalid")
    automatic = environment.get("EDITORLM_CLOUD_AUTOMATIC_WORKSPACES", "false")
    if automatic not in {"true", "false"} or automatic == "true" and origin != expected_origin:
        raise ValueError("cloud_configuration_invalid")
    return CloudConfiguration(origin, client, users, template, normalized_emails, editors, keys, automatic == "true", deployment)



def authorization_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", value):
        raise AuthFault("authentication_response_invalid")
    return value


def checked_redirect(value, configuration):
    if not isinstance(value, str) or len(value) > 4096:
        raise AuthFault("authentication_response_invalid")
    parts = urlsplit(value)
    fields = parse_qs(parts.query, keep_blank_values=True)
    valid = ({"code", "state"}, {"error", "state"}, {"error", "error_description", "state"})
    if (parts.scheme + "://" + parts.netloc + parts.path != configuration.callback or parts.fragment
            or set(fields) not in valid or any(len(v) != 1 or not 1 <= len(v[0]) <= 1024 for v in fields.values())):
        raise AuthFault("authentication_response_invalid")
    return value


def checked_details(details, configuration, user_id):
    if not isinstance(details, dict):
        raise AuthFault("authentication_response_invalid")
    if "redirect_url" in details:
        # Supabase's already-consented response has only the registered callback.
        return checked_redirect(details["redirect_url"], configuration)
    if (not isinstance(details.get("client"), dict) or not isinstance(details.get("user"), dict)
            or details["client"].get("id") != configuration.client_id
            or details.get("redirect_uri") != configuration.callback
            or details["user"].get("id") != user_id
            or not isinstance(details.get("scope"), str)
            or sorted(details["scope"].split()) != ["email", "openid", "profile"]):
        raise AuthFault("authentication_response_invalid")
    return None


def register_cloud_routes(app, sessions, provider, gateway, origin, page, configuration):
    register_cloud_signout(app, sessions, origin, page)
    if configuration is None:
        return
    direct_entry = configuration.deployment is not None and configuration.deployment.name == "credits-new-azure"

    def cloud_session(cookie):
        context = sessions.read(cookie)
        if getattr(context, "needs_cloud_sign_in", False):
            raise BrowserFault("browser_sign_in_required")
        if not configuration.admits(context):
            raise BrowserFault("cloud_invitation_required")
        return context

    def context_for_cookie(cookie):
        context = cloud_session(cookie)
        if gateway is None or gateway.billing(context.access_token)["overview"]["status"] != "active":
            raise BrowserFault("request_not_allowed")
        from desktop_policy import unified_trial
        if unified_trial():
            from cloud_availability import availability
            if not availability(gateway, context.access_token)['enabled']:
                raise BrowserFault('cloud_service_disabled')
        return context

    def context_for(request):
        return context_for_cookie(request.cookies.get(SESSION_COOKIE, ""))

    from cloud_storage_routes import register_storage_status_route
    register_storage_status_route(app,context_for,configuration,page)
    from cloud_billing_routes import register_billing_status_route
    register_billing_status_route(app,context_for,configuration,page,gateway,sessions=sessions,origin=origin)

    bridge = CloudAccountBridge(sessions, provider, context_for_cookie, configuration.bridge_keys)

    @app.post("/api/cloud/account/redeem")
    def redeem_cloud_account(request: Request):
        try:
            # This endpoint is for the extension host, never browser JavaScript.
            authorization = request.headers.get("authorization", "")
            if request.headers.get("origin") is not None or not authorization.startswith("Bearer "):
                raise BrowserFault("request_not_allowed")
            session = bridge.redeem(authorization[7:])
            if session is None:
                return JSONResponse({"status": "pending"}, 202)
            return JSONResponse({"accessToken": session.access_token, "refreshToken": session.refresh_token,
                "expiresIn": session.expires_in, "userId": session.user_id, "refreshKind": "account-oauth",
                **({"starterSetup": approved_starter(sessions, session, configuration)} if direct_entry else {}),
                "usageConsent": {"schemaVersion": 3, "localToolsAccepted": True, "editorLmTokenCostsAccepted": True}
                    if has_approval(sessions, session, configuration) else None})
        except (BrowserFault, AuthFault, AccountFault):
            return JSONResponse({"error": "cloud_account_connection_unavailable"}, 403)

    def unavailable(error, request=None, locale="en"):
        if getattr(error, 'code', None) == 'cloud_invitation_required':
            return page('Cloud access requires an invitation',
                        'Your verified email must be approved for a cloud workspace. You can use EditorLM Desktop with the same account.',
                        status=403, form='<a class="button" href="/download">Continue on desktop</a>')
        if getattr(error, 'code', None) == 'cloud_service_disabled':
            return page('העבודה בענן אינה זמינה' if locale == 'he' else 'Cloud work is unavailable',
                'אפשר להמשיך במחשב עם אותו חשבון.' if locale == 'he' else 'Continue on your computer with the same account.',
                locale=locale, status=503, form='<a class="button" href="/download">' +
                ('הורדה למחשב' if locale == 'he' else 'Download for desktop') + '</a>')
        # Only known fixed codes may enter logs; never exception messages,
        # provider payloads, cookies, access tokens or account identifiers.
        safe_codes = {"account_service_unavailable", "account_rate_limited", "account_response_invalid",
                      "account_configuration_invalid", "authentication_unavailable", "authentication_rate_limited",
                      "authentication_response_invalid", "request_not_allowed", "browser_sign_in_required", "workspace_start_denied", "workspace_start_failed"}
        code = getattr(error, "code", None)
        origins = {"cloud_access.py", "cloud_workspace_client.py", "cloud_account_bridge.py",
                   "cloud_onboarding.py", "account_gateway.py", "auth_provider.py", "browser_sessions.py"}
        origin = "unknown"
        trace = error.__traceback__
        while trace is not None:
            name = trace.tb_frame.f_code.co_filename.replace("\\", "/").rsplit("/", 1)[-1]
            if name in origins:
                origin = name + ":" + str(trace.tb_lineno)
            trace = trace.tb_next
        logging.getLogger(__name__).warning("Cloud connection failed: %s at %s",
            code if code in safe_codes else "unclassified", origin)
        # Retry only temporary provider/network failures. Each GET rechecks the
        # verified account and active access; no cached editor bypass is allowed.
        transient = (isinstance(error, (BrowserFault, AccountFault)) and error.code in
                     {"account_service_unavailable", "account_rate_limited"}
                     or isinstance(error, AuthFault) and error.code in
                     {"authentication_unavailable", "authentication_rate_limited"})
        if request is not None and transient:
            logging.getLogger(__name__).warning("Cloud connection temporarily unavailable: %s", error.code)
            values = request.query_params.getlist("connection_retry")
            attempt = int(values[0]) if len(values) == 1 and values[0] in {"0", "1", "2", "3"} else (0 if not values else 3)
            target = "/cloud" if request.url.path == "/cloud" else "/cloud/workspaces"
            owner_values = request.query_params.getlist('owner')
            retry_query = [('connection_retry', str(attempt + 1)), *[('owner', v) for v in owner_values]]
            retry_query.extend(('preparation_started', v) for v in request.query_params.getlist('preparation_started'))
            manual_target = target + ('?' + urlencode([('owner', v) for v in owner_values]) if owner_values else '')
            if attempt < 3:
                if direct_entry and request.headers.get("accept") == "application/json":
                    return JSONResponse({"delay": 5, "next": target + "?" + urlencode(retry_query)})
                response = page("Connecting to EditorLM", "The connection is taking longer than expected. We will retry automatically.",
                    form='<p><a class="button" href="' + html.escape(manual_target, quote=True) + '">Retry now</a></p><p><a href="/sign-in">Use another account</a></p>')
                response.headers["Refresh"] = "5; url=" + target + "?" + urlencode(retry_query)
                return response
        if isinstance(error, AccountFault) and error.code == "workspace_start_failed":
            he = locale == "he"
            return page("לא ניתן להשלים את הכנת העורך" if he else "Could not prepare your editor",
                "ההכנה נעצרה עקב תקלה בשירות. ההמתנה האוטומטית הופסקה. אפשר לנסות שוב מאוחר יותר."
                if he else "Setup stopped because a required service could not complete preparation. Automatic waiting has stopped. Please try again later.",
                form='<p><a class="button" href="/cloud/workspaces">' + ("ניסיון נוסף" if he else "Try again") + '</a></p>',
                locale=locale, status=503)
        if isinstance(error, AccountFault) and error.code == "workspace_start_denied":
            he = locale == "he"
            return page("לא ניתן להפעיל את העורך" if he else "Cannot start your editor",
                "הפעלת העורך נדחתה. יש לוודא שקיימת יתרת קרדיטים פנויה מספקת לשריון זמן מכונה ותוכנית ענן פעילה, ואז לנסות שוב." if he else
                "Starting the editor was refused. Check that you have enough available credits to reserve machine time and an active cloud plan, then try again.",
                form='<p><a class="button" href="/account">' + ("בדיקת החשבון והיתרה" if he else "Check account and balance")
                + '</a></p><p><a href="/cloud/workspaces">' + ("ניסיון נוסף" if he else "Try again") + '</a></p>',
                locale=locale, status=402)
        if isinstance(error, (BrowserFault, AccountFault)) and error.code == "request_not_allowed":
            return page("Cloud access unavailable", "Cloud access is not enabled for this account.",
                        form='<a class="button" href="/sign-in">Use another account</a>', status=403)
        if isinstance(error, BrowserFault) and error.code == "browser_sign_in_required":
            return page("Sign in to EditorLM", "Sign in, then return to this connection page.",
                        form='<a class="button" href="/sign-in">Sign in</a>', status=401)
        return page("Cloud connection unavailable", "The connection could not be completed. Please try again.",
                    form='<p><a class="button" href="/cloud/workspaces">Try again</a></p><p><a href="/sign-in">Use another account</a></p>', status=503)

    def navigate(target, locale="en"):
        # End a form's redirect chain at a same-origin document. Chromium applies
        # form-action to redirects too; a new top-level GET is not a form submit.
        he = locale == "he"
        if direct_entry:
            # Commit a same-origin document to end any form-action redirect chain.
            # The ready path needs no interstitial card or second user action.
            title = "פותחים את הפרויקט" if he else "Opening your project"
            return Response('<!doctype html><html lang="' + ("he" if he else "en")
                + '"><meta charset="utf-8"><title>' + title + '</title>'
                + '<a id="cloud-continue" hidden href="' + html.escape(target, quote=True)
                + '"></a><script src="/assets/cloud-navigation.js"></script><noscript>'
                + '<a href="' + html.escape(target, quote=True) + '">' + title + '</a></noscript></html>',
                media_type="text/html")
        return page("פותחים את EditorLM" if he else "Opening EditorLM",
                    "יש להמתין. העורך ייפתח אוטומטית כשהסביבה תהיה מוכנה." if he else
                    "Please wait. Your editor will open automatically when the environment is ready.", locale=locale,
                    # Keep the navigation target for the existing script, but do
                    # not offer a second request while the handoff is in progress.
                    form='<a id="cloud-continue" href="' + html.escape(target, quote=True) + '" hidden></a>'
                         + '<div class="cloud-preparation" role="status"><span class="cloud-spinner" aria-hidden="true"></span><span>'
                         + ("ממתינים לפתיחת העורך…" if he else "Waiting for your editor to open…")
                         + '</span></div><noscript><p>'
                         + ("יש לאפשר JavaScript בדפדפן כדי לפתוח את העורך אוטומטית." if he else
                            "Enable JavaScript in your browser to open the editor automatically.")
                         + '</p></noscript><script src="/assets/cloud-navigation.js" defer></script>')

    @app.get("/assets/cloud-navigation.js")
    def navigation_script():
        return Response("const target = document.getElementById('cloud-continue'); if (target) location.replace(target.href);",
                        media_type="application/javascript")

    @app.get("/assets/cloud-project-wait.js")
    def project_wait_script():
        return Response("""
const wait = document.getElementById('project-wait');
let next = wait.dataset.next;
let networkFailures = 0;
async function check() {
  let response;
  try {
    response = await fetch(next, {
      headers: {Accept: 'application/json'}, mode: 'same-origin', cache: 'no-store',
      signal: AbortSignal.timeout(90000)
    });
  } catch {
    if (++networkFailures <= 2) { setTimeout(check, 2000); return; }
    wait.hidden = true;
    document.getElementById('project-retry').hidden = false;
    return;
  }
  networkFailures = 0;
  try {
    if (!response.ok) {
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const title = page.querySelector('h1');
      const message = page.querySelector('.lead');
      if (!title || !message) throw Error();
      document.querySelector('h1').textContent = title.textContent;
      const retry = document.getElementById('project-retry');
      retry.replaceChildren(message.textContent);
      for (const link of page.querySelectorAll('main a[href^="/"]')) {
        const url = new URL(link.getAttribute('href'), location.origin);
        if (url.origin !== location.origin) continue;
        const action = document.createElement('a');
        action.href = url.href;
        action.textContent = link.textContent;
        retry.append(' ', action);
      }
      wait.hidden = true;
      retry.hidden = false;
      return;
    }
    if (!response.headers.get('content-type')?.startsWith('application/json')) {
      location.replace(next);
      return;
    }
    const state = await response.json();
    if (state.open) location.replace(state.open);
    else {
      if (state.next) next = state.next;
      else next = wait.dataset.next;
      setTimeout(check, state.delay * 1000);
    }
  } catch {
    wait.hidden = true;
    document.getElementById('project-retry').hidden = false;
  }
}
setTimeout(check, Number(wait.dataset.delay) * 1000);
""", media_type="application/javascript")

    @app.get("/cloud")
    def entry(request: Request):
        try:
            context = cloud_session(request.cookies.get(SESSION_COOKIE, ""))
        except BrowserFault as error:
            if error.code != "browser_sign_in_required":
                return unavailable(error, request)
            return RedirectResponse("/sign-in", 303)
        except AuthFault as error:
            return unavailable(error, request)
        he = context.locale == "he"
        from desktop_policy import unified_trial
        if unified_trial():
            from cloud_availability import work_choices, availability
            try:
                cloud_open = availability(gateway, context.access_token)['enabled']
            except AccountFault:
                cloud_open = False
            if not cloud_open:
                return page('עבודה בענן אינה זמינה' if he else 'Cloud work is unavailable',
                    'אפשר להמשיך לעבוד במחשב עם אותו חשבון.' if he else 'Continue on your computer with the same account.',
                    locale=context.locale, form=work_choices(gateway, context), status=503)
        continue_url = "/cloud/workspaces"
        if direct_entry:
            owners = request.query_params.getlist("owner")
            if owners and owners != [context.user_id]:
                return page("Choose the account for this editor", "This editor belongs to a different account. Sign in with its account to continue.",
                            form='<a class="button" href="/sign-in">Use another account</a>', status=403)
            continue_url += "?" + urlencode({"owner": context.user_id})
        return page("ברוכים הבאים ל־EditorLM" if he else "Welcome to EditorLM",
                    "בחר את החשבון להמשך העבודה." if he else "Choose the account to continue with.",
                    locale=context.locale,
                    form='<p><bdi>' + html.escape(context.email) + '</bdi></p>'
                    + '<p><a class="button" href="' + html.escape(continue_url, quote=True) + '">'
                    + ("המשך עם החשבון הזה" if he else "Continue with this account") + '</a></p>'
                    + '<p><a href="/sign-in?locale=' + ("he" if he else "en") + '">'
                    + ("כניסה עם חשבון אחר" if he else "Use another account") + '</a></p>')

    @app.get("/cloud/workspaces")
    @app.get("/cloud/open")
    def open_editor(request: Request):
        context = None
        try:
            context = context_for(request)
            owners = request.query_params.getlist('owner')
            if owners and (len(owners) != 1 or owners[0] != context.user_id):
                return page("Choose the account for this editor", "This editor belongs to a different account. Sign in with its account to continue.",
                            form='<a class="button" href="/sign-in">Use another account</a>', status=403)
            if not has_approval(sessions, context, configuration):
                he = context.locale == "he"
                return page("הפעלת הסביבה" if he else "Activate your environment", context.email, locale=context.locale,
                    form='<form method="post" action="/cloud/activate"><input type="hidden" name="csrf" value="'
                    + html.escape(context.csrf, quote=True) + '">' + consent_fields(he, starter=direct_entry)
                    + '<button>' + ("אישור והפעלת הסביבה" if he else "Accept and activate environment") + '</button></form>'
                    + '<p><a href="/sign-in?locale=' + ("he" if he else "en") + '">'
                    + ("כניסה עם חשבון אחר" if he else "Use another account") + '</a></p>')
            # This timestamp bounds browser polling only; it grants no access
            # and is never used for billing or machine authorization.
            started_values = request.query_params.getlist('preparation_started')
            now = int(time.time())
            started = now if not started_values else (
                int(started_values[0]) if len(started_values) == 1
                and re.fullmatch(r'[0-9]{1,12}', started_values[0]) else -1)
            if configuration.automatic_workspaces and not 0 <= now - started < 600:
                he = context.locale == 'he'
                return page('הכנת העורך לא הושלמה בזמן' if he else 'Editor preparation timed out',
                    'ההמתנה האוטומטית הופסקה לאחר עשר דקות. אפשר לנסות שוב.' if he else
                    'Automatic waiting stops after ten minutes. You can try again.',
                    locale=context.locale, status=504,
                    form='<p><a class="button" href="/cloud/workspaces">'
                    + ('ניסיון נוסף' if he else 'Try again') + '</a></p>')
            url = configuration.editors.get(context.user_id)
            waiting_for_capacity = False
            if configuration.automatic_workspaces:
                options = {"deployment": configuration.deployment} if configuration.deployment is not None else {}
                workspace = prepare_workspace(context.access_token, context.user_id, **options)
                configuration.bridge_keys[context.user_id] = workspace["bridgeKeyHash"]
                url = workspace.get("url") if workspace["status"] == "ready" else None
                waiting_for_capacity = workspace.get('reason') == 'capacity'
                if url:
                    configuration.editors[context.user_id] = url
            if url:
                bridge.prepare(context, request.cookies.get(SESSION_COOKIE, ""))
                # Re-establish Coder identity through the verified EditorLM session.
                # A stale Coder/app cookie may belong to a different account.
                destination = "/api/v2/applications/auth-redirect?" + urlencode({"redirect_uri": url})
                target = configuration.callback + "?" + urlencode({"redirect": destination})
                if direct_entry and request.headers.get("accept") == "application/json":
                    return JSONResponse({"open": target})
                return navigate(target, context.locale)
            # Provisioning is operator-managed for now. Never claim a machine
            # exists or expose another account's editor while it is being prepared.
            he = getattr(context, "locale", "en") == "he"
            query = [('preparation_started', str(started)), *[('owner', v) for v in owners]]
            if direct_entry and configuration.automatic_workspaces:
                # Bind this browser's polling chain to the account which initiated it.
                if not owners:
                    query.append(('owner', context.user_id))
                # Each controller step starts on a status check; keep the gaps short.
                delay = 15 if waiting_for_capacity else 3
                if request.headers.get("accept") == "application/json":
                    return JSONResponse({"delay": delay})
                next_url = html.escape("/cloud/workspaces?" + urlencode(query), quote=True)
                retry_url = html.escape("/cloud/workspaces?" + urlencode([("owner", context.user_id)]), quote=True)
                retry = '<a href="' + retry_url + '">' + ("ניסיון נוסף" if he else "Try again") + '</a>'
                return page("פותחים את הפרויקט שלך…" if he else "Opening your project…", "", locale=context.locale,
                    form=f'<div id="project-wait" role="status" data-next="{next_url}" data-delay="{delay}">'
                         + '<div class="cloud-preparation"><span class="cloud-spinner" aria-hidden="true"></span><span>'
                         + ("בכניסה הראשונה או אחרי הפסקה ממושכת, פתיחת הפרויקט עשויה לקחת כמה דקות." if he else
                            "Opening your project may take a few minutes on your first visit or after a long break.")
                         + '</span></div></div>'
                         + '<p id="project-retry" hidden>' + ("החיבור נקטע. " if he else "Connection interrupted. ") + retry + '</p>'
                         + '<noscript><a href="' + next_url + '">' + ("בדיקת מצב" if he else "Check status")
                         + '</a></noscript><script src="/assets/cloud-project-wait.js" defer></script>')
            title = ("מכינים את העורך שלך" if he else "Preparing your editor") if configuration.automatic_workspaces else ("EditorLM עדיין אינו מוכן" if he else "EditorLM is not ready yet")
            message = ("כל הסביבות הפעילות בשימוש כרגע. העורך שלך ייפתח אוטומטית כשיתפנה מקום." if he else
                       "All active environments are currently in use. Your editor will open automatically when capacity becomes available.") if waiting_for_capacity else (
                       "העורך ייפתח אוטומטית לאחר השלמת ההכנה." if he else
                       "Your editor will open automatically once setup is complete.")
            progress = ""
            if configuration.automatic_workspaces:
                timing = ""
                if not waiting_for_capacity:
                    timing = '<p class="cloud-startup-note">' + (
                        "הפעלה ראשונה, או חזרה לאחר הפסקה ארוכה בשימוש, עשויות להימשך כמה דקות." if he else
                        "First-time setup, or starting again after a long period of inactivity, can take a few minutes.") + '</p>'
                activity = ("ממתינים לסביבה פנויה…" if he else "Waiting for an available environment…") if waiting_for_capacity else (
                    "מכינים את הסביבה ברקע…" if he else "Preparing your environment in the background…")
                progress = timing + ('<div class="cloud-preparation" role="status">'
                            '<span class="cloud-spinner" aria-hidden="true"></span><span>' + activity + '</span></div>')
            response = page(title, message, locale="he" if he else "en",
                            form=progress + '<p><bdi>' + html.escape(context.email) + '</bdi></p><p><a href="/sign-in">' +
                            ("כניסה עם חשבון אחר" if he else "Use another account") + '</a></p>')
            response.headers["Refresh"] = ("15; url=/cloud/workspaces?" + urlencode(query)) if configuration.automatic_workspaces else "15"
            return response
        except (BrowserFault, AuthFault, AccountFault) as error:
            if direct_entry and isinstance(error, BrowserFault) and error.code == "browser_sign_in_required":
                return RedirectResponse("/sign-in", 303)
            return unavailable(error, request, locale=getattr(context, "locale", "en"))

    @app.get("/cloud/new")
    def legacy_new_workspace(request: Request):
        # Each account has one environment. Old bookmarks never provision another.
        return open_editor(request)

    @app.get("/cloud/preferences")
    def preferences(request: Request):
        try:
            context = context_for(request)
            locale = getattr(context, "locale", "en")
            return page("העדפות לסביבות חדשות" if locale == "he" else "Preferences",
                        "אפשר לשנות בהמשך. סביבות קיימות שומרות על ההגדרות שלהן." if locale == "he" else "Choose your preferences. Changes will be used when your environment is prepared.",
                        locale=locale, form=preferences_form(read_preferences(provider, context, default_locale="en" if direct_entry else locale), context.csrf, locale))
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)

    @app.post("/cloud/preferences")
    async def save_preferences(request: Request):
        try:
            optional = set(AGENTS) | {"medical"}
            fields = await form_fields(request, origin, {"csrf", "language"}, optional=optional)
            context = await run_in_threadpool(context_for, request)
            if not sessions.csrf_matches(context, fields["csrf"]) or any(fields[key] != "on" for key in optional & fields.keys()):
                raise BrowserFault("request_not_allowed")
            preferences = validate_preferences({"version": 1, "language": fields["language"],
                "agents": [agent for agent in AGENTS if agent in fields], "medical": "medical" in fields})
            await run_in_threadpool(provider.save_workspace_preferences, context.access_token, context.user_id, preferences)
            return RedirectResponse("/cloud/workspaces", 303)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)

    @app.post("/cloud/activate")
    async def activate_environment(request: Request):
        try:
            fields = await form_fields(request, origin, {"csrf", "tools_consent", "costs_consent"},
                                       optional={"starter"} if direct_entry else set())
            context = await run_in_threadpool(context_for, request)
            await run_in_threadpool(approve, sessions, context, configuration, fields["csrf"], fields["tools_consent"], fields["costs_consent"], fields.get("starter"))
            return RedirectResponse("/cloud/workspaces", 303)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)

    @app.get("/oauth/consent")
    def consent(request: Request):
        try:
            if set(request.query_params) != {"authorization_id"} or len(request.query_params.getlist("authorization_id")) != 1:
                raise AuthFault("authentication_response_invalid")
            identity = authorization_id(request.query_params["authorization_id"])
            try:
                context = context_for(request)
            except BrowserFault as error:
                if error.code != "browser_sign_in_required":
                    raise
                response = RedirectResponse("/sign-in", 303)
                response.set_cookie(CLOUD_RETURN_COOKIE, identity, max_age=900,
                                    secure=True, httponly=True, samesite="lax", path="/")
                return response
            details = provider.oauth_authorization_details(context.access_token, identity)
            redirect = checked_details(details, configuration, context.user_id)
            if redirect:
                return navigate(redirect, context.locale)
            if has_approval(sessions, context, configuration):
                result = provider.oauth_authorization_decision(context.access_token, identity, "approve")
                return navigate(checked_redirect(result.get("redirect_url"), configuration), context.locale)
            form = ('<form method="post" action="/oauth/consent">'
                    f'<input type="hidden" name="csrf" value="{html.escape(context.csrf, quote=True)}">'
                    f'<input type="hidden" name="authorization_id" value="{identity}">'
                    '<button name="decision" value="approve">Connect EditorLM Cloud</button>'
                    '<button name="decision" value="deny">Cancel</button></form>')
            return page("Connect EditorLM Cloud", "Share your account identifier, verified email and profile with EditorLM Cloud. "
                        "Your documents and agent credentials are not included in this sign-in.", form=form)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)

    @app.post("/oauth/consent")
    async def decide(request: Request):
        try:
            fields = await form_fields(request, origin, {"csrf", "authorization_id", "decision"})
            context = await run_in_threadpool(context_for, request)
            if not sessions.csrf_matches(context, fields["csrf"]) or fields["decision"] not in {"approve", "deny"}:
                raise BrowserFault("request_not_allowed")
            identity = authorization_id(fields["authorization_id"])
            details = await run_in_threadpool(provider.oauth_authorization_details, context.access_token, identity)
            redirect = checked_details(details, configuration, context.user_id)
            if redirect:
                if fields["decision"] == "deny":
                    return page("Connection cancelled", "No new authorization was approved.")
                return navigate(redirect, context.locale)
            result = await run_in_threadpool(provider.oauth_authorization_decision,
                                            context.access_token, identity, fields["decision"])
            return navigate(checked_redirect(result.get("redirect_url"), configuration), context.locale)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)
