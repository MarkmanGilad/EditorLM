"""Browser-owned email PKCE; confirmed identity and trial consent stay server-side."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import logging
import math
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
from legal_documents import credit_document_ready


# Email-code entry. One flow allows a few guesses; resend never resets them.
CODE_ATTEMPTS = 5
FLOW_SECONDS = 900
# Auth limits each endpoint per IP with a token bucket: burst 30, refilled at
# the configured rate per 5 minutes (supabase/auth apilimiter). Code checks and
# resends leave from the service address, so they share one bucket per
# endpoint for all users. A fixed local window admits up to twice its limit
# around a boundary, so a limit of at most 15 per 300 seconds can never exceed
# a 30 burst. Keep these at or below that bound.
PROVIDER_SAFE_LIMIT = 15
VERIFY_GLOBAL = (12, 300)
VERIFY_SOURCE = (10, 300)
VERIFY_EMAIL = (10, 300)
# Website sends (/otp) share one provider bucket. With code entry enabled,
# first sends and resends together stay within SEND_GLOBAL. A resend also
# stays within RESEND_GLOBAL and never runs once RESEND_RESERVE sends were
# used in the window, so first sign-ins keep the rest of the budget.
SEND_GLOBAL = (15, 300)
RESEND_GLOBAL = (5, 300)
RESEND_RESERVE = (10, 300)
# An in-progress resend fences the link and code entry for at most this long;
# afterwards a resend whose final write was lost counts as finished.
SENDING_SECONDS = 120


class WebsiteSignIn:
    def __init__(self, store, provider, sessions, trials, rate_key, *, site_key=None, legal=None, clock=time.time,
                 code_entry=False, verify_global=VERIFY_GLOBAL):
        if len(rate_key) < 32:
            raise ValueError("sign_in_rate_key_invalid")
        if site_key is not None and not re.fullmatch(r"[A-Za-z0-9_-]{10,100}", site_key):
            raise ValueError("sign_in_human_configuration_invalid")
        if type(code_entry) is not bool:
            raise ValueError("sign_in_code_configuration_invalid")
        self.store, self.provider, self.sessions, self.trials = store, provider, sessions, trials
        self.rate_key, self.site_key, self.legal, self.clock = rate_key, site_key, legal or {}, clock
        # Off until the email templates show a code. The link flow is unchanged either way.
        self.code_entry, self.verify_global = code_entry, verify_global

    def policy(self, email=None):
        try:
            from desktop_policy import public_desktop
            query = ("select editorlm_web.desktop_signin_policy(%s)" if public_desktop()
                     and getattr(self.store, 'ledger_unit', 'tokens') == 'microcredits'
                     else "select editorlm_web.signin_policy(%s)")
            with self.store.transaction() as tx:
                value = tx.connection.execute(query, (email,)).fetchone()[0]
            if not isinstance(value, dict) or any(type(value.get(k)) is not bool for k in (
                    "web_trial_mode", "registration_open", "send_allowed", "create_user")):
                raise SignInFault("sign_in_unavailable")
            from desktop_policy import unified_trial
            import os
            if unified_trial() and os.environ.get('EDITORLM_PUBLIC_TRIAL_SANDBOX') == 'true':
                allowed = {entry.strip().casefold() for entry in os.environ.get('EDITORLM_PUBLIC_TRIAL_TEST_EMAILS','').split(',') if entry.strip()}
                value = dict(value)
                if not allowed: value['registration_open'] = False
                if value['create_user'] and (email is None or email.casefold() not in allowed):
                    value.update(send_allowed=False,create_user=False)
            return value
        except (psycopg.Error, TypeError, IndexError):
            raise SignInFault("sign_in_unavailable") from None

    def _rate_id(self, kind, value):
        return hmac.new(self.rate_key, (kind + ":" + value).encode(), hashlib.sha256).hexdigest()

    def privacy_document(self):
        document = self.legal.get("privacy")
        if not isinstance(document, dict) or not document.get("url") or not document.get("version"):
            raise SignInFault("sign_in_unavailable")
        if getattr(self.trials, "ledger_unit", "tokens") == "microcredits" and not credit_document_ready(document):
            raise SignInFault("sign_in_unavailable")
        return document

    def open(self, locale="en", group_code=None, *, registration=False):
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
                 "phase": "form", "registration": registration, "expires": self.clock() + 900}
        with self.store.transaction() as tx:
            tx.put("website_signin", record_id(cookie), value, value["expires"], replace=False)
        return cookie

    def _locked(self, tx, cookie):
        if not valid_cookie(cookie):
            logging.getLogger(__name__).warning("website_signin_cookie_missing")
            raise SignInFault()
        value = tx.get("website_signin", record_id(cookie))
        if not value:
            logging.getLogger(__name__).warning("website_signin_record_missing_or_expired")
            raise SignInFault()
        return value

    def _phase(self, value):
        """A resend that outlived its fence finished without its final write."""
        if value["phase"] == "sending" and self.clock() >= value.get("sending_until", 0):
            return "sent"
        return value["phase"]

    @staticmethod
    def _code_problem(value):
        if value.get("code_attempts", 0) >= CODE_ATTEMPTS:
            return "code_locked"
        if value.get("code_closed"):
            return "code_uncertain"
        return None

    def has_pending_code(self, cookie):
        """A second desktop launch can resume the same browser's pending verification."""
        if not self.code_entry or not valid_cookie(cookie):
            return False
        with self.store.transaction() as tx:
            value = tx.get("website_signin", record_id(cookie))
        return bool(value and self._phase(value) == "sent" and not self._code_problem(value))

    def view(self, cookie):
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
            resend_after = 0
            if self.code_entry and value.get("email"):
                for identifier, limit in [(self._rate_id("email", value["email"]), 1),
                                          (record_id("website-sends"), RESEND_RESERVE[0]),
                                          (record_id("website-resends"), RESEND_GLOBAL[0])]:
                    count, remaining = tx.rate_read(identifier)
                    if count >= limit:
                        resend_after = max(resend_after, remaining)
        if value["phase"] == "form":
            self.privacy_document()
        return {"csrf": value["csrf"], "locale": value["locale"], "phase": self._phase(value),
                "flow_seconds": max(0, math.ceil(value["expires"] - self.clock())),
                "code_problem": self._code_problem(value),
                "email": value.get("email", value.get("form_email", "")), "registration": value.get("registration", False),
                "send_after": max(0, math.ceil(value.get("send_retry_until", 0) - self.clock())),
                "send_retry_email": value.get("send_retry_email", ""), "resend_after": resend_after}

    def _send_limits(self, tx, email, source, captcha_token, *, initial):
        buckets = [("email", self._rate_id("email", email), 1, 60),
                   ("source", self._rate_id("source", source), 20, 60),
                   ("human", self._rate_id("human", captcha_token), 1, 600)]
        if initial:
            buckets.insert(0, ("global", record_id("email-global"), 100, 60))
        rejected = [(kind, identifier) for kind, identifier, limit, seconds in buckets
                    if not tx.allow(identifier, limit, seconds)]
        # A fresh human check can replace a used token immediately. Do not tell
        # the user to wait its ten-minute replay-protection lifetime.
        waits = [tx.rate_read(identifier)[1] for kind, identifier in rejected if kind != "human"]
        return not rejected, max(waits, default=60), any(kind not in {"email", "human"} for kind, _ in rejected)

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
            allowed, retry_after, shared = self._send_limits(tx, email, source, captcha_token, initial=True)
            if allowed and self.code_entry:
                # After the request's own limits: the service-wide provider budget.
                allowed = tx.allow(record_id("website-sends"), *SEND_GLOBAL)
                if not allowed:
                    retry_after, shared = tx.rate_read(record_id("website-sends"))[1], True
            if not allowed:
                value.update(form_email=email, send_retry_until=self.clock() + retry_after,
                             send_retry_email="" if shared else email)
                tx.put("website_signin", record_id(cookie), value, value["expires"])
            if allowed:
                value.update(phase="sent", email=email, verifier=verifier,
                             group=group_code or value.get("group"))
                if self.code_entry:
                    # Time spent on the form must not shorten time to use the email.
                    value["expires"] = self.clock() + FLOW_SECONDS
                tx.put("website_signin", record_id(cookie), value, value["expires"])
        if not allowed:
            raise SignInFault("sign_in_rate_limited", retry_after=retry_after)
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
            if value["phase"] == "sending" and self._phase(value) == "sending":
                # A resend is in progress (code entry only); its email is not out yet.
                raise SignInFault("sign_in_busy")
            if self._phase(value) != "sent" or not secrets.compare_digest(value["state"], state):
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
        return self._complete(cookie, value, bootstrap)

    def _complete(self, cookie, value, session):
        """Keep the verified email session on the website for first-party consent and MFA."""
        try:
            with self.store.transaction() as tx:
                session_cookie = self.sessions.issue(tx, session, value["locale"], email_session=True)
                tx.put("website_trial", record_id(session_cookie), {"group": value.get("group"),
                       "general": False, "result": None}, self.clock() + 900, account_id=session.user_id)
                tx.delete("website_signin", record_id(cookie))
            return session_cookie
        except Exception as error:
            # If persistence failed, no browser received this new session.
            try:
                self.provider.logout_local(session.access_token)
            except AuthFault:
                pass
            if isinstance(error, psycopg.Error):
                raise AuthFault("authentication_unavailable") from None
            raise

    def _human(self, csrf, captcha_token):
        if (not valid_cookie(csrf) or not isinstance(captcha_token, str) or not 1 <= len(captcha_token) <= 2048
                or re.search(r"[\s\x00-\x1f]", captcha_token)):
            raise SignInFault("sign_in_human_required")

    def verify_code(self, cookie, csrf, code, source):
        """Complete the waiting flow with the code from its email, in this same browser."""
        if not self.code_entry:
            raise SignInFault("sign_in_unavailable")
        try:
            source = str(ipaddress.ip_address(source))
        except ValueError:
            raise SignInFault("sign_in_request_invalid") from None
        if isinstance(code, str) and re.fullmatch(r"[0-9]{4}-[0-9]{4}", code):
            code = code.replace("-", "")
        if not isinstance(code, str) or not re.fullmatch(r"[0-9]{8}", code):
            raise SignInFault("sign_in_code_invalid")
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
            if not valid_cookie(csrf) or not secrets.compare_digest(value["csrf"], csrf):
                logging.getLogger(__name__).warning("website_signin_form_replaced")
                raise SignInFault()
            if self._phase(value) != "sent":
                # Completed by the link, already verifying, or resending.
                raise SignInFault("sign_in_code_unavailable")
            if value.get("code_closed"):
                raise SignInFault("sign_in_code_uncertain")
            if value.get("code_attempts", 0) >= CODE_ATTEMPTS:
                raise SignInFault("sign_in_code_locked")
            # Commit increments, including rejections, across replicas. Only a
            # request that passed its own source and email limits spends the
            # shared service budget, so one client cannot exhaust it for all.
            allowed = (tx.allow(self._rate_id("verify-source", source), *VERIFY_SOURCE)
                       and tx.allow(self._rate_id("verify-email", value["email"]), *VERIFY_EMAIL)
                       and tx.allow(record_id("verify-global"), *self.verify_global))
            if allowed:
                # Count the guess and lock the flow before network I/O.
                value.update(phase="verifying", code_attempts=value.get("code_attempts", 0) + 1)
                tx.put("website_signin", record_id(cookie), value, value["expires"])
        if not allowed:
            raise SignInFault("sign_in_rate_limited")
        try:
            bootstrap = self.provider.verify_email_code(value["email"], code)
        except AuthFault as error:
            uncertain = error.code not in {"authentication_code_rejected", "authentication_rate_limited"}
            limited = error.code == "authentication_rate_limited"
            with self.store.transaction() as tx:
                current = tx.get("website_signin", record_id(cookie))
                if current and current["phase"] == "verifying":
                    current["phase"] = "sent"
                    if uncertain:
                        # Unknown outcome: never resubmit a code in this flow. The
                        # email link stays usable; Auth alone decides whether it
                        # is still valid, so a lost success cannot complete twice.
                        current["code_closed"] = True
                    elif limited:
                        current["code_attempts"] = max(0, current["code_attempts"] - 1)
                    tx.put("website_signin", record_id(cookie), current, current["expires"])
            if uncertain:
                raise SignInFault("sign_in_code_uncertain") from None
            raise SignInFault("sign_in_rate_limited" if limited else "sign_in_code_invalid") from None
        value.pop("verifier", None)
        return self._complete(cookie, value, bootstrap)

    def resend(self, cookie, csrf, captcha_token, source):
        """Send the waiting flow's email again: new human check, same limits, same flow."""
        if not self.code_entry:
            raise SignInFault("sign_in_unavailable")
        self.privacy_document()
        try:
            source = str(ipaddress.ip_address(source))
        except ValueError:
            raise SignInFault("sign_in_request_invalid") from None
        self._human(csrf, captcha_token)
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
        if self._phase(value) != "sent" or not secrets.compare_digest(value["csrf"], csrf):
            raise SignInFault()
        policy = self.policy(value["email"])
        if not policy["web_trial_mode"] or not self.site_key:
            raise SignInFault("sign_in_unavailable")
        with self.store.transaction() as tx:
            value = self._locked(tx, cookie)
            if self._phase(value) != "sent" or not secrets.compare_digest(value["csrf"], csrf):
                raise SignInFault()
            # Per-flow limits first; only then spend the shared provider budget.
            allowed, retry_after, _ = self._send_limits(tx, value["email"], source, captcha_token, initial=False)
            if allowed:
                # An expired window still holds its last count in PostgreSQL.
                busy, remaining = tx.rate_read(record_id("website-sends"), lock=True)
                busy = busy if remaining > 0 else 0
                allowed = (busy < RESEND_RESERVE[0]
                           and tx.allow(record_id("website-resends"), *RESEND_GLOBAL)
                           and tx.allow(record_id("website-sends"), *SEND_GLOBAL))
                if not allowed:
                    retry_after = max(tx.rate_read(record_id("website-sends"))[1],
                                      tx.rate_read(record_id("website-resends"))[1], 1)
            if allowed:
                # Fence the link callback and code entry while the new email is sent.
                sending = secrets.token_hex(16)
                value.update(phase="sending", sending=sending, sending_until=self.clock() + SENDING_SECONDS)
                tx.put("website_signin", record_id(cookie), value, value["expires"])
        if not allowed:
            raise SignInFault("sign_in_rate_limited", retry_after=retry_after)
        # Same state and PKCE challenge: the new link completes this flow, and
        # Auth replaces the previous email's token when it sends a new one.
        failure = None
        try:
            self.provider.send_website_email(value["email"], value["state"], pkce_challenge(value["verifier"]),
                                             captcha_token, create_user=policy["create_user"], send_allowed=policy["send_allowed"])
        except AuthFault as error:
            codes = {"authentication_human_required": "sign_in_human_required",
                     "authentication_human_unavailable": "sign_in_unavailable",
                     "authentication_rate_limited": "sign_in_rate_limited"}
            if error.code != "authentication_rejected":
                failure = codes.get(error.code, "sign_in_unavailable")
        with self.store.transaction() as tx:
            current = tx.get("website_signin", record_id(cookie))
            # Only this resend's own fence; a link opened after the fence expired wins.
            if current and current["phase"] == "sending" and current.get("sending") == sending:
                current["phase"] = "sent"
                if failure is None:
                    current["expires"] = self.clock() + FLOW_SECONDS
                    # The new email replaces the uncertain code at Auth; code
                    # entry may resume. Guess counts are never reset.
                    current.pop("code_closed", None)
                tx.put("website_signin", record_id(cookie), current, current["expires"])
        if failure:
            raise SignInFault(failure)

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
            if (self.legal.get(kind, {}).get("version") != preview[kind + "_version"]
                    or getattr(self.trials, "ledger_unit", "tokens") == "microcredits"
                    and not credit_document_ready(self.legal.get(kind))):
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
            if getattr(self.trials, "ledger_unit", "tokens") == "microcredits":
                documents = current["preview"].get("legal", {})
                if any(not credit_document_ready(documents.get(kind))
                       or documents[kind]["version"] != current["preview"][kind + "_version"]
                       for kind in ("terms", "privacy")):
                    raise TrialFault("trial_terms_unavailable")
                # A first submission must still match the documents reviewed.
                # Preserve accepted consent on an uncertain activation retry.
                if not current.get("accepted_at") and any(
                        documents[kind] != self.legal.get(kind) for kind in ("terms", "privacy")):
                    raise TrialFault("trial_terms_unavailable")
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
