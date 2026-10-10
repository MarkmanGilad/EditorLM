"""One-use browser handoffs require its cookie AND proof from the desktop."""
from __future__ import annotations

import re
import secrets
import time
from urllib.parse import urlencode

from auth_provider import AuthFault, pkce_challenge
from browser_sessions import BrowserFault, BrowserSessions, valid_cookie
from secret_records import opaque_token, record_id

# The administrator browser link opens the user dashboard; the website still enforces role and MFA.
LANDING = {"account": "/account", "admin": "/admin/users", "office": "/account/office/connect"}


class BrowserHandoff:
    def __init__(self, store, provider, sessions: BrowserSessions, web_origin: str, *, clock=time.time):
        self.store, self.provider, self.sessions, self.web_origin, self.clock = store, provider, sessions, web_origin, clock

    def _user(self, access: str) -> dict:
        try:
            return self.provider.verified_user(access)
        except AuthFault as error:
            raise BrowserFault("browser_auth_required" if error.code == "authentication_rejected" else "account_service_unavailable") from None

    def start(self, access: str, state: str, challenge: str, target: str, locale: str) -> str:
        if (not re.fullmatch(r"[a-f0-9]{64}", state) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", challenge)
                or target not in LANDING or locale not in {"en", "he"}):
            raise BrowserFault("request_not_allowed")
        locale = "en"  # The website is English-only; current app versions may still request "he".
        user = self._user(access)
        with self.store.transaction() as tx:
            allowed = tx.allow(record_id("browser:" + user["id"]), 10, 60)
            if allowed:
                previous = tx.get("browser_flow", record_id(state))
                if previous:
                    if (previous["user_id"] != user["id"] or previous["challenge"] != challenge
                            or previous["target"] != target or previous["phase"] != "unbound"):
                        raise BrowserFault()
                    ticket = previous["start_token"]
                else:
                    ticket = opaque_token()
                    tx.put("browser_flow", record_id(state), {"state": state, "challenge": challenge,
                           "user_id": user["id"], "target": target, "locale": locale, "start_token": ticket,
                           "phase": "unbound"}, self.clock() + 60, account_id=user["id"], replace=False)
        if not allowed:
            raise BrowserFault("browser_rate_limited")
        return self.web_origin + "/auth/browser?" + urlencode({"state": state, "code": ticket})

    def bind(self, state: str, ticket: str, existing_cookie: str = "") -> dict:
        if not re.fullmatch(r"[a-f0-9]{64}", state) or not valid_cookie(ticket):
            raise BrowserFault()
        existing = None
        if existing_cookie:
            try:
                existing = self.sessions.read(existing_cookie)
            except BrowserFault as error:
                # Session reuse is an optimization, not authority for the new
                # desktop-proven request. A stale/unavailable browser session
                # must fall back to number matching, never block it or bypass it.
                if error.code not in {"browser_sign_in_required", "account_service_unavailable"}:
                    raise
        with self.store.transaction() as tx:
            flow = tx.get("browser_flow", record_id(state))
            if not flow or flow["phase"] != "unbound" or not secrets.compare_digest(flow["start_token"], ticket):
                raise BrowserFault()
            flow.pop("start_token")
            if existing and existing.user_id == flow["user_id"]:
                current = tx.get("browser_session", record_id(existing_cookie))
                if not current or current["user_id"] != flow["user_id"]:
                    raise BrowserFault("browser_sign_in_required")
                current["locale"] = flow["locale"]
                tx.put("browser_session", record_id(existing_cookie), current, None, account_id=flow["user_id"])
                tx.delete("browser_flow", record_id(state))
                return {"existing": True, "target": LANDING[flow["target"]]}
            cookie, code = opaque_token(), opaque_token()
            expires = self.clock() + 60
            candidate = {"state": state, "csrf": opaque_token(), "number": f"{secrets.randbelow(1000000):06d}",
                         "code": code, "phase": "waiting", "locale": flow["locale"], "target": flow["target"]}
            flow.update(phase="waiting", candidate=record_id(cookie), code_hash=record_id(code))
            tx.put("browser_candidate", record_id(cookie), candidate, expires, account_id=flow["user_id"], replace=False)
            tx.put("browser_flow", record_id(state), flow, expires, account_id=flow["user_id"])
            return {"existing": False, "cookie": cookie}

    def view(self, cookie: str) -> dict:
        if not valid_cookie(cookie):
            raise BrowserFault()
        with self.store.transaction() as tx:
            candidate = tx.get("browser_candidate", record_id(cookie))
            if not candidate:
                raise BrowserFault()
            return {key: candidate[key] for key in ("state", "csrf", "number", "code", "phase", "locale")}

    def _prove(self, tx, access_user: dict, state: str, code: str, verifier: str) -> tuple[dict, dict]:
        if (not re.fullmatch(r"[a-f0-9]{64}", state) or not valid_cookie(code)
                or not re.fullmatch(r"[A-Za-z0-9_-]{43,128}", verifier)):
            raise BrowserFault()
        flow = tx.get("browser_flow", record_id(state))
        if (not flow or flow["phase"] != "waiting" or flow["user_id"] != access_user["id"]
                or not secrets.compare_digest(flow["challenge"], pkce_challenge(verifier))
                or not secrets.compare_digest(flow["code_hash"], record_id(code))):
            raise BrowserFault()
        candidate = tx.get("browser_candidate", flow["candidate"])
        if not candidate or candidate["state"] != state or candidate["phase"] != "waiting":
            raise BrowserFault()
        return flow, candidate

    def inspect(self, access: str, state: str, code: str, verifier: str) -> dict:
        user = self._user(access)
        with self.store.transaction() as tx:
            flow, candidate = self._prove(tx, user, state, code, verifier)
            return {"number": candidate["number"], "locale": flow["locale"], "target": flow["target"], "email": user["email"]}

    def confirm(self, access: str, state: str, code: str, verifier: str, *, approved: bool) -> None:
        if type(approved) is not bool:
            raise BrowserFault("request_not_allowed")
        user = self._user(access)
        with self.store.transaction() as tx:
            flow, candidate = self._prove(tx, user, state, code, verifier)
            # Commit ownership before any OAuth calls. Never mint a second
            # independent session after an uncertain/lost confirmation response.
            phase = "issuing" if approved else "cancelled"
            flow["phase"] = candidate["phase"] = phase
            tx.put("browser_flow", record_id(state), flow, self.clock() + 90, account_id=user["id"])
            tx.put("browser_candidate", flow["candidate"], candidate, self.clock() + 90, account_id=user["id"])
        if not approved:
            return
        try:
            session = self.provider.create_browser_session(access)
            if session.user_id != user["id"]:
                raise AuthFault("authentication_rejected")
        except AuthFault:
            with self.store.transaction() as tx:
                tx.get("browser_flow", record_id(state))
                current = tx.get("browser_candidate", flow["candidate"])
                if current and current["phase"] == "issuing":
                    current["phase"] = "failed"
                    tx.put("browser_candidate", flow["candidate"], current, self.clock() + 60, account_id=user["id"])
            raise BrowserFault("account_service_unavailable") from None
        with self.store.transaction() as tx:
            # All two-record paths take parent then child, including completion.
            tx.get("browser_flow", record_id(state))
            current = tx.get("browser_candidate", flow["candidate"])
            if not current or current["phase"] != "issuing":
                raise BrowserFault()
            current.update(phase="ready", session=self.sessions.values(session, flow["locale"]))
            tx.put("browser_candidate", flow["candidate"], current, self.clock() + 60, account_id=user["id"])
            tx.delete("browser_flow", record_id(state))

    def finish(self, cookie: str, csrf: str) -> dict:
        if not valid_cookie(cookie) or not valid_cookie(csrf):
            raise BrowserFault()
        with self.store.transaction() as tx:
            candidate = tx.get("browser_candidate", record_id(cookie))
            if not candidate or candidate["phase"] != "ready" or not secrets.compare_digest(candidate["csrf"], csrf):
                raise BrowserFault()
            session = candidate["session"]
            new_cookie = opaque_token()
            tx.put("browser_session", record_id(new_cookie), session, None, account_id=session["user_id"], replace=False)
            tx.delete("browser_candidate", record_id(cookie))
            return {"cookie": new_cookie, "target": LANDING[candidate["target"]]}
