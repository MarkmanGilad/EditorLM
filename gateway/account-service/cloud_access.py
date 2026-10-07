"""Opt-in pilot access to Coder through the existing Supabase OIDC server.

No workspace credentials, provisioning API key, or project files enter this service.
This gates new OIDC authorizations; existing Coder sessions need separate revocation.
"""
from dataclasses import dataclass
import html
import json
import re
from urllib.parse import urlsplit, parse_qs
from uuid import UUID

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from auth_provider import AuthFault
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from cloud_preferences import AGENTS, read_preferences, validate_preferences, preferences_form, workspace_link

CLOUD_RETURN_COOKIE = "__Host-editorlm-cloud-return"


def cloud_user_allowed(user_id, email, allowed_users, allowed_emails=frozenset()):
    # Email comes only from BrowserSessions' provider-verified identity, never a form or metadata.
    return user_id in allowed_users or isinstance(email, str) and email.casefold() in allowed_emails


def cloud_return_response(request, user_id, allowed_users, *, email="", allowed_emails=frozenset()):
    target = "/account"
    if cloud_user_allowed(user_id, email, allowed_users, allowed_emails):
        target = "/cloud/workspaces"
        identity = request.cookies.get(CLOUD_RETURN_COOKIE, "")
        if re.fullmatch(r"[A-Za-z0-9_-]{16,256}", identity):
            target = "/oauth/consent?authorization_id=" + identity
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
    self_service: bool = False

    @property
    def callback(self):
        return self.origin + "/api/v2/users/oidc/callback"


def cloud_configuration(environment):
    if environment.get("EDITORLM_CLOUD_ENABLED", "false") != "true":
        return None
    origin = environment.get("EDITORLM_CLOUD_CODER_ORIGIN", "")
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password
            or parsed.port not in (None, 443) or parsed.path or parsed.query or parsed.fragment):
        raise ValueError("cloud_configuration_invalid")
    client = str(UUID(environment["EDITORLM_CLOUD_OAUTH_CLIENT_ID"]))
    values = json.loads(environment.get("EDITORLM_CLOUD_PILOT_USER_IDS", "[]"))
    emails = json.loads(environment.get("EDITORLM_CLOUD_ALLOWED_EMAILS", "[]"))
    if not isinstance(values, list) or not isinstance(emails, list) or not 1 <= len(values) + len(emails) <= 20:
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
    self_service = environment.get("EDITORLM_CLOUD_SELF_SERVICE_ENABLED", "false")
    if self_service not in {"true", "false"}:
        raise ValueError("cloud_configuration_invalid")
    return CloudConfiguration(origin, client, users, template, normalized_emails, self_service == "true")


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
    if configuration is None:
        return

    def context_for(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        if not cloud_user_allowed(context.user_id, getattr(context, "email", ""), configuration.users, configuration.emails):
            raise BrowserFault("request_not_allowed")
        if gateway is None or gateway.billing(context.access_token)["overview"]["status"] != "active":
            raise BrowserFault("request_not_allowed")
        return context

    def unavailable(error):
        if isinstance(error, BrowserFault) and error.code == "browser_sign_in_required":
            return page("Sign in to EditorLM", "Sign in, then return to this connection page.",
                        form='<a class="button" href="/sign-in">Sign in</a>', status=401)
        if isinstance(error, BrowserFault) and error.code == "request_not_allowed":
            return page("Cloud access unavailable", "Cloud access is not enabled for this account.",
                        form='<a class="button" href="/sign-in">Use another account</a>', status=403)
        return page("Cloud connection unavailable", "Open EditorLM Cloud again to retry.", status=503)

    @app.get("/cloud")
    def entry(request: Request):
        # Remembering a session does not skip the user's account choice.
        try:
            context = sessions.read(request.cookies.get(SESSION_COOKIE, ""))
        except BrowserFault as error:
            if error.code != "browser_sign_in_required":
                return unavailable(error)
            return page("Log in to EditorLM", "Choose how to continue.",
                        form='<nav class="cloud-actions"><a class="button" href="/sign-in">Log in</a>'
                             '<a class="button secondary" href="/register">Register</a></nav>')
        except AuthFault as error:
            return unavailable(error)
        he = getattr(context, "locale", "en") == "he"
        email = html.escape(context.email)
        form = ('<div class="remembered-account"><span class="account-avatar" aria-hidden="true">' + html.escape(context.email[:1].upper()) + '</span><div><span class="account-caption">' + ("חשבון שמור" if he else "Remembered account") + '</span><bdi>' + email + '</bdi></div></div>'
                '<nav class="cloud-actions">'
                '<a class="button" href="/cloud/workspaces">' + ("המשך עם החשבון הזה" if he else "Continue with this account") + '</a>'
                '<a class="button secondary" href="/sign-in">' + ("כניסה עם חשבון אחר" if he else "Use another account") + '</a></nav><p><a href="/register">' + ("הרשמה" if he else "Register") + '</a></p>')
        return page("כניסה ל־EditorLM" if he else "Log in to EditorLM",
                    "הדפדפן זוכר את החשבון הבא. אפשר להמשיך איתו או לבחור חשבון אחר." if he else
                    "This browser remembers the account below. Continue with it or sign in with another email.",
                    locale="he" if he else "en", form=form)

    @app.get("/cloud/workspaces")
    def cloud(request: Request):
        try:
            context = context_for(request)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)
        he = getattr(context, "locale", "en") == "he"
        text = lambda en, hebrew: hebrew if he else en
        create_action = ('<a class="button" href="/cloud/new">' + text("New workspace", "סביבה חדשה") + '</a>') if configuration.self_service else (
            '<span class="button secondary" aria-disabled="true">' + text("New workspace — coming soon", "סביבה חדשה — בקרוב") + '</span>')
        form = ('<p><bdi>' + html.escape(context.email) + '</bdi> · <a href="/sign-in">' + text("Use another account", "כניסה עם חשבון אחר") + '</a></p>'
                '<nav class="cloud-actions" aria-label="' + text("Workspaces", "סביבות עבודה") + '">'
                 + create_action + '<a class="button secondary" href="' + html.escape(configuration.origin + '/workspaces', quote=True) + '">' + text("My workspaces", "הסביבות שלי") + '</a></nav>'
                '<p><a href="/cloud/preferences">' + text("Workspace preferences", "העדפות לסביבות חדשות") + '</a> · '
                '<a href="/account">' + text("My account", "החשבון שלי") + '</a></p>')
        return page(text("Your workspace", "סביבת העבודה שלך"),
                    text("Open a workspace with your saved preferences." if configuration.self_service else "New workspace creation is not available yet. Existing workspaces are listed below.", "פתיחת סביבה עם ההעדפות השמורות שלך." if configuration.self_service else "יצירת סביבה חדשה עדיין אינה זמינה. הסביבות הקיימות מופיעות בהמשך."),
                    locale="he" if he else "en", form=form)

    @app.get("/cloud/new")
    def new_workspace(request: Request):
        try:
            context = context_for(request)
            if not configuration.self_service:
                return page("Workspace creation is not available yet", "Your administrator is completing workspace setup.",
                            form='<a class="button" href="/cloud/workspaces">Back to EditorLM</a>', status=503)
            return RedirectResponse(workspace_link(configuration, read_preferences(provider, context)), 303)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)

    @app.get("/cloud/preferences")
    def preferences(request: Request):
        try:
            context = context_for(request)
            locale = getattr(context, "locale", "en")
            return page("העדפות לסביבות חדשות" if locale == "he" else "Workspace preferences",
                        "אפשר לשנות בהמשך. סביבות קיימות שומרות על ההגדרות שלהן." if locale == "he" else "You can change these later. Existing workspaces keep their settings.",
                        locale=locale, form=preferences_form(read_preferences(provider, context), context.csrf, locale))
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
                return RedirectResponse(redirect, 303)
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
                return RedirectResponse(redirect, 303)
            result = await run_in_threadpool(provider.oauth_authorization_decision,
                                            context.access_token, identity, fields["decision"])
            return RedirectResponse(checked_redirect(result.get("redirect_url"), configuration), 303)
        except (BrowserFault, AuthFault, AccountFault) as error:
            return unavailable(error)
