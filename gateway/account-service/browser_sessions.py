"""Opaque browser cookies, independent refresh ownership and MFA session updates."""
from __future__ import annotations

import secrets
import time
from dataclasses import dataclass, field

from auth_provider import AuthFault, AuthSession
from secret_records import opaque_token, record_id


class BrowserFault(Exception):
    def __init__(self, code: str = "browser_link_expired"):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class BrowserContext:
    user_id: str
    access_token: str = field(repr=False)
    csrf: str = field(repr=False)
    locale: str
    email: str
    factors: tuple[dict, ...] = ()
    needs_cloud_sign_in: bool = False


def valid_cookie(cookie: str) -> bool:
    import re
    return isinstance(cookie, str) and re.fullmatch(r"[A-Za-z0-9_-]{43}", cookie) is not None


class BrowserSessions:
    def __init__(self, store, provider, *, clock=time.time):
        self.store, self.provider, self.clock = store, provider, clock

    def values(self, session: AuthSession, locale: str) -> dict:
        return {"user_id": session.user_id, "access_token": session.access_token,
                "refresh_token": session.refresh_token, "expires_at": self.clock() + session.expires_in,
                "csrf": opaque_token(), "locale": "en"}

    def issue(self, tx, session: AuthSession, locale: str, *, email_session=False) -> str:
        cookie = opaque_token()
        values = self.values(session, locale)
        if email_session:
            values["email_session"] = True
        tx.put("browser_session", record_id(cookie), values, None, account_id=session.user_id, replace=False)
        return cookie

    def _locked(self, tx, cookie: str) -> dict:
        if not valid_cookie(cookie):
            raise BrowserFault("browser_sign_in_required")
        current = tx.get("browser_session", record_id(cookie))
        if not current:
            raise BrowserFault("browser_sign_in_required")
        return current

    def _update_tokens(self, tx, cookie: str, current: dict, refreshed: AuthSession) -> dict:
        current.update(access_token=refreshed.access_token, refresh_token=refreshed.refresh_token,
                       expires_at=self.clock() + refreshed.expires_in)
        tx.put("browser_session", record_id(cookie), current, None, account_id=current["user_id"])
        return current

    def read(self, cookie: str) -> BrowserContext:
        invalid = False
        with self.store.transaction() as tx:
            current = self._locked(tx, cookie)
            if current["expires_at"] <= self.clock() + 30:
                try:
                    refresh = self.provider.refresh_email_session if current.get("email_session") else self.provider.refresh_browser
                    refreshed = refresh(current["refresh_token"], current["user_id"])
                    current = self._update_tokens(tx, cookie, current, refreshed)
                except AuthFault as error:
                    if error.code != "authentication_session_rejected":
                        raise BrowserFault("account_service_unavailable") from None
                    tx.delete("browser_session", record_id(cookie))
                    tx.delete("mfa_setup", record_id(cookie))
                    invalid = True
        if invalid:
            raise BrowserFault("browser_sign_in_required")
        # New refresh credentials are committed before this independent call.
        try:
            user = self.provider.verified_user(current["access_token"])
        except AuthFault as error:
            if error.code != "authentication_rejected":
                raise BrowserFault("account_service_unavailable") from None
            # Do not let a stale request remove a concurrent MFA/refresh update.
            with self.store.transaction() as tx:
                latest = tx.get("browser_session", record_id(cookie))
                if latest and latest["access_token"] == current["access_token"]:
                    tx.delete("browser_session", record_id(cookie))
                    tx.delete("mfa_setup", record_id(cookie))
            raise BrowserFault("browser_sign_in_required") from None
        if user["id"] != current["user_id"]:
            raise BrowserFault("browser_sign_in_required")
        factors = tuple({"id": factor["id"], "factor_type": factor.get("factor_type"), "status": factor.get("status")}
                        for factor in user.get("factors", []) if isinstance(factor, dict) and isinstance(factor.get("id"), str))
        needs_cloud_sign_in = not current.get("email_session", False)
        return BrowserContext(current["user_id"], current["access_token"], current["csrf"], "en",
                              user["email"], factors, needs_cloud_sign_in)

    def _mfa_limit(self, context: BrowserContext, action: str, limit: int) -> None:
        # Commit failed-attempt counts separately from the provider operation.
        with self.store.transaction() as tx:
            allowed = tx.allow(record_id("mfa:" + action + ":" + context.user_id), limit, 300)
        if not allowed:
            raise BrowserFault("mfa_try_later")

    @staticmethod
    def csrf_matches(current: dict | BrowserContext, csrf: str) -> bool:
        expected = current.csrf if isinstance(current, BrowserContext) else current["csrf"]
        return valid_cookie(csrf) and secrets.compare_digest(expected, csrf)

    def sign_out(self, cookie: str, csrf: str) -> None:
        with self.store.transaction() as tx:
            current = self._locked(tx, cookie)
            if not self.csrf_matches(current, csrf):
                raise BrowserFault("request_not_allowed")
            tx.delete("browser_session", record_id(cookie))
            tx.delete("mfa_setup", record_id(cookie))
        # Local cookie authority is removed even if the provider is unavailable.
        try:
            self.provider.logout_local(current["access_token"])
        except AuthFault:
            pass

    def enroll_totp(self, cookie: str, csrf: str) -> dict:
        context = self.read(cookie)
        if not self.csrf_matches(context, csrf):
            raise BrowserFault("request_not_allowed")
        if any(factor["factor_type"] == "totp" and factor["status"] == "verified" for factor in context.factors):
            raise BrowserFault("mfa_already_enrolled")
        with self.store.transaction() as tx:
            current = self._locked(tx, cookie)
            if not self.csrf_matches(current, csrf):
                raise BrowserFault("request_not_allowed")
            pending = tx.get("mfa_setup", record_id(cookie))
            if pending and pending["expires_at"] > self.clock():
                return pending
        self._mfa_limit(context, "enroll", 3)
        with self.store.transaction() as tx:
            current = self._locked(tx, cookie)
            pending = tx.get("mfa_setup", record_id(cookie))
            if pending and pending["expires_at"] > self.clock():
                return pending
            try:
                factor = self.provider.enroll_totp(current["access_token"])
            except AuthFault:
                raise BrowserFault("mfa_setup_unavailable") from None
            factor["expires_at"] = self.clock() + 300
            # Expiry is visible to database cleanup without decrypting sessions.
            # The browser session stays remembered; its setup key does not.
            tx.put("mfa_setup", record_id(cookie), factor, factor["expires_at"], account_id=current["user_id"])
            return factor

    def pending_totp(self, cookie: str) -> dict | None:
        with self.store.transaction() as tx:
            self._locked(tx, cookie)
            factor = tx.get("mfa_setup", record_id(cookie))
            if factor and factor["expires_at"] > self.clock():
                return factor
            tx.delete("mfa_setup", record_id(cookie))
            return None

    def verify_totp(self, cookie: str, csrf: str, factor_id: str, code: str) -> None:
        context = self.read(cookie)
        if not self.csrf_matches(context, csrf):
            raise BrowserFault("request_not_allowed")
        self._mfa_limit(context, "verify", 10)
        with self.store.transaction() as tx:
            current = self._locked(tx, cookie)
            if not self.csrf_matches(current, csrf):
                raise BrowserFault("request_not_allowed")
            pending = tx.get("mfa_setup", record_id(cookie))
            allowed = any(factor["id"] == factor_id and factor["factor_type"] == "totp" and factor["status"] == "verified" for factor in context.factors)
            allowed = allowed or bool(pending and pending["id"] == factor_id and pending["expires_at"] > self.clock())
            if not allowed:
                raise BrowserFault("mfa_factor_unavailable")
            try:
                elevated = self.provider.verify_totp(current["access_token"], factor_id, code, current["user_id"])
            except AuthFault as error:
                raise BrowserFault("mfa_code_invalid" if error.code == "authentication_rejected" else "account_service_unavailable") from None
            tx.delete("mfa_setup", record_id(cookie))
            self._update_tokens(tx, cookie, current, elevated)
