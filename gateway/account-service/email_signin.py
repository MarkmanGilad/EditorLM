"""Email PKCE orchestration; only the initiating desktop can obtain its session."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import time
from urllib.parse import urlencode

from auth_provider import AuthFault, AuthProvider, AuthSession, pkce_challenge
from secret_records import opaque_token, record_id


class SignInFault(Exception):
    def __init__(self, code: str = "sign_in_expired", *, retry_after=None):
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after


def _matches(value: str, pattern: str) -> bool:
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


class EmailSignIn:
    def __init__(self, store, provider: AuthProvider, rate_key: bytes, *, clock=time.time):
        if len(rate_key) < 32:
            raise ValueError("sign_in_rate_key_invalid")
        self.store, self.provider, self.rate_key, self.clock = store, provider, rate_key, clock

    def start(self, email: str, state: str, challenge: str, locale: str = "en", callback_uri: str | None = None) -> None:
        if (not _matches(state, r"[a-f0-9]{64}") or not _matches(challenge, r"[A-Za-z0-9_-]{43}")
                or not _matches(email, r"[^\s@<>\x00-\x1f]{1,64}@[^\s@<>\x00-\x1f]{1,189}")
                or len(email) > 254 or locale not in {"en", "he"}):
            raise SignInFault("sign_in_request_invalid")
        locale = "en"  # The website is English-only; current app versions may still request "he".
        if callback_uri is not None:
            match = re.fullmatch(r"vscode://editorlm\.editorlm/auth-callback\?windowId=([1-9][0-9]{0,9})", callback_uri) if isinstance(callback_uri, str) else None
            if not match or int(match[1]) > 2147483647:
                raise SignInFault("sign_in_request_invalid")
        email = email.casefold()
        now = self.clock()
        rate_id = hmac.new(self.rate_key, b"email:" + email.encode(), hashlib.sha256).hexdigest()
        # Commit rate-limit increments even on rejection. Never raise inside the
        # transaction and accidentally roll back the enforcement counter.
        with self.store.transaction() as tx:
            global_allowed = tx.allow(record_id("email-global"), 100, 60)
            email_allowed = tx.allow(rate_id, 1, 60)
            allowed = global_allowed and email_allowed
            if allowed:
                tx.put("email_signin", record_id(state), {"state": state, "challenge": challenge,
                       "email": email, "locale": locale, "callback_uri": callback_uri,
                       "expires": now + 900, "phase": "sent"}, now + 900, replace=False)
        if not allowed:
            # This describes request frequency, never account existence. Do not
            # claim a new email was sent when the rate limiter withheld it.
            raise SignInFault("sign_in_rate_limited")
        try:
            self.provider.send_email(email, state, challenge)
        except AuthFault as error:
            if error.code == "authentication_rate_limited":
                raise SignInFault("sign_in_rate_limited") from None
            if error.code == "authentication_rejected":
                return
            raise SignInFault("sign_in_unavailable") from None

    def complete(self, state: str, auth_code: str) -> str:
        if not _matches(state, r"[a-f0-9]{64}") or not _matches(auth_code, r"[A-Za-z0-9_-]{10,512}"):
            raise SignInFault()
        with self.store.transaction() as tx:
            flow = tx.get("email_signin", record_id(state))
            if not flow or flow["phase"] != "sent":
                raise SignInFault()
            # A received auth code is NOT proof of sign-in. It will be verified
            # only when the initiating desktop supplies its original verifier.
            flow.update(phase="awaiting_desktop", auth_code=auth_code,
                        code_expires=min(flow["expires"], self.clock() + 300))
            tx.put("email_signin", record_id(state), flow, flow["expires"])
            view = opaque_token()
            tx.put("email_view", record_id(view), {"state": state, "csrf": opaque_token()}, flow["code_expires"], replace=False)
        return view

    def view(self, cookie: str) -> dict:
        if not _matches(cookie, r"[A-Za-z0-9_-]{43}"):
            raise SignInFault()
        with self.store.transaction() as tx:
            view = tx.get("email_view", record_id(cookie))
            if not view:
                raise SignInFault()
            flow = tx.get("email_signin", record_id(view["state"]))
            if not flow:
                raise SignInFault()
            return {"csrf": view["csrf"], "locale": flow["locale"], "complete": flow["phase"] == "complete"}

    def open_desktop(self, cookie: str, csrf: str) -> str:
        if not _matches(cookie, r"[A-Za-z0-9_-]{43}") or not _matches(csrf, r"[A-Za-z0-9_-]{43}"):
            raise SignInFault()
        with self.store.transaction() as tx:
            view = tx.get("email_view", record_id(cookie))
            if not view or not secrets.compare_digest(view["csrf"], csrf):
                raise SignInFault()
            state = view["state"]
            flow = tx.get("email_signin", record_id(state))
            if not flow or flow["phase"] != "awaiting_desktop" or flow["code_expires"] <= self.clock():
                raise SignInFault()
            if flow.get("handoff"):
                tx.delete("desktop_handoff", flow["handoff"])
            handoff = opaque_token()
            flow["handoff"] = record_id(handoff)
            tx.put("desktop_handoff", record_id(handoff), {"state": state}, min(self.clock() + 60, flow["code_expires"]), replace=False)
            tx.put("email_signin", record_id(state), flow, flow["expires"])
        callback_uri = flow.get("callback_uri")
        # Only the pinned, validated VS Code URI is retained. Never accept an
        # HTTP redirect, another extension, extra query fields or a fragment.
        base = callback_uri + "&" if callback_uri else "vscode://editorlm.editorlm/auth-callback?"
        return base + urlencode({"state": state, "code": handoff})

    def redeem(self, state: str, handoff: str, verifier: str) -> AuthSession:
        if (not _matches(state, r"[a-f0-9]{64}") or not _matches(handoff, r"[A-Za-z0-9_-]{43}")
                or not _matches(verifier, r"[A-Za-z0-9_-]{43,128}")):
            raise SignInFault()
        with self.store.transaction() as tx:
            # Every issuer/redeemer locks the parent flow before a handoff row.
            flow = tx.get("email_signin", record_id(state))
            if (not flow or flow["phase"] != "awaiting_desktop" or flow["code_expires"] <= self.clock()
                    or not secrets.compare_digest(pkce_challenge(verifier), flow["challenge"])
                    or flow.get("handoff") != record_id(handoff)):
                raise SignInFault()
            ticket = tx.get("desktop_handoff", record_id(handoff))
            if not ticket or ticket["state"] != state:
                raise SignInFault()
            auth_code = flow.pop("auth_code")
            flow["phase"] = "redeeming"
            tx.delete("desktop_handoff", record_id(handoff))
            tx.put("email_signin", record_id(state), flow, flow["expires"])
        # Consumption commits BEFORE the provider call. A timeout is not safe to
        # replay; a new email flow is required, preserving any old desktop session.
        result = self.provider.exchange_desktop(auth_code, verifier, flow["email"])
        with self.store.transaction() as tx:
            current = tx.get("email_signin", record_id(state))
            if current and current["phase"] == "redeeming":
                current["phase"] = "complete"
                tx.put("email_signin", record_id(state), current, current["expires"])
        return result
