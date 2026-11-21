"""Narrow Supabase Auth adapter. No Auth-admin key and no generic HTTP proxy."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
from dataclasses import dataclass, field
from urllib.parse import parse_qs, quote_plus, urlencode, urlsplit
from uuid import UUID

import httpx
from totp_qr import pack_qr
from account_deployment import AccountDeployment


class AuthFault(Exception):
    """A fixed public code; never retain provider bodies, URLs or credentials."""

    def __init__(self, code: str = "authentication_unavailable"):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class AuthSession:
    access_token: str = field(repr=False)
    refresh_token: str = field(repr=False)
    expires_in: int
    user_id: str


def pkce_challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).decode().rstrip("=")


def _token(value: object) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 16384 or re.search(r"[\s\x00-\x1f]", value):
        raise AuthFault("authentication_response_invalid")
    return value


def validate_publishable_key(key: str) -> None:
    if not isinstance(key, str):
        raise AuthFault("authentication_configuration_invalid")
    if key.startswith("sb_publishable_"):
        return
    try:
        payload = key.split(".")[1]
        if json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["role"] != "anon":
            raise ValueError()
    except (ValueError, IndexError, KeyError, TypeError):
        raise AuthFault("authentication_configuration_invalid") from None


class AuthProvider:
    def __init__(self, auth_url: str, publishable_key: str, web_origin: str,
                 oauth_client_id: str, oauth_client_secret: str, *,
                 transport: httpx.BaseTransport | None = None, local_test: bool = False,
                 deployment: AccountDeployment | None = None):
        auth = urlsplit(auth_url)
        web = urlsplit(web_origin)
        if deployment is not None:
            valid_origins = (isinstance(deployment, AccountDeployment) and not local_test
                             and auth_url == deployment.supabase_origin + "/auth/v1" and web_origin == deployment.web_origin)
        elif local_test:
            valid_origins = all(url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1"}
                                for url in (auth, web))
        else:
            valid_origins = auth_url == "https://kggaqypblwbpttlovtns.supabase.co/auth/v1" and web_origin == "https://app.editorlm.com"
        if not valid_origins or any(url.username or url.password or url.query or url.fragment for url in (auth, web)):
            raise AuthFault("authentication_configuration_invalid")
        if web.path not in {"", "/"}:
            raise AuthFault("authentication_configuration_invalid")
        self.auth_url = auth_url.rstrip("/")
        self.web_origin = web_origin.rstrip("/")
        # Do not silently accept an Auth-admin/service-role credential under a
        # misleading environment-variable name, even though it stays server-side.
        validate_publishable_key(publishable_key)
        self.client_id = str(UUID(oauth_client_id))
        self.client_secret = _token(oauth_client_secret)
        self.client = httpx.Client(headers={"apikey": _token(publishable_key)},
                                  timeout=httpx.Timeout(12, connect=5), follow_redirects=False,
                                  trust_env=False, transport=transport)

    def close(self) -> None:
        self.client.close()

    def _request(self, method: str, path: str, *, body: dict | None = None,
                 token: str | None = None, redirect: bool = False, max_bytes: int = 128 * 1024) -> dict | str:
        # Paths originate only in the methods below. Never take a caller-supplied URL.
        try:
            # Match Supabase's default confidential-client registration. OAuth
            # credentials belong only on the token endpoint, never on the shared
            # client or a redirect. Encode each credential before HTTP Basic per
            # RFC 6749 section 2.3.1; token grants use form data, not JSON.
            if path == "/oauth/token":
                options = {"data": body, "auth": httpx.BasicAuth(
                    quote_plus(self.client_id), quote_plus(self.client_secret))}
            else:
                options = {"json": body, "headers": {"Authorization": "Bearer " + _token(token)} if token else {}}
            with self.client.stream(method, self.auth_url + path, **options) as response:
                if redirect:
                    if response.status_code != 302 or not response.headers.get("location"):
                        raise AuthFault()
                    return response.headers["location"]
                content = bytearray()
                for chunk in response.iter_bytes():
                    content.extend(chunk)
                    if len(content) > max_bytes:
                        raise AuthFault("authentication_response_invalid")
                if response.status_code in {400, 401, 403, 404, 422}:
                    try:
                        failure = json.loads(content)
                    except (ValueError, UnicodeError):
                        failure = {}
                    if isinstance(failure, dict) and failure.get("error_code") == "captcha_failed":
                        raise AuthFault("authentication_human_required")
                    if path in {"/oauth/token", "/token?grant_type=refresh_token"}:
                        # Invalid client configuration is not proof that the
                        # user's rotating refresh token should be destroyed.
                        # GoTrue forwards its refresh service errors on this
                        # OAuth endpoint using error_code, as well as OAuth's
                        # invalid_grant. Only definitive session failures clear
                        # the caller's credentials; configuration/outages do not.
                        if isinstance(failure, dict) and ((path == "/oauth/token" and failure.get("error") == "invalid_grant") or
                                failure.get("error_code") in {"refresh_token_not_found", "refresh_token_already_used",
                                                              "session_not_found", "session_expired"}):
                            raise AuthFault("authentication_session_rejected")
                        raise AuthFault()
                    raise AuthFault("authentication_rejected")
                if response.status_code == 429:
                    raise AuthFault("authentication_rate_limited")
                if response.status_code < 200 or response.status_code >= 300:
                    raise AuthFault()
                if response.status_code == 204:
                    return {}
                data = json.loads(content)
                if not isinstance(data, dict):
                    raise AuthFault("authentication_response_invalid")
                return data
        except (httpx.HTTPError, ValueError, UnicodeError):
            raise AuthFault() from None

    def send_email(self, email: str, state: str, challenge: str) -> None:
        redirect = self.web_origin + "/auth/complete?" + urlencode({"state": state})
        self._request("POST", "/otp?" + urlencode({"redirect_to": redirect}), body={
            "email": email, "create_user": True, "code_challenge": challenge,
            "code_challenge_method": "s256",
        })

    def send_website_email(self, email: str, state: str, challenge: str, captcha_token: str, *, create_user: bool, send_allowed: bool = True) -> None:
        if (not isinstance(captcha_token, str) or not 1 <= len(captcha_token) <= 2048
                or re.search(r"[\s\x00-\x1f]", captcha_token) or type(create_user) is not bool or type(send_allowed) is not bool):
            raise AuthFault("authentication_human_required")
        # A credential-free password request cannot send email or sign anyone in.
        # Require the exact CAPTCHA rejection before relying on Auth's Siteverify
        # integration; settings/health do not expose its enablement. Fail closed
        # if CAPTCHA was disabled, misconfigured, or cannot be checked.
        try:
            self._request("POST", "/token?grant_type=password", body={})
        except AuthFault as error:
            if error.code != "authentication_human_required":
                raise AuthFault("authentication_human_unavailable") from None
        else:
            raise AuthFault("authentication_human_unavailable")
        if not send_allowed:
            # Apply the same human verdict to a withheld email, otherwise an
            # invalid challenge distinguishes known accounts from blocked new
            # addresses. This credential-free sink cannot email or authenticate.
            try:
                self._request("POST", "/token?grant_type=password", body={
                    "gotrue_meta_security": {"captcha_token": captcha_token}})
            except AuthFault as error:
                if error.code == "authentication_rejected":
                    return
                raise
            raise AuthFault("authentication_human_unavailable")
        redirect = self.web_origin + "/auth/website-complete?" + urlencode({"state": state})
        self._request("POST", "/otp?" + urlencode({"redirect_to": redirect}), body={
            "email": email, "create_user": create_user, "code_challenge": challenge,
            "code_challenge_method": "s256", "gotrue_meta_security": {"captcha_token": captcha_token},
        })

    def verified_user(self, access_token: str) -> dict:
        user = self._request("GET", "/user", token=access_token)
        try:
            if not user.get("email_confirmed_at") or not isinstance(user.get("email"), str):
                raise ValueError()
            UUID(user["id"])
        except (KeyError, TypeError, ValueError):
            raise AuthFault("authentication_rejected") from None
        return user

    def save_workspace_preferences(self, access_token: str, user_id: str, preferences: dict) -> None:
        from cloud_preferences import KEY, validate_preferences
        values = validate_preferences(preferences)
        if self.verified_user(access_token)["id"] != user_id:
            raise AuthFault("authentication_response_invalid")
        # Supabase merges these metadata keys; do not send unrelated metadata,
        # identity fields, roles, account status or subscription entitlements.
        user = self._request("PUT", "/user", token=access_token, body={"data": {KEY: values}})
        if user.get("id") != user_id or not isinstance(user.get("user_metadata"), dict) or user["user_metadata"].get(KEY) != values:
            raise AuthFault("authentication_response_invalid")

    def _session(self, values: dict, *, expected_user: str | None = None,
                 expected_email: str | None = None, verify_user: bool = True) -> AuthSession:
        access = _token(values.get("access_token"))
        refresh = _token(values.get("refresh_token"))
        expires = values.get("expires_in")
        if type(expires) is not int or not 0 < expires <= 86400:
            raise AuthFault("authentication_response_invalid")
        if verify_user:
            user = self.verified_user(access)
        else:
            # These tokens came directly from the pinned, HTTPS Auth endpoint,
            # not a caller. Persist a rotated token BEFORE another network call
            # can fail. This claim check binds the response to its existing user;
            # it is not a substitute for Auth/PostgREST authorization on reads.
            try:
                payload = access.split(".")[1]
                claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
                user = {"id": str(UUID(claims["sub"]))}
                if not expected_user or claims.get("role") != "authenticated" or claims.get("aud") != "authenticated":
                    raise ValueError()
            except (ValueError, IndexError, KeyError, TypeError):
                raise AuthFault("authentication_response_invalid") from None
        if (expected_user and user["id"] != expected_user) or (expected_email and user["email"].casefold() != expected_email.casefold()):
            raise AuthFault("authentication_rejected")
        return AuthSession(access, refresh, expires, user["id"])

    def exchange_desktop(self, code: str, verifier: str, email: str) -> AuthSession:
        result = self._request("POST", "/token?grant_type=pkce", body={"auth_code": code, "code_verifier": verifier})
        return self._session(result, expected_email=email)

    def verify_email_code(self, email: str, code: str) -> AuthSession:
        """Verify the numeric code from the flow's own email; Auth returns a session.

        Auth accepts this code for an email requested with PKCE and checks both
        signup confirmation and sign-in tokens for type=email.
        """
        if not isinstance(email, str) or not 3 <= len(email) <= 254 or not isinstance(code, str) or not re.fullmatch(r"[0-9]{8}", code):
            raise AuthFault("authentication_code_rejected")
        try:
            result = self._request("POST", "/verify", body={"type": "email", "email": email, "token": code})
        except AuthFault as error:
            # Only the provider's definite rejection is a wrong or expired code.
            if error.code == "authentication_rejected":
                raise AuthFault("authentication_code_rejected") from None
            raise
        try:
            return self._session(result, expected_email=email)
        except AuthFault:
            # Do not leave an unused Auth session behind when its check fails.
            try:
                self.logout_local(result.get("access_token"))
            except AuthFault:
                pass
            raise

    def oauth_authorization_details(self, access: str, authorization_id: str) -> dict:
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", authorization_id):
            raise AuthFault("authentication_response_invalid")
        return self._request("GET", f"/oauth/authorizations/{authorization_id}", token=access)

    def oauth_authorization_decision(self, access: str, authorization_id: str, action: str) -> dict:
        if action not in {"approve", "deny"} or not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", authorization_id):
            raise AuthFault("authentication_response_invalid")
        return self._request("POST", f"/oauth/authorizations/{authorization_id}/consent", token=access,
                             body={"action": action})

    def create_browser_session(self, desktop_access: str) -> AuthSession:
        """Call only after the browser-bound handoff has confirmed the desktop.

        OAuth credentials belong to the fixed, operator-registered confidential
        account-web client. No rotating desktop refresh token is supplied here.
        """
        user = self.verified_user(desktop_access)
        verifier, state = secrets.token_urlsafe(48), secrets.token_urlsafe(32)
        callback = self.web_origin + "/auth/browser-complete"
        location = self._request("GET", "/oauth/authorize?" + urlencode({
            "client_id": self.client_id, "redirect_uri": callback, "response_type": "code",
            "scope": "email profile", "state": state, "code_challenge": pkce_challenge(verifier),
            "code_challenge_method": "S256",
        }), redirect=True)
        parsed = urlsplit(location)
        query = parse_qs(parsed.query)
        ids = query.get("authorization_id", [])
        if (parsed.scheme + "://" + parsed.netloc + parsed.path != self.web_origin + "/oauth/consent"
                or parsed.fragment or set(query) != {"authorization_id"} or len(ids) != 1
                or not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", ids[0])):
            raise AuthFault("authentication_response_invalid")
        details = self._request("GET", f"/oauth/authorizations/{ids[0]}", token=desktop_access)
        # With previous consent, Supabase may return redirect_url immediately.
        if "redirect_url" not in details:
            if (details.get("client", {}).get("id") != self.client_id or details.get("redirect_uri") != callback
                    or details.get("scope") != "email profile" or details.get("user", {}).get("id") != user["id"]):
                raise AuthFault("authentication_response_invalid")
            details = self._request("POST", f"/oauth/authorizations/{ids[0]}/consent",
                                    token=desktop_access, body={"action": "approve"})
        returned = urlsplit(details.get("redirect_url", ""))
        params = parse_qs(returned.query)
        codes = params.get("code", [])
        if (returned.scheme + "://" + returned.netloc + returned.path != callback or returned.fragment
                or set(params) != {"code", "state"} or params.get("state") != [state]
                or len(codes) != 1 or not 1 <= len(codes[0]) <= 512):
            raise AuthFault("authentication_response_invalid")
        result = self._request("POST", "/oauth/token", body={
            "grant_type": "authorization_code", "code": codes[0], "redirect_uri": callback,
            "code_verifier": verifier,
        })
        return self._session(result, expected_user=user["id"])

    def refresh_browser(self, refresh_token: str, user_id: str) -> AuthSession:
        result = self._request("POST", "/oauth/token", body={
            "grant_type": "refresh_token", "refresh_token": _token(refresh_token),
        })
        return self._session(result, expected_user=user_id, verify_user=False)

    def refresh_email_session(self, refresh_token: str, user_id: str) -> AuthSession:
        result = self._request("POST", "/token?grant_type=refresh_token", body={
            "refresh_token": _token(refresh_token),
        })
        return self._session(result, expected_user=user_id, verify_user=False)

    def logout_local(self, access_token: str) -> None:
        self._request("POST", "/logout?scope=local", token=access_token)

    def enroll_totp(self, access_token: str) -> dict:
        result = self._request("POST", "/factors", token=access_token,
                               body={"factor_type": "totp", "friendly_name": "EditorLM " + secrets.token_hex(6), "issuer": "EditorLM"},
                               max_bytes=1024 * 1024)
        try:
            factor = str(UUID(result["id"]))
            secret, uri, qr = (result["totp"][key] for key in ("secret", "uri", "qr_code"))
            if (not isinstance(secret, str) or not re.fullmatch(r"[A-Z2-7]{16,128}", secret)
                    or not isinstance(uri, str) or not uri.startswith("otpauth://totp/") or len(uri) > 2048):
                raise ValueError()
            # GoTrue emits an SVG of hundreds of KB. Keep the larger HTTP limit
            # scoped to enrollment, then compress losslessly inside the existing
            # encrypted 64KB session envelope; never persist a separate QR file.
            qr = pack_qr(qr)
        except (KeyError, ValueError, TypeError):
            raise AuthFault("authentication_response_invalid") from None
        return {"id": factor, "secret": secret, "uri": uri, "qr": qr}

    def verify_totp(self, access_token: str, factor_id: str, code: str, user_id: str) -> AuthSession:
        try:
            factor_id = str(UUID(factor_id))
        except (ValueError, TypeError, AttributeError):
            raise AuthFault("authentication_rejected") from None
        if not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
            raise AuthFault("authentication_rejected")
        challenge = self._request("POST", f"/factors/{factor_id}/challenge", token=access_token, body={})
        try:
            challenge_id = str(UUID(challenge["id"]))
        except (KeyError, ValueError, TypeError):
            raise AuthFault("authentication_response_invalid") from None
        result = self._request("POST", f"/factors/{factor_id}/verify", token=access_token,
                               body={"challenge_id": challenge_id, "code": code})
        return self._session(result, expected_user=user_id, verify_user=False)
