"""Browser-owned email PKCE; confirmed identity and trial consent stay server-side."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import re
import secrets
import time
from datetime import datetime, timezone
from uuid import uuid4

import psycopg

from auth_provider import AuthFault, pkce_challenge
from browser_sessions import valid_cookie
from email_signin import SignInFault
from secret_records import opaque_token, record_id
from trial_identity import TrialFault, normalized_email


class WebsiteSignIn:
    def __init__(self, store, provider, sessions, trials, rate_key, *, site_key=None, legal=None, clock=time.time):
        if len(rate_key) < 32:
            raise ValueError("sign_in_rate_key_invalid")
        if site_key is not None and not re.fullmatch(r"[A-Za-z0-9_-]{10,100}", site_key):
            raise ValueError("sign_in_human_configuration_invalid")
        self.store, self.provider, self.sessions, self.trials = store, provider, sessions, trials
        self.rate_key, self.site_key, self.legal, self.clock = rate_key, site_key, legal or {}, clock

    def policy(self, email=None):
        try:
            with self.store.transaction() as tx:
                value = tx.connection.execute("select editorlm_web.signin_policy(%s)", (email,)).fetchone()[0]
            if not isinstance(value, dict) or any(type(value.get(k)) is not bool for k in (
                    "web_trial_mode", "registration_open", "send_allowed", "create_user")):
                raise SignInFault("sign_in_unavailable")
            return value
        except (psycopg.Error, TypeError, IndexError):
            raise SignInFault("sign_in_unavailable") from None

    def _rate_id(self, kind, value):
        return hmac.new(self.rate_key, (kind + ":" + value).encode(), hashlib.sha256).hexdigest()

    def privacy_document(self):
        document = self.legal.get("privacy")
        if not isinstance(document, dict) or not document.get("url") or not document.get("version"):
            raise SignInFault("sign_in_unavailable")
        return document

    def open(self, locale="en", group_code=None):
        if locale not in {"he", "en"}:
            raise SignInFault("sign_in_request_invalid")
        locale = "en"  # The website is English-only; current app versions may still request "he".
        # Preserve a malformed group as a bounded value until the verified-user
        # preview explains it and offers an explicit general-registration choice.
        if group_code is not None and (not isinstance(group_code, str) or len(group_code) > 100):
            raise SignInFault("sign_in_request_invalid")
        self.privacy_document()
        if not self.policy()["web_trial_mode"] or not self.site_key:
            raise SignInFault("sign_in_unavailable")
        cookie, state, csrf = opaque_token(), secrets.token_hex(32), opaque_token()
        value = {"state": state, "csrf": csrf, "locale": locale, "group": group_code,
                 "phase": "form", "expires": self.clock() + 900}
        with self.store.transaction() as tx:
            tx.put("website_signin", record_id(cookie), value, value["expires"], replace=False)
        return cookie

    def _locked(self, tx, cookie):
        if not valid_cookie(cookie):
            raise SignInFault()
        value = tx.get("website_signin", record_id(cookie))
        if not value:
            raise SignInFault()
        return value

    def view(self, cookie):
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
        if value["phase"] == "form":
            self.privacy_document()
        return {**{key: value[key] for key in ("csrf", "locale", "phase")}, "email": value.get("email", "")}

    def start(self, cookie, csrf, email, group_code, captcha_token, source):
        self.privacy_document()
        try:
            email = normalized_email(email)
            source = str(ipaddress.ip_address(source))
        except (ValueError, TrialFault):
            raise SignInFault("sign_in_request_invalid") from None
        if (not valid_cookie(csrf) or not isinstance(group_code, str) or len(group_code) > 100
                or not isinstance(captcha_token, str) or not 1 <= len(captcha_token) <= 2048
                or re.search(r"[\s\x00-\x1f]", captcha_token)):
            raise SignInFault("sign_in_human_required")
        policy = self.policy(email)
        if not policy["web_trial_mode"] or not self.site_key:
            raise SignInFault("sign_in_unavailable")
        verifier = secrets.token_urlsafe(48)
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
            if value["phase"] != "form" or not secrets.compare_digest(value["csrf"], csrf):
                raise SignInFault()
            # Evaluate every limiter and commit increments on rejection, shared
            # across replicas. A network is a rate bucket, never a person ID.
            checks = [tx.allow(record_id("email-global"), 100, 60),
                      tx.allow(self._rate_id("email", email), 1, 60),
                      tx.allow(self._rate_id("source", source), 20, 60),
                      tx.allow(self._rate_id("human", captcha_token), 1, 600)]
            allowed = all(checks)
            if allowed:
                value.update(phase="sent", email=email, verifier=verifier,
                             group=group_code or value.get("group"))
                tx.put("website_signin", record_id(cookie), value, value["expires"])
        if not allowed:
            raise SignInFault("sign_in_rate_limited")
        # Same outward response for unavailable signup, a blocked new domain,
        # and an email accepted by Auth. Known accounts can still sign in.
        try:
            self.provider.send_website_email(email, value["state"], pkce_challenge(verifier),
                                             captcha_token, create_user=policy["create_user"], send_allowed=policy["send_allowed"])
        except AuthFault as error:
            codes = {"authentication_human_required": "sign_in_human_required",
                     "authentication_human_unavailable": "sign_in_unavailable",
                     "authentication_rate_limited": "sign_in_rate_limited"}
            if error.code != "authentication_rejected":
                raise SignInFault(codes.get(error.code, "sign_in_unavailable")) from None

    def callback(self, cookie, state, auth_code):
        if (not isinstance(state, str) or not re.fullmatch(r"[a-f0-9]{64}", state)
                or not isinstance(auth_code, str) or not re.fullmatch(r"[A-Za-z0-9_-]{10,512}", auth_code)):
            raise SignInFault()
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
            if value["phase"] != "sent" or not secrets.compare_digest(value["state"], state):
                raise SignInFault()
            # A scanner or another browser cannot consume the initiating flow.
            value.update(phase="confirm", auth_code=auth_code)
            tx.put("website_signin", record_id(cookie), value, value["expires"])

    def finish(self, cookie, csrf):
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
            if value["phase"] != "confirm" or not valid_cookie(csrf) or not secrets.compare_digest(value["csrf"], csrf):
                raise SignInFault()
            code, verifier = value.pop("auth_code"), value.pop("verifier")
            value["phase"] = "exchanging"
            tx.put("website_signin", record_id(cookie), value, value["expires"])
        # Consume before network I/O. Never retry an uncertain rotating exchange.
        bootstrap = self.provider.exchange_desktop(code, verifier, value["email"])
        try:
            browser = self.provider.create_browser_session(bootstrap.access_token)
            if browser.user_id != bootstrap.user_id:
                raise AuthFault("authentication_rejected")
        finally:
            try:
                self.provider.logout_local(bootstrap.access_token)
            except AuthFault:
                pass
        with self.store.transaction() as tx:
            session_cookie = self.sessions.issue(tx, browser, value["locale"])
            tx.put("website_trial", record_id(session_cookie), {"group": value.get("group"),
                   "general": False, "result": None}, self.clock() + 900, account_id=browser.user_id)
            tx.delete("website_signin", record_id(cookie))
        return session_cookie

    def start_plan_change(self, session_cookie, csrf, group_code):
        context = self.sessions.read(session_cookie)
        if not self.sessions.csrf_matches(context, csrf):
            raise SignInFault("sign_in_request_invalid")
        if not isinstance(group_code, str) or not 0 <= len(group_code) <= 100:
            raise TrialFault("trial_group_unavailable")
        with self.store.transaction() as tx:
            current = tx.get("website_trial", record_id("plan-change:" + session_cookie))
            if current and current.get("accepted_at") and not current.get("rejected") and not current.get("result"):
                # An uncertain transfer must be retried with its original review.
                raise TrialFault("trial_transfer_conflict")
            tx.put("website_trial", record_id("plan-change:" + session_cookie), {"group": group_code, "general": False},
                   self.clock() + 900, account_id=context.user_id)

    def preview(self, session_cookie, *, plan_change=False, source=None):
        purpose = "website_trial"
        review_key = record_id("plan-change:" + session_cookie) if plan_change else record_id(session_cookie)
        context = self.sessions.read(session_cookie)
        with self.store.transaction() as tx:
            current = tx.get(purpose, review_key) or {"group": None, "general": False}
        if current.get("result"):
            return context, current["result"]
        if current.get("accepted_at"):
            # Retry the exact approved operation after an uncertain outcome;
            # a reload cannot silently replace its plan/version or consent time.
            return context, {**current["preview"], "review_id": current["action"]}
        requested_group, requested_general = current["group"], current["general"]
        preview = self.trials.preview(context.access_token, requested_group, general=requested_general, **({"source": source} if source is not None else {}))
        if preview["state"] == "existing_account":
            return context, preview
        if plan_change:
            if preview["state"] != "trial_transfer_available":
                raise TrialFault("trial_plan_change_unavailable")
            offers = [offer for offer in preview["offers"] if offer["selection"] == "group"]
            if not offers:
                raise TrialFault("trial_plan_change_unavailable")
            preview = {**preview, "offers": offers, "choice_required": False}
        # Legal URLs point to the exact approved versions; absent/stale content
        # must not be represented as consent. Existing login needs no new consent.
        for kind in ("terms", "privacy"):
            if self.legal.get(kind, {}).get("version") != preview[kind + "_version"]:
                raise TrialFault("trial_terms_unavailable")
        preview = {**preview, "legal": {kind: dict(self.legal[kind]) for kind in ("terms", "privacy")}}
        with self.store.transaction() as tx:
            current = tx.get(purpose, review_key) or current
            if current.get("result"):
                return context, current["result"]
            if current.get("accepted_at"):
                return context, {**current["preview"], "review_id": current["action"]}
            if current.get("group") != requested_group or current.get("general") != requested_general:
                raise TrialFault("trial_transfer_conflict")
            if current.get("preview") != preview:
                current["action"] = str(uuid4())
            current.update(preview=preview)
            tx.put(purpose, review_key, current, self.clock() + 900, account_id=context.user_id)
        return context, {**preview, "review_id": current["action"]}

    def general(self, session_cookie, csrf):
        context = self.sessions.read(session_cookie)
        if not self.sessions.csrf_matches(context, csrf):
            raise SignInFault("sign_in_request_invalid")
        with self.store.transaction() as tx:
            current = tx.get("website_trial", record_id(session_cookie))
            if current and current.get("accepted_at") and not current.get("rejected") and not current.get("result"):
                raise SignInFault("sign_in_request_invalid")
            tx.put("website_trial", record_id(session_cookie), {"group": None, "general": True},
                   self.clock() + 900, account_id=context.user_id)

    def review_again(self, session_cookie, csrf):
        context = self.sessions.read(session_cookie)
        if not self.sessions.csrf_matches(context, csrf):
            raise SignInFault("sign_in_request_invalid")
        with self.store.transaction() as tx:
            current = tx.get("website_trial", record_id(session_cookie))
            if not current or not current.get("rejected") or current.get("result"):
                raise SignInFault("sign_in_request_invalid")
            tx.put("website_trial", record_id(session_cookie), {"group": current["group"], "general": current["general"]},
                   self.clock() + 900, account_id=context.user_id)

    def activate(self, session_cookie, csrf, selection, consent, review_id, *, plan_change=False, source=None):
        purpose = "website_trial"
        review_key = record_id("plan-change:" + session_cookie) if plan_change else record_id(session_cookie)
        context = self.sessions.read(session_cookie)
        if not self.sessions.csrf_matches(context, csrf) or consent != "yes":
            raise TrialFault("trial_terms_required")
        with self.store.transaction() as tx:
            current = tx.get(purpose, review_key)
            if not current or "preview" not in current or review_id != current.get("action"):
                raise TrialFault("trial_terms_required")
            if current.get("result"):
                return current["result"]
            if plan_change and (current["preview"]["state"] != "trial_transfer_available" or selection != "group"):
                raise TrialFault("trial_plan_change_unavailable")
            offers = current["preview"]["offers"]
            offer = next((item for item in offers if item["selection"] == selection), None)
            if not offer:
                raise TrialFault("trial_choice_required")
            if current.get("selection", selection) != selection:
                raise TrialFault("trial_choice_required")
            # Stable operation/consent time survives an unknown database outcome.
            current.update(selection=selection, accepted_at=current.get("accepted_at") or self.clock())
            tx.put(purpose, review_key, current, self.clock() + 900, account_id=context.user_id)
        preview = current["preview"]
        transfer = preview["state"] == "trial_transfer_available"
        perform = self.trials.transfer if transfer else self.trials.activate
        try:
            result = perform(context.access_token, action_id=current["action"], offer=offer,
                terms_version=preview["terms_version"], privacy_version=preview["privacy_version"],
                accepted_at=datetime.fromtimestamp(current["accepted_at"], timezone.utc), group_code=current["group"],
                **({"current": preview["current"]} if transfer else {}), **({"source": source} if source is not None else {}))
        except TrialFault as error:
            if error.code in {"trial_transfer_conflict", "plan_revision_conflict", "trial_group_unavailable", "trial_invitation_unavailable",
                              "trial_offer_unavailable", "plan_unavailable", "trial_terms_required", "trial_signup_closed"}:
                with self.store.transaction() as tx:
                    latest = tx.get(purpose, review_key)
                    if latest and latest.get("action") == current["action"] and not latest.get("result"):
                        latest["rejected"] = True
                        tx.put(purpose, review_key, latest, self.clock() + 900, account_id=context.user_id)
                        error.review_allowed = True
            raise
        if result["state"] in {"trial_activated", "trial_transferred"}:
            result = {**result, "plan_name": offer["name"]}
        with self.store.transaction() as tx:
            latest = tx.get(purpose, review_key)
            if latest and latest.get("action") == current["action"]:
                latest["result"] = result
                tx.put(purpose, review_key, latest, self.clock() + 900, account_id=context.user_id)
        return result
