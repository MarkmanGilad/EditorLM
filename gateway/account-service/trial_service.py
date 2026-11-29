"""Verified Auth identity to narrow account-web trial functions, never worker RPCs."""
from __future__ import annotations

from datetime import datetime, timezone
import logging
import hashlib
import hmac
import ipaddress
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from auth_provider import AuthFault
from secret_records import record_id
from trial_identity import TrialFault, TrialIdentity, group_code_hash, normalized_email
from credit_values import credit_units


TRIAL_ERRORS = {"account_unverified", "account_inactive", "trial_signup_closed", "trial_terms_required",
                "trial_choice_required", "trial_group_unavailable", "trial_invitation_unavailable", "trial_offer_unavailable", "plan_unavailable",
                "plan_revision_conflict", "trial_transfer_conflict", "trial_identity_unavailable", "trial_identity_key_changed", "trial_identity_key_missing"}


def _uuid(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError()
    return value


def _version(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 120:
        raise ValueError()
    return value


def _offer(value, *, credits=False):
    original = value
    if credits:
        if not isinstance(value, dict) or "tokens" in value:
            raise ValueError()
        value = value | {"tokens": credit_units(value.get("credit_units"))}
    if (not isinstance(value, dict) or type(value.get("revision")) is not int or value["revision"] < 1
            or value.get("selection") not in {"default", "invitation", "group"}
            or type(value.get("tokens")) is not int or not 0 <= value["tokens"] <= 1000000000000
            or value.get("duration_unit") not in {"day", "month"} or type(value.get("duration_count")) is not int
            or not 1 <= value["duration_count"] <= 120 or not isinstance(value.get("capability_ids"), list)
            or len(value["capability_ids"]) > 100 or any(not isinstance(cap, str) or len(cap) > 120 for cap in value["capability_ids"])):
        raise ValueError()
    _uuid(value.get("plan_id")); _version(value.get("name"))
    if value.get("offer_id") is not None:
        _uuid(value["offer_id"])
    return original


def _transfer_context(value):
    if (not isinstance(value, dict) or type(value.get("revision")) is not int or value["revision"] < 1
            or type(value.get("transfer_sequence")) is not int or value["transfer_sequence"] < 0
            or not isinstance(value.get("capability_ids"), list)
            or len(value["capability_ids"]) > 100
            or any(not isinstance(cap, str) or len(cap) > 120 for cap in value["capability_ids"])):
        raise ValueError()
    _uuid(value.get("assignment_id")); _uuid(value.get("plan_id")); _version(value.get("name"))
    start, end = (datetime.fromisoformat(value[key].replace("Z", "+00:00")) for key in ("starts_at", "ends_at"))
    if start.tzinfo is None or end.tzinfo is None or end <= start:
        raise ValueError()
    return value


class TrialService:
    def __init__(self, store, provider, identity: TrialIdentity | None, *, rate_key=None, ledger_unit="tokens"):
        if ledger_unit not in {"tokens", "microcredits"}:
            raise ValueError("invalid_accounting_contract")
        self.ledger_unit = ledger_unit
        self.store, self.provider, self.identity = store, provider, identity
        self.rate_key = rate_key

    def _trial_query(self, action, count):
        name = {"preview": "preview_trial", "activate": "activate_trial", "transfer": "transfer_trial"}[action]
        if self.ledger_unit == "microcredits":
            name = name.replace("_trial", "_credit_trial")
            from desktop_policy import public_desktop
            if public_desktop() and action in {"preview", "activate"}:
                name = name.replace("_credit_trial", "_desktop_credit_trial")
        return "select editorlm_web." + name + "(" + ",".join(["%s"] * count) + ")"

    def _trial_result(self, result):
        if self.ledger_unit == "microcredits" and (
                not isinstance(result, dict) or result.get("balance_unit") != "microcredits"
                or result.get("units_per_credit") != "1000000" or "tokens" in result):
            raise TrialFault()
        return result

    def _user(self, access_token):
        try:
            user = self.provider.verified_user(access_token)
            if not isinstance(user, dict) or str(UUID(user["id"])) != user["id"] or not user.get("email_confirmed_at"):
                raise ValueError()
            normalized_email(user["email"])
            return user
        except AuthFault as error:
            raise TrialFault("account_unverified" if error.code in {"authentication_rejected", "authentication_session_rejected"}
                             else "trial_service_unavailable") from None
        except (KeyError, ValueError, TypeError):
            raise TrialFault("account_unverified") from None

    def _call(self, query, values):
        try:
            with self.store.transaction() as tx:
                row = tx.connection.execute(query, values).fetchone()
            if not row or not isinstance(row[0], dict):
                raise TrialFault()
            return row[0]
        except psycopg.Error as error:
            code = error.diag.message_primary
            if code in {"trial_identity_unavailable", "trial_identity_key_missing", "trial_identity_key_changed"}:
                self._report_identity_failure(code)
            raise TrialFault(code if code in TRIAL_ERRORS else "trial_service_unavailable") from None

    def _report_identity_failure(self, code):
        try:
            with self.store.transaction() as tx:
                tx.connection.execute("select editorlm_web.report_trial_identity_failure(%s)", (code,))
        except psycopg.Error:
            # A database outage cannot turn a failed eligibility check into a
            # grant. Log only a fixed operator signal, never the DB diagnostic.
            logging.getLogger(__name__).error("trial_identity_alert_unavailable")

    def group_code_alert(self):
        with self.store.transaction() as tx:
            count, wait = tx.rate_read(record_id("trial-group-global-v2"))
        return {"failures": count, "retry_after": wait, "emergency": count >= 3000} if count >= 300 else None

    def _checked_call(self, user, code, source, query, values, index):
        if code is None:
            return self._call(query, values)
        try:
            address = ipaddress.ip_address(source)
            if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
                address = address.ipv4_mapped
            if not isinstance(self.rate_key, bytes) or len(self.rate_key) < 32:
                raise ValueError()
            network = hmac.new(self.rate_key, ("trial-group-source:" + str(address)).encode("ascii"), hashlib.sha256).hexdigest()
        except (ValueError, TypeError):
            raise TrialFault() from None
        buckets = [(record_id("trial-group-account:" + user["id"]), 10, 900, "account"),
                   (record_id("trial-group-daily:" + user["id"]), 30, 86400, "account_daily"),
                   (network, 30, 3600, "network"),
                   (record_id("trial-group-global-v2"), 3000, 3600, "emergency")]
        failure, result, alert = None, None, None
        try:
            # Lock all buckets in stable order, across validation and recording.
            # A caught rejection commits its counters; outages never spend them.
            with self.store.transaction() as tx:
                statuses = [(bucket, tx.rate_status(bucket[0])) for bucket in sorted(buckets)]
                blocked = [(bucket, state) for bucket, state in statuses if state[0] >= bucket[1]]
                if blocked:
                    bucket, state = max(blocked, key=lambda item: item[1][1])
                    failure = TrialFault("trial_group_rate_limited")
                    failure.retry_after, failure.rate_scope = state[1], bucket[3]
                else:
                    try:
                        digest = group_code_hash(code)
                        params = list(values)
                        params[index] = digest
                        result = self._call(query, tuple(params))
                    except TrialFault as error:
                        failure = error
                        if error.code == "trial_group_unavailable":
                            for identifier, limit, seconds, scope in buckets:
                                tx.allow(identifier, limit, seconds)
                            count, _ = tx.rate_read(record_id("trial-group-global-v2"))
                            if count in {300, 3000}:
                                alert = "trial_group_emergency" if count == 3000 else "trial_group_attack_alert"
        except psycopg.Error:
            raise TrialFault() from None
        if alert:
            # One fixed signal per threshold/window, no codes, IPs or identities.
            logging.getLogger(__name__).warning(alert)
        if failure:
            raise failure
        return result

    def preview(self, access_token, group_code=None, *, general=False, source=None):
        user = self._user(access_token)
        if type(general) is not bool:
            raise TrialFault("trial_choice_required")
        result = self._trial_result(self._checked_call(user, group_code, source, self._trial_query("preview", 4),
                            (user["id"], user["email"], None, general), 2))
        if result.get("state") == "existing_account":
            return {"state": "existing_account"}
        from desktop_policy import sandbox_trial_email
        if not sandbox_trial_email(user["email"]):
            raise TrialFault("trial_signup_closed")
        try:
            if (result.get("state") not in {"trial_available", "trial_transfer_available"} or not isinstance(result.get("offers"), list)
                    or not 1 <= len(result["offers"]) <= 2 or type(result.get("choice_required")) is not bool
                    or result["choice_required"] != (len(result["offers"]) > 1)):
                raise ValueError()
            for offer in result["offers"]:
                _offer(offer, credits=self.ledger_unit == "microcredits")
            if result["state"] == "trial_transfer_available":
                _transfer_context(result.get("current"))
                if any(offer["selection"] == "default" for offer in result["offers"]):
                    raise ValueError()
            _version(result.get("terms_version")); _version(result.get("privacy_version"))
        except (ValueError, TypeError, KeyError, AttributeError):
            raise TrialFault() from None
        return result

    def transfer(self, access_token, *, action_id, offer, current, terms_version, privacy_version, accepted_at, group_code=None, source=None):
        user = self._user(access_token)
        try:
            _uuid(action_id); _offer(offer, credits=self.ledger_unit == "microcredits"); _transfer_context(current)
            _version(terms_version); _version(privacy_version)
            if offer["selection"] not in {"invitation", "group"} or not isinstance(accepted_at, datetime) or accepted_at.tzinfo is None:
                raise ValueError()
        except (KeyError, TypeError, ValueError, AttributeError):
            raise TrialFault("trial_terms_required") from None
        # No eligibility secret or new grant: only a still-current, explicitly
        # approved trial assignment can change its professional access.
        result = self._trial_result(self._checked_call(user, group_code, source, self._trial_query("transfer", 11),
            (user["id"], user["email"], action_id, offer["selection"], None, offer["plan_id"],
             offer["revision"], Jsonb(current), terms_version, privacy_version, accepted_at.astimezone(timezone.utc)), 4))
        try:
            granted = credit_units(result.get("credit_units")) if self.ledger_unit == "microcredits" else result.get("tokens")
        except ValueError:
            raise TrialFault() from None
        if (result.get("state") != "trial_transferred" or type(granted) is not int or granted != 0
            or result.get("assignment_id") != current["assignment_id"] or result.get("plan_id") != offer["plan_id"]
            or type(result.get("revision")) is not int or result.get("revision") != offer["revision"] or result.get("starts_at") != current["starts_at"]
            or result.get("ends_at") != current["ends_at"]):
            raise TrialFault()
        return result

    def activate(self, access_token, *, action_id, offer, terms_version, privacy_version, accepted_at, group_code=None, source=None):
        user = self._user(access_token)
        from desktop_policy import sandbox_trial_email, public_desktop, unified_trial
        if self.ledger_unit == "microcredits" and public_desktop() and not unified_trial():
            # The activation RPC locks and checks the current offer's exact legal
            # versions. A stale shared/cloud offer cannot enroll a desktop visitor.
            if not (isinstance(terms_version, str) and terms_version.startswith("desktop-trial-terms-")
                    and isinstance(privacy_version, str) and privacy_version.startswith("desktop-trial-privacy-")):
                raise TrialFault("trial_terms_required")
        if not sandbox_trial_email(user["email"]):
            raise TrialFault("trial_signup_closed")
        try:
            if self.ledger_unit == "microcredits":
                _offer(offer, credits=True)
            action_id = str(UUID(action_id))
            plan_id = str(UUID(offer["plan_id"]))
            revision = offer["revision"]
            if type(revision) is not int or revision < 1 or offer["selection"] not in {"default", "invitation", "group"}:
                raise ValueError()
            if not isinstance(accepted_at, datetime) or accepted_at.tzinfo is None:
                raise ValueError()
            if not all(isinstance(v, str) and 1 <= len(v) <= 120 for v in (terms_version, privacy_version)):
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise TrialFault("trial_terms_required") from None
        # Existing-account login uses preview and never needs these secrets.
        # New activation cannot fall back to another key or an unkeyed digest.
        if self.identity is None:
            self._report_identity_failure("trial_identity_unavailable")
            raise TrialFault("trial_identity_unavailable")
        identities = self.identity.verified_identity(user["email"])
        result = self._trial_result(self._checked_call(user, group_code, source, self._trial_query("activate", 12),
                            (user["id"], user["email"], action_id, offer["selection"], None, plan_id,
                             revision, terms_version, privacy_version, accepted_at.astimezone(timezone.utc), Jsonb(identities), self.identity.active_key), 4))
        if result.get("state") in {"existing_account", "trial_already_used", "trial_not_available"}:
            return {"state": result["state"]}
        try:
            granted = credit_units(result.get("credit_units")) if self.ledger_unit == "microcredits" else result.get("tokens")
            if result.get("state") != "trial_activated" or type(granted) is not int or granted < 0:
                raise ValueError()
            if self.ledger_unit == "microcredits" and (granted != credit_units(offer["credit_units"])
                    or result.get("plan_id") != plan_id or result.get("revision") != revision):
                raise ValueError()
            _uuid(result.get("assignment_id")); _uuid(result.get("plan_id"))
            if type(result.get("revision")) is not int or result["revision"] < 1:
                raise ValueError()
            start, end = (datetime.fromisoformat(result[key].replace("Z", "+00:00")) for key in ("starts_at", "ends_at"))
            if start.tzinfo is None or end.tzinfo is None or end <= start:
                raise ValueError()
        except (KeyError, TypeError, ValueError, AttributeError):
            raise TrialFault() from None
        return result
