"""User-authorized accounting RPCs. No balance-table or service-role authority."""
from __future__ import annotations

import json
import re
from datetime import datetime
from decimal import Decimal
from urllib.parse import urlsplit
from uuid import UUID

import httpx

from auth_provider import _token, validate_publishable_key
from trial_identity import group_code_hash, normalized_email, TrialFault

PLAN_ACTIONS = {
    "enable_trials": ("admin_enable_editorlm_web_trials", {"terms_version", "privacy_version"}),
    "track": ("admin_put_editorlm_track", {"id", "name", "public", "active", "expected_revision"}),
    "plan": ("admin_put_editorlm_plan", {"id", "track_id", "name", "kind", "tokens", "duration_unit", "duration_count", "capability_ids", "public", "active", "expected_revision"}),
    "assign": ("admin_assign_editorlm_plan", {"account_id", "plan_id", "expected_revision"}),
    "extend": ("admin_extend_editorlm_trial", {"assignment_id", "expected_end", "new_end"}),
    "default": ("admin_set_editorlm_default_trial", {"plan_id"}),
    "fallback": ("admin_set_editorlm_legacy_fallback", {"enabled"}),
    "gift": ("admin_grant_editorlm_capability", {"account_id", "capability_id", "ends_at"}),
    "revoke_gift": ("admin_revoke_editorlm_capability_grant", {"grant_id"}),
    "tokens": ("admin_grant_editorlm_tokens", {"account_id", "tokens", "expires_at"}),
    "invitation": ("admin_create_editorlm_trial_invitation", {"email", "plan_id", "expires_at"}),
    "group": ("admin_create_editorlm_trial_group", {"name", "code", "plan_id", "expires_at", "max_redemptions"}),
    "revoke_offer": ("admin_revoke_editorlm_trial_offer", {"kind", "id", "expected_revision"}),
    "close_request": ("admin_close_editorlm_trial_request", {"request_id"}),
}
USER_FILTERS = ("all", "low_balance", "trial_ending", "never_used", "inactive", "expired", "suspended", "pending", "administrators")
USER_SORTS = ("created", "last_used", "used", "available", "trial_end")
USER_SUMMARY = ("registered", "registered_7d", "trial_started", "used_once", "active_7d", "trials_ending_7d",
                "pending_requests", "month_tokens", "month_cost_microusd")
PLAN_RPCS = {entry[0] for entry in PLAN_ACTIONS.values()} | {"admin_get_editorlm_plans", "admin_get_editorlm_plan_operation", "admin_get_editorlm_trial_offers", "admin_get_editorlm_trial_requests"}


class AccountFault(Exception):
    def __init__(self, code="account_service_unavailable"):
        super().__init__(code)
        self.code = code


def integer(value, *, minimum=0):
    if type(value) is not int or not minimum <= value <= 9223372036854775807:
        raise AccountFault("account_response_invalid")
    return value


def timestamp(value):
    try:
        if not isinstance(value, str) or len(value) > 40 or datetime.fromisoformat(value.replace("Z", "+00:00")).tzinfo is None:
            raise ValueError()
    except ValueError:
        raise AccountFault("account_response_invalid") from None
    return value


class AccountGateway:
    def __init__(self, rest_url, publishable_key, *, transport=None, local_test=False):
        url = urlsplit(rest_url)
        if not (rest_url == "https://kggaqypblwbpttlovtns.supabase.co/rest/v1"
                or local_test and url.scheme == "http" and url.hostname == "127.0.0.1" and url.path in {"", "/"}):
            raise AccountFault("account_configuration_invalid")
        if url.username or url.password or url.query or url.fragment:
            raise AccountFault("account_configuration_invalid")
        validate_publishable_key(publishable_key)
        self.origin = rest_url.rstrip("/")
        self.client = httpx.Client(headers={"apikey": _token(publishable_key)}, transport=transport,
                                  follow_redirects=False, trust_env=False, timeout=httpx.Timeout(12, connect=5))

    def close(self):
        self.client.close()

    def _rpc(self, name, token, body):
        if name not in {"get_editorlm_account_overview", "get_current_editorlm_billing_v2", "get_current_editorlm_plan", "get_editorlm_credit_history", "get_editorlm_usage_history", "request_editorlm_credit", "request_editorlm_trial_access", "get_current_editorlm_trial_request",
                        "get_editorlm_admin_context", "admin_lookup_editorlm_account", "admin_adjust_editorlm_credit",
                        "admin_set_editorlm_account_access", "request_editorlm_account_closure", "admin_record_editorlm_auth_cleanup",
                        "admin_list_editorlm_accounts", "admin_get_editorlm_user_summary"} | PLAN_RPCS:
            raise AccountFault("request_not_allowed")
        try:
            with self.client.stream("POST", f"{self.origin}/rpc/{name}", json=body,
                                    headers={"authorization": "Bearer " + _token(token)}) as response:
                content = bytearray()
                for chunk in response.iter_bytes():
                    content.extend(chunk)
                    if len(content) > 128 * 1024:
                        raise AccountFault("account_response_invalid")
                if response.status_code == 401:
                    raise AccountFault("browser_sign_in_required")
                if response.status_code == 429:
                    raise AccountFault("account_rate_limited")
                values = json.loads(content)
                if response.status_code != 200:
                    # Only this exact uniqueness violation is safe to retry with
                    # a new code; uncertain outcomes keep the original operation.
                    if (name == "admin_create_editorlm_trial_group" and isinstance(values, dict)
                            and values.get("code") == "23505"
                            and values.get("message") == 'duplicate key value violates unique constraint "editorlm_trial_groups_code_hash_key"'):
                        raise AccountFault("trial_group_code_collision")
                    allowed = {"account_not_found", "account_configuration_invalid", "account_inactive", "action_conflict",
                               "admin_required", "admin_mfa_required", "invalid_admin_action", "invalid_account_lookup", "invalid_account_list",
                               "account_closed", "account_closing", "account_unverified", "insufficient_available_credit",
                               "invalid_credit_operation", "credit_operation_conflict", "credit_cancellation_confirmation_required",
                               "closure_balance_changed", "deletion_confirmation_required", "user_closure_required", "auth_cleanup_pending",
                               "invalid_plan", "invalid_plan_capabilities", "plan_revision_conflict", "plan_unavailable", "track_unavailable",
                               "plan_assignment_exists", "paid_plan_not_enabled", "default_trial_plan_required", "invalid_free_allocation",
                               "invalid_trial_invitation", "trial_invitation_exists", "invalid_trial_group", "invalid_trial_offer", "expiring_grant_required",
                               "trial_request_unavailable", "trial_request_already_handled", "trial_request_rate_limited",
                               "trial_launch_not_ready", "trial_terms_required", "trial_legacy_fallback_forbidden"}
                    message = values.get("message") if isinstance(values, dict) else None
                    raise AccountFault(message if message in allowed else "account_service_unavailable")
                return values
        except (httpx.HTTPError, ValueError, UnicodeError):
            raise AccountFault() from None

    def overview(self, token):
        return self._overview(self._rpc("get_editorlm_account_overview", token, {}))

    @staticmethod
    def _overview(data):
        if not isinstance(data, dict) or data.get("status") not in {"invited", "active", "suspended", "closing", "deleted"}:
            raise AccountFault("account_response_invalid")
        numbers = {key: integer(data.get(key)) for key in ("allowance_tokens", "used_tokens", "reserved_tokens", "available_tokens")}
        if numbers["available_tokens"] != numbers["allowance_tokens"] - numbers["used_tokens"] - numbers["reserved_tokens"]:
            raise AccountFault("account_response_invalid")
        if any(type(data.get(key)) is not bool for key in ("credit_request_pending", "provider_paused", "admin_available")):
            raise AccountFault("account_response_invalid")
        closure = data.get("closure")
        if closure is not None:
            if not isinstance(closure, dict) or any(type(closure.get(key)) is not bool for key in ("closed", "auth_cleanup_pending")):
                raise AccountFault("account_response_invalid")
            closure = {"action_id": identifier(closure.get("action_id")), "confirmed_balance": integer(closure.get("confirmed_balance")),
                       "cancelled_tokens": integer(closure["cancelled_tokens"]) if closure.get("cancelled_tokens") is not None else None,
                       "closed": closure["closed"], "auth_cleanup_pending": closure["auth_cleanup_pending"]}
            if (closure["closed"] != (data["status"] == "deleted")
                    or closure["closed"] != (closure["cancelled_tokens"] is not None)
                    or not closure["closed"] and data["status"] != "closing"):
                raise AccountFault("account_response_invalid")
        elif data["status"] in {"closing", "deleted"}:
            raise AccountFault("account_response_invalid")
        # Only validated display data leaves this adapter; never silently fill a
        # missing entitlement with zeros. Credits remain exact tokens until the
        # owner approves a display ratio.
        return {**numbers, "status": data["status"], "credit_request_pending": data["credit_request_pending"],
                "provider_paused": data["provider_paused"], "admin_available": data["admin_available"], "closure": closure,
                "as_of": timestamp(data.get("as_of"))}

    def plan(self, token):
        """Separate RPC; never change the legacy seven-column account contract."""
        return self._plan(self._rpc("get_current_editorlm_plan", token, {}))

    @staticmethod
    def _plan(data):
        if not isinstance(data, dict) or any(type(data.get(key)) is not bool for key in ("service_allowed", "legacy_fallback")):
            raise AccountFault("account_response_invalid")
        administrator = data.get("administrator_access", False)
        if type(administrator) is not bool or administrator and (data.get("assignment") is not None or data["legacy_fallback"]):
            raise AccountFault("account_response_invalid")
        assignment = data.get("assignment")
        if assignment is not None:
            if (not isinstance(assignment, dict) or assignment.get("kind") not in {"trial", "personal", "company"}
                    or assignment.get("status") not in {"active", "scheduled", "expired", "revoked"}
                    or not isinstance(assignment.get("name"), str) or not 1 <= len(assignment["name"].strip()) <= 120):
                raise AccountFault("account_response_invalid")
            caps = assignment.get("capability_ids")
            if (not isinstance(caps, list) or len(caps) > 100
                    or any(not isinstance(cap, str) or not re.fullmatch(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*", cap) for cap in caps)
                    or len(set(caps)) != len(caps)):
                raise AccountFault("account_response_invalid")
            start, end = timestamp(assignment.get("starts_at")), timestamp(assignment.get("ends_at"))
            if datetime.fromisoformat(start.replace("Z", "+00:00")) >= datetime.fromisoformat(end.replace("Z", "+00:00")):
                raise AccountFault("account_response_invalid")
            assignment = {"assignment_id": identifier(assignment.get("assignment_id")), "plan_id": identifier(assignment.get("plan_id")),
                          "revision": integer(assignment.get("revision"), minimum=1), "name": assignment["name"],
                          "kind": assignment["kind"], "status": assignment["status"], "tokens": integer(assignment.get("tokens")),
                          "starts_at": start, "ends_at": end, "capability_ids": caps}
        if assignment is not None and data["legacy_fallback"]:
            raise AccountFault("account_response_invalid")
        return {"assignment": assignment, "administrator_access": administrator, "service_allowed": data["service_allowed"],
                "legacy_fallback": data["legacy_fallback"], "as_of": timestamp(data.get("as_of"))}

    def billing(self, token):
        """Plan and expiry-aware balance from one database statement snapshot."""
        data = self._rpc("get_current_editorlm_billing_v2", token, {})
        if not isinstance(data, dict) or type(data.get("plan_active")) is not bool:
            raise AccountFault("account_response_invalid")
        overview, plan = self._overview(data.get("overview")), self._plan(data.get("plan"))
        if plan["administrator_access"] and (overview["status"] != "active" or not overview["admin_available"]):
            raise AccountFault("account_response_invalid")
        active = plan["administrator_access"] or plan["legacy_fallback"] or bool(plan["assignment"] and plan["assignment"]["status"] == "active")
        if data["plan_active"] != active or plan["service_allowed"] and not active:
            raise AccountFault("account_response_invalid")
        boundary = data.get("next_change_at")
        if boundary is not None:
            timestamp(boundary)
            if datetime.fromisoformat(boundary.replace("Z", "+00:00")) <= datetime.fromisoformat(plan["as_of"].replace("Z", "+00:00")):
                raise AccountFault("account_response_invalid")
        if overview["as_of"] != plan["as_of"]:
            raise AccountFault("account_response_invalid")
        return {"overview": overview, "plan": plan, "plan_active": data["plan_active"], "next_change_at": boundary}

    def admin_plan_action(self, token, action, data, action_id, reason):
        if action not in PLAN_ACTIONS or not isinstance(data, dict) or set(data) != PLAN_ACTIONS[action][1]:
            raise AccountFault("invalid_admin_action")
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise AccountFault("invalid_admin_action")
        values = {}
        for key, value in data.items():
            if key in {"code", "email"}:
                try:
                    value = group_code_hash(value) if key == "code" else normalized_email(value)
                    if value is None:
                        raise TrialFault()
                except TrialFault:
                    raise AccountFault("invalid_trial_group" if key == "code" else "invalid_trial_invitation") from None
                if key == "code":
                    key = "code_hash"
            elif key in {"id", "track_id", "plan_id", "account_id", "assignment_id", "grant_id", "request_id"}:
                value = identifier(value)
            elif key in {"expected_end", "new_end", "ends_at", "expires_at"}:
                value = timestamp(value)
            elif key in {"tokens", "duration_count", "expected_revision", "max_redemptions"}:
                value = integer(value, minimum=1 if key == "duration_count" else 0)
                if key == "max_redemptions" and not 1 <= value <= 100000:
                    raise AccountFault("invalid_trial_group")
            elif key in {"active", "public", "enabled"}:
                if type(value) is not bool:
                    raise AccountFault("invalid_plan")
            elif key == "capability_ids":
                if not isinstance(value, list) or len(value) > 100 or any(not isinstance(item, str) or not re.fullmatch(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*", item) for item in value):
                    raise AccountFault("invalid_plan_capabilities")
                if len(set(value)) != len(value):
                    raise AccountFault("invalid_plan_capabilities")
            elif not isinstance(value, str) or not 1 <= len(value.strip()) <= 120:
                raise AccountFault("invalid_plan")
            values["p_" + key] = value
        values.update(p_action_id=identifier(action_id), p_reason=reason.strip())
        result = self._rpc(PLAN_ACTIONS[action][0], token, values)
        if not isinstance(result, dict):
            raise AccountFault("account_response_invalid")
        if action == "enable_trials" and (result.get("web_trial_mode") is not True
                or any(result.get(key) != data[key] for key in ("terms_version", "privacy_version"))):
            raise AccountFault("account_response_invalid")
        if action in {"group", "invitation"}:
            if (result.get("group_id" if action == "group" else "invitation_id") != values["p_action_id"]
                or result.get("plan_id") != values["p_plan_id"]
                or datetime.fromisoformat(timestamp(result.get("expires_at")).replace("Z", "+00:00")) != datetime.fromisoformat(values["p_expires_at"].replace("Z", "+00:00"))
                or action == "group" and result.get("max_redemptions") != values["p_max_redemptions"]):
                raise AccountFault("account_response_invalid")
        return result

    def admin_plan_operation(self, token, action_id):
        result = self._rpc("admin_get_editorlm_plan_operation", token, {"p_action_id": identifier(action_id)})
        if not isinstance(result, dict) or result.get("state") not in {"committed", "not_confirmed"}:
            raise AccountFault("account_response_invalid")
        return result

    def admin_plans(self, token, account_id=None):
        result = self._rpc("admin_get_editorlm_plans", token, {"p_account_id": identifier(account_id) if account_id else None})
        if not isinstance(result, dict) or type(result.get("legacy_fallback_enabled")) is not bool:
            raise AccountFault("account_response_invalid")
        for key in ("tracks", "plans", "capability_ids", "history"):
            if not isinstance(result.get(key), list):
                raise AccountFault("account_response_invalid")
        for row in result["tracks"]:
            if not isinstance(row, dict) or not isinstance(row.get("name"), str) or any(type(row.get(k)) is not bool for k in ("active", "is_public")):
                raise AccountFault("account_response_invalid")
            identifier(row.get("id")); integer(row.get("revision"), minimum=1)
        for row in result["plans"]:
            if (not isinstance(row, dict) or not isinstance(row.get("name"), str) or row.get("kind") not in {"trial", "personal", "company"}
                    or row.get("duration_unit") not in {"day", "month"} or not isinstance(row.get("capability_ids"), list)
                    or any(type(row.get(k)) is not bool for k in ("active", "is_public"))):
                raise AccountFault("account_response_invalid")
            identifier(row.get("id")); identifier(row.get("track_id")); integer(row.get("revision"), minimum=1)
            integer(row.get("tokens")); integer(row.get("duration_count"), minimum=1)
        if result.get("default_trial_plan_id") is not None:
            identifier(result["default_trial_plan_id"])
        if result.get("account") is not None:
            if not isinstance(result["account"], dict) or result["account"].get("id") != account_id:
                raise AccountFault("account_response_invalid")
            credit = result["account"].get("credit")
            if not isinstance(credit, dict) or not isinstance(credit.get("allocations"), list):
                raise AccountFault("account_response_invalid")
            for key in ("available_tokens", "used_tokens", "reserved_tokens"):
                integer(credit.get(key))
            for lot in credit["allocations"]:
                if not isinstance(lot, dict) or lot.get("kind") not in {"trial", "manual"}:
                    raise AccountFault("account_response_invalid")
                identifier(lot.get("id")); timestamp(lot.get("expires_at"))
                for key in ("tokens", "used_tokens", "reserved_tokens", "available_tokens"):
                    integer(lot.get(key))
        return result

    def admin_trial_offers(self, token, before_at=None, before_id=None):
        if (before_at is None) != (before_id is None):
            raise AccountFault("request_not_allowed")
        previous = None
        if before_at is not None:
            before_at, before_id = timestamp(before_at), identifier(before_id)
            previous = (datetime.fromisoformat(before_at.replace("Z", "+00:00")), before_id)
        rows = self._rpc("admin_get_editorlm_trial_offers", token, {"p_before_at": before_at, "p_before_id": before_id, "p_limit": 25})
        if not isinstance(rows, list) or len(rows) > 25:
            raise AccountFault("account_response_invalid")
        result = []
        for row in rows:
            if (not isinstance(row, dict) or row.get("kind") not in {"invitation", "group"} or type(row.get("revoked")) is not bool
                or any(not isinstance(row.get(k), str) or not 1 <= len(row[k]) <= limit for k, limit in (("name", 254), ("plan_name", 120)))):
                raise AccountFault("account_response_invalid")
            row_id, created = identifier(row.get("id")), timestamp(row.get("created_at"))
            key = (datetime.fromisoformat(created.replace("Z", "+00:00")), row_id)
            if previous is not None and key >= previous:
                raise AccountFault("account_response_invalid")
            previous = key
            used, maximum = integer(row.get("redemptions")), integer(row.get("max_redemptions"), minimum=1)
            if maximum > 100000 or used > maximum:
                raise AccountFault("account_response_invalid")
            result.append({"id": row_id, "kind": row["kind"], "created_at": created, "name": row["name"], "plan_name": row["plan_name"],
                           "plan_id": identifier(row.get("plan_id")), "expires_at": timestamp(row.get("expires_at")),
                           "revision": integer(row.get("revision"), minimum=1), "revoked": row["revoked"],
                           "redemptions": used, "max_redemptions": maximum})
        return result

    def history(self, token, before=None):
        if before is not None:
            integer(before, minimum=1)
        data = self._rpc("get_editorlm_credit_history", token, {"p_before_id": before, "p_limit": 25})
        if not isinstance(data, list) or len(data) > 25:
            raise AccountFault("account_response_invalid")
        result, previous = [], before
        for row in data:
            if not isinstance(row, dict):
                raise AccountFault("account_response_invalid")
            identifier = integer(row.get("id"), minimum=1)
            if previous is not None and identifier >= previous:
                raise AccountFault("account_response_invalid")
            previous = identifier
            reason, kind = row.get("reason"), row.get("kind")
            if not isinstance(reason, str) or len(reason) > 1000 or not isinstance(kind, str) or len(kind) > 50:
                raise AccountFault("account_response_invalid")
            result.append({"id": identifier, "reason": reason, "kind": kind,
                           "delta_tokens": integer(row.get("delta_tokens"), minimum=-9223372036854775808),
                           "created_at": timestamp(row.get("created_at"))})
        return result

    def usage_history(self, token, before_at=None, before_request_id=None):
        if (before_at is None) != (before_request_id is None):
            raise AccountFault("request_not_allowed")
        previous = None
        if before_at is not None:
            before_at, before_request_id = timestamp(before_at), identifier(before_request_id)
            previous = (datetime.fromisoformat(before_at.replace("Z", "+00:00")), before_request_id)
        data = self._rpc("get_editorlm_usage_history", token,
                         {"p_before_at": before_at, "p_before_request_id": before_request_id, "p_limit": 25})
        if not isinstance(data, list) or len(data) > 25:
            raise AccountFault("account_response_invalid")
        result = []
        for row in data:
            if not isinstance(row, dict):
                raise AccountFault("account_response_invalid")
            request_id, completed_at = identifier(row.get("request_id")), timestamp(row.get("completed_at"))
            key = (datetime.fromisoformat(completed_at.replace("Z", "+00:00")), request_id)
            if previous is not None and key >= previous:
                raise AccountFault("account_response_invalid")
            previous = key
            basis, cost_basis = row.get("usage_basis"), row.get("cost_basis")
            ocr = row.get("model") == "azure-document-intelligence-prebuilt-read"
            if basis not in {"measured", "unknown"} or cost_basis != ("estimated" if ocr else "measured" if basis == "measured" else "estimated"):
                raise AccountFault("account_response_invalid")
            actual = integer(row.get("actual_tokens")) if basis == "measured" else None
            charged = integer(row.get("charged_tokens"))
            if ((basis == "unknown" and (row.get("actual_tokens") is not None or charged != 0))
                    or type(row.get("is_recovery")) is not bool or row["is_recovery"] and charged != 0
                    or charged > 0 and charged != actual):
                raise AccountFault("account_response_invalid")
            price = row.get("pricing_version")
            if (row.get("model") not in {"text-embedding-3-large", "azure-document-intelligence-prebuilt-read"} or not isinstance(price, str)
                    or not 1 <= len(price) <= 128 or re.search(r"[\x00-\x1f\x7f]", price)):
                raise AccountFault("account_response_invalid")
            if ocr and (price != 'ocr-tokens-50-2026-10-11' or basis != 'measured'
                        or actual is None or actual <= 0 or actual % 50 or row['is_recovery']):
                raise AccountFault('account_response_invalid')
            cost = row.get("provider_cost_microusd")
            if not isinstance(cost, str) or not re.fullmatch(r"[0-9]{1,24}(?:\.[0-9]{1,24})?", cost):
                raise AccountFault("account_response_invalid")
            result.append({"request_id": request_id, "completed_at": completed_at, "actual_tokens": actual,
                           "usage_basis": basis, "charged_tokens": charged, "is_recovery": row["is_recovery"],
                           "model": row["model"], "pricing_version": price, "cost_basis": cost_basis,
                           "input_microusd_per_million_tokens": integer(row.get("input_microusd_per_million_tokens")),
                           "provider_cost_microusd": Decimal(cost)})
        return result

    def request_credit(self, token, action_id):
        try:
            action_id = str(UUID(action_id))
        except (ValueError, TypeError, AttributeError):
            raise AccountFault("request_not_allowed") from None
        result = self._rpc("request_editorlm_credit", token, {"p_action_id": action_id})
        try:
            return str(UUID(result))
        except (ValueError, TypeError, AttributeError):
            raise AccountFault("account_response_invalid") from None

    def request_trial_access(self, token, action_id):
        return identifier(self._rpc("request_editorlm_trial_access", token, {"p_action_id": identifier(action_id)}))

    def trial_request(self, token):
        row = self._rpc("get_current_editorlm_trial_request", token, {})
        if row is None:
            return None
        if not isinstance(row, dict) or row.get("status") not in {"pending", "resolved", "declined", "closed"}:
            raise AccountFault("account_response_invalid")
        if (row["status"] == "pending") != (row.get("resolved_at") is None):
            raise AccountFault("account_response_invalid")
        return {"id": identifier(row.get("id")), "status": row["status"], "created_at": timestamp(row.get("created_at")),
                "resolved_at": timestamp(row["resolved_at"]) if row.get("resolved_at") else None}

    def admin_trial_requests(self, token, after_at=None, after_id=None):
        if (after_at is None) != (after_id is None):
            raise AccountFault("request_not_allowed")
        previous = None
        if after_at is not None:
            after_at, after_id = timestamp(after_at), identifier(after_id)
            previous = (datetime.fromisoformat(after_at.replace("Z", "+00:00")), after_id)
        rows = self._rpc("admin_get_editorlm_trial_requests", token, {"p_after_at": after_at, "p_after_id": after_id, "p_limit": 25})
        if not isinstance(rows, list) or len(rows) > 25:
            raise AccountFault("account_response_invalid")
        result = []
        for row in rows:
            if not isinstance(row, dict) or not isinstance(row.get("email"), str) or not 1 <= len(row["email"]) <= 254:
                raise AccountFault("account_response_invalid")
            created, row_id = timestamp(row.get("created_at")), identifier(row.get("id"))
            key = (datetime.fromisoformat(created.replace("Z", "+00:00")), row_id)
            if previous is not None and key <= previous:
                raise AccountFault("account_response_invalid")
            previous = key
            result.append({"id": row_id, "account_id": identifier(row.get("account_id")), "created_at": created, "email": row["email"]})
        return result

    def admin_context(self, token):
        result = self._rpc("get_editorlm_admin_context", token, {})
        if not isinstance(result, dict) or type(result.get("mfa_required")) is not bool:
            raise AccountFault("account_response_invalid")
        return result["mfa_required"]

    def admin_lookup(self, token, query):
        if not isinstance(query, str) or not 3 <= len(query.strip()) <= 320:
            raise AccountFault("invalid_account_lookup")
        result = self._rpc("admin_lookup_editorlm_account", token, {"p_query": query.strip()})
        if result is None:
            return None
        if not isinstance(result, dict) or result.get("status") not in {"invited", "active", "suspended", "closing", "deleted"}:
            raise AccountFault("account_response_invalid")
        email = result.get("email")
        if email is not None and (not isinstance(email, str) or len(email) > 320):
            raise AccountFault("account_response_invalid")
        if (any(type(result.get(key)) is not bool for key in ("skills_enabled", "closure_requested"))
                or result.get("auth_cleanup_pending") is not None and type(result["auth_cleanup_pending"]) is not bool):
            raise AccountFault("account_response_invalid")
        numbers = {key: integer(result.get(key)) for key in ("allowance_tokens", "used_tokens", "reserved_tokens")}
        if numbers["allowance_tokens"] < numbers["used_tokens"] + numbers["reserved_tokens"]:
            raise AccountFault("account_response_invalid")
        return {**numbers, "id": identifier(result.get("id")), "email": email, "status": result["status"],
                "skills_enabled": result["skills_enabled"], "closure_requested": result["closure_requested"],
                "auth_cleanup_pending": result["auth_cleanup_pending"]}

    def admin_users(self, token, *, filter="all", threshold=None, days=None, track_id=None, search=None,
                    include_deleted=False, sort="created", offset=0, limit=50):
        if (filter not in USER_FILTERS or sort not in USER_SORTS or type(include_deleted) is not bool
                or type(offset) is not int or not 0 <= offset <= 1000000 or type(limit) is not int or not 1 <= limit <= 100
                or (filter == "low_balance") != (threshold is not None) or (filter in {"trial_ending", "inactive"}) != (days is not None)
                or threshold is not None and (type(threshold) is not int or not 0 <= threshold <= 1000000000000)
                or days is not None and (type(days) is not int or not 1 <= days <= 3650)
                or search is not None and (not isinstance(search, str) or not 1 <= len(search.strip()) <= 320)):
            raise AccountFault("invalid_account_list")
        result = self._rpc("admin_list_editorlm_accounts", token, {
            "p_filter": filter, "p_threshold": threshold, "p_days": days, "p_track_id": identifier(track_id) if track_id else None,
            "p_search": search.strip() if search else None, "p_include_deleted": include_deleted, "p_sort": sort,
            "p_offset": offset, "p_limit": limit})
        if (not isinstance(result, dict) or not isinstance(result.get("rows"), list) or len(result["rows"]) > limit
                or result.get("offset") != offset or result.get("limit") != limit):
            raise AccountFault("account_response_invalid")
        total = integer(result.get("total"))
        if result["rows"] and offset + len(result["rows"]) > total:
            raise AccountFault("account_response_invalid")
        rows = []
        for row in result["rows"]:
            if not isinstance(row, dict) or row.get("status") not in {"invited", "active", "suspended", "closing", "deleted"}:
                raise AccountFault("account_response_invalid")
            email = row.get("email")
            if email is not None and (not isinstance(email, str) or len(email) > 320):
                raise AccountFault("account_response_invalid")
            if any(type(row.get(key)) is not bool for key in ("administrator", "pending_request")):
                raise AccountFault("account_response_invalid")
            available = row.get("available_tokens")
            if type(available) is not int or abs(available) > 9223372036854775807:
                raise AccountFault("account_response_invalid")
            plan = None
            if row.get("plan_name") is not None:
                if (not isinstance(row["plan_name"], str) or not isinstance(row.get("track_name"), str)
                        or row.get("plan_kind") not in {"trial", "personal", "company"}
                        or row.get("plan_status") not in {"active", "expired", "revoked", "scheduled"}):
                    raise AccountFault("account_response_invalid")
                plan = {"name": row["plan_name"], "kind": row["plan_kind"], "track_id": identifier(row.get("track_id")),
                        "track_name": row["track_name"], "ends_at": timestamp(row.get("plan_ends_at")), "status": row["plan_status"]}
            rows.append({"id": identifier(row.get("id")), "email": email, "status": row["status"],
                         "created_at": timestamp(row.get("created_at")), "administrator": row["administrator"],
                         "available_tokens": available, "pending_request": row["pending_request"], "plan": plan,
                         "last_used_at": timestamp(row["last_used_at"]) if row.get("last_used_at") is not None else None,
                         **{key: integer(row.get(key)) for key in ("used_tokens", "reserved_tokens", "used_7d", "cost_microusd")}})
        return {"total": total, "offset": offset, "limit": limit, "rows": rows}

    def admin_user_summary(self, token):
        result = self._rpc("admin_get_editorlm_user_summary", token, {})
        if not isinstance(result, dict):
            raise AccountFault("account_response_invalid")
        summary = {key: integer(result.get(key)) for key in USER_SUMMARY}
        return {**summary, "month_start": timestamp(result.get("month_start")), "as_of": timestamp(result.get("as_of"))}

    def admin_action(self, token, target, action_id, action, reason, amount=0, confirmation=""):
        target, action_id = identifier(target), identifier(action_id)
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise AccountFault("invalid_admin_action")
        args = {"p_account_id": target, "p_action_id": action_id, "p_reason": reason.strip()}
        if action in {"add_credit", "remove_credit"}:
            if type(amount) is not int or not 1 <= amount <= 9223372036854775807:
                raise AccountFault("invalid_credit_operation")
            result = self._rpc("admin_adjust_editorlm_credit", token,
                               {**args, "p_delta_tokens": amount if action == "add_credit" else -amount})
            integer(result, minimum=1)
        elif action in {"suspend", "reactivate", "disable_skills", "enable_skills"}:
            result = self._rpc("admin_set_editorlm_account_access", token, {**args, "p_action": action})
            if result != "applied":
                raise AccountFault("account_response_invalid")
        elif action == "record_auth_cleanup":
            if confirmation != target:
                raise AccountFault("deletion_confirmation_required")
            result = self._rpc("admin_record_editorlm_auth_cleanup", token, {**args, "p_confirmation": confirmation})
            if result != "recorded":
                raise AccountFault("account_response_invalid")
        else:
            raise AccountFault("invalid_admin_action")
        return result

    def close_account(self, token, action_id, balance):
        result = self._rpc("request_editorlm_account_closure", token, {"p_action_id": identifier(action_id),
                           "p_warning_version": "credit-cancellation-v1", "p_confirm_credit_cancellation": True,
                           "p_confirmed_balance": integer(balance)})
        if not isinstance(result, dict) or result.get("state") not in {"closed", "closed_auth_cleanup_pending",
                "account_closure_pending_requests", "account_closure_pending_payments"}:
            raise AccountFault("account_response_invalid")
        if result["state"].startswith("closed"):
            return {"state": result["state"], "cancelled_tokens": integer(result.get("cancelled_tokens"))}
        return {"state": result["state"]}


def identifier(value):
    try:
        return str(UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise AccountFault("request_not_allowed") from None
