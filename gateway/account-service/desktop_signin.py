"""Browser-approved desktop login with independent OAuth refresh ownership."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import time
from urllib.parse import urlencode
from uuid import UUID

from auth_provider import AuthFault, pkce_challenge
from browser_sessions import valid_cookie
from secret_records import opaque_token, record_id


PILOT_CALLBACK = "editorlm://account/sign-in"


class DesktopFault(Exception):
    def __init__(self, code="desktop_sign_in_expired"):
        super().__init__(code)
        self.code = code


class DesktopSignIn:
    def __init__(self, store, provider, sessions, website, origin, rate_key, *, clock=time.time):
        self.store, self.provider, self.sessions, self.website = store, provider, sessions, website
        self.origin, self.rate_key, self.clock = origin, rate_key, clock

    def start(self, state, challenge, callback, locale, source, *, workspace=False):
        match = re.fullmatch(r"vscode://editorlm\.editorlm/auth-callback\?windowId=([1-9][0-9]{0,9})", callback)
        if (not re.fullmatch(r"[a-f0-9]{64}", state) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", challenge)
                or (not workspace and callback != PILOT_CALLBACK and (not match or int(match[1]) > 2147483647))
                or (workspace and callback != "") or locale not in {"en", "he"}):
            raise DesktopFault("desktop_sign_in_invalid")
        locale = "en"  # The website is English-only; current app versions may still request "he".
        if not self.website.policy()["web_trial_mode"]:
            raise DesktopFault("desktop_sign_in_unavailable")
        source_id = hmac.new(self.rate_key, b"desktop-source:" + source.encode(), hashlib.sha256).hexdigest()
        ticket = opaque_token()
        with self.store.transaction() as tx:
            checks = [tx.allow(record_id("desktop-start-global"), 300, 60), tx.allow(source_id, 30, 60)]
            if all(checks):
                if tx.get("desktop_signin", record_id(state)):
                    raise DesktopFault()
                tx.put("desktop_signin", record_id(state), {"state": state, "challenge": challenge,
                    "callback": callback, "workspace": workspace, "locale": locale, "ticket": record_id(ticket),
                    "phase": "created", "expires": self.clock() + 900}, self.clock() + 900, replace=False)
        if not all(checks):
            raise DesktopFault("desktop_sign_in_rate_limited")
        return self.origin + "/auth/connect?" + urlencode({"state": state, "code": ticket})

    def bind(self, state, ticket, existing_cookie=""):
        if not re.fullmatch(r"[a-f0-9]{64}", state) or not valid_cookie(ticket):
            raise DesktopFault()
        with self.store.transaction() as tx:
            flow = tx.get("desktop_signin", record_id(state))
            if not flow or not secrets.compare_digest(flow["ticket"], record_id(ticket)):
                raise DesktopFault()
            if flow["phase"] != "created":
                if valid_cookie(existing_cookie) and flow.get("browser") == record_id(existing_cookie) and flow["phase"] == "waiting":
                    return existing_cookie
                raise DesktopFault()
            cookie = opaque_token()
            flow.update(phase="waiting", browser=record_id(cookie))
            tx.put("desktop_signin", record_id(state), flow, flow["expires"])
            tx.put("desktop_candidate", record_id(cookie), {"state": state}, flow["expires"], replace=False)
        return cookie

    def _locked(self, tx, cookie):
        if not valid_cookie(cookie):
            raise DesktopFault()
        candidate = tx.get("desktop_candidate", record_id(cookie))
        flow = tx.get("desktop_signin", record_id(candidate["state"])) if candidate else None
        if not flow or flow.get("browser") != record_id(cookie) or flow["phase"] != "waiting":
            raise DesktopFault()
        return flow

    def view(self, cookie):
        with self.store.transaction() as tx:
            flow = self._locked(tx, cookie)
        return {"locale": flow["locale"], "workspace": bool(flow.get("workspace")), "desktop_app": flow["callback"] == PILOT_CALLBACK, "window": (flow["state"][:8].upper()
                if flow.get("workspace") or flow["callback"] == PILOT_CALLBACK else flow["callback"].split("windowId=")[1])}

    def confirm(self, cookie, session_cookie, csrf):
        context = self.sessions.read(session_cookie)
        if not self.sessions.csrf_matches(context, csrf):
            raise DesktopFault("desktop_sign_in_invalid")
        # A verified-but-unactivated registration must choose its trial and
        # approve terms first. Existing/no-trial accounts may sign in normally.
        if self.website.trials.preview(context.access_token)["state"] != "existing_account":
            raise DesktopFault("desktop_trial_required")
        code = opaque_token()
        with self.store.transaction() as tx:
            flow = self._locked(tx, cookie)
            flow.update(phase="approved", code=record_id(code), user_id=context.user_id,
                        access_token=context.access_token, expires=min(flow["expires"], self.clock() + 300))
            tx.put("desktop_signin", record_id(flow["state"]), flow, flow["expires"], account_id=context.user_id)
            tx.delete("desktop_candidate", record_id(cookie))
        if flow.get("workspace"):
            return "/auth/workspace/complete"
        separator = "?" if flow["callback"] == PILOT_CALLBACK else "&"
        return flow["callback"] + separator + urlencode({"state": flow["state"], "code": code})

    def redeem(self, state, code, verifier):
        if (not re.fullmatch(r"[a-f0-9]{64}", state) or not valid_cookie(code)
                or not re.fullmatch(r"[A-Za-z0-9_-]{43,128}", verifier)):
            raise DesktopFault()
        with self.store.transaction() as tx:
            flow = tx.get("desktop_signin", record_id(state))
            if (not flow or flow.get("workspace") or flow["phase"] != "approved" or not secrets.compare_digest(flow["code"], record_id(code))
                    or not secrets.compare_digest(flow["challenge"], pkce_challenge(verifier))):
                raise DesktopFault()
            access = flow.pop("access_token")
            flow["phase"] = "redeeming"
            tx.put("desktop_signin", record_id(state), flow, flow["expires"], account_id=flow["user_id"])
        # Never copy the browser refresh token. Mint a separate OAuth session,
        # then let the desktop own its rotation through the narrow server relay.
        return self._issue(access, flow["user_id"])

    def poll_workspace(self, state, verifier):
        """Only the initiating workspace can collect a browser-approved session.

        No browser callback, arbitrary redirect, or refresh token is exposed to
        the browser. Redemption is one-shot, including uncertain provider errors.
        """
        if (not re.fullmatch(r"[a-f0-9]{64}", state)
                or not re.fullmatch(r"[A-Za-z0-9_-]{43,128}", verifier)):
            raise DesktopFault()
        with self.store.transaction() as tx:
            flow = tx.get("desktop_signin", record_id(state))
            if (not flow or not flow.get("workspace") or flow["expires"] <= self.clock()
                    or not secrets.compare_digest(flow["challenge"], pkce_challenge(verifier))):
                raise DesktopFault()
            if flow["phase"] in {"created", "waiting"}:
                return None
            if flow["phase"] != "approved":
                raise DesktopFault()
            access = flow.pop("access_token")
            flow["phase"] = "redeeming"
            tx.put("desktop_signin", record_id(state), flow, flow["expires"], account_id=flow["user_id"])
        return self._issue(access, flow["user_id"])

    def _issue(self, access, user_id):
        session = self.provider.create_browser_session(access)
        if session.user_id != user_id:
            raise DesktopFault()
        return session

    def refresh(self, refresh_token, user_id):
        try:
            if str(UUID(user_id)) != user_id:
                raise ValueError()
        except (ValueError, TypeError, AttributeError):
            raise DesktopFault("desktop_sign_in_invalid") from None
        if not isinstance(refresh_token, str) or not 1 <= len(refresh_token) <= 16384 or re.search(r"[\s\x00-\x1f]", refresh_token):
            raise DesktopFault("desktop_sign_in_invalid")
        return self.provider.refresh_browser(refresh_token, user_id)
