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
from credit_values import credit_units, aggregate_units
from account_deployment import AccountDeployment

PLAN_ACTIONS = {
    "enable_credit_trials": ("admin_enable_editorlm_credit_trials", {"terms_version", "privacy_version"}),
    "credit_plan": ("admin_put_editorlm_credit_plan", {"id", "track_id", "name", "kind", "credits", "duration_unit", "duration_count", "capability_ids", "public", "active", "expected_revision", "deployment", "machine_resource", "disk_gib"}),
    "credits": ("admin_grant_editorlm_credits", {"account_id", "credits", "expires_at"}),
    "credit_rate": ("admin_put_editorlm_credit_rate", {"kind", "resource", "credits", "enabled", "expected_revision"}),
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
CREDIT_USER_FILTERS = USER_FILTERS + ("retrying",)
USER_SORTS = ("created", "last_used", "used", "available", "trial_end")
USER_SUMMARY = ("registered", "registered_7d", "trial_started", "used_once", "active_7d", "trials_ending_7d",
                "pending_requests", "month_tokens", "month_cost_microusd")
PLAN_RPCS = {entry[0] for entry in PLAN_ACTIONS.values()} | {"admin_get_editorlm_plans", "admin_get_editorlm_plan_operation", "admin_get_editorlm_trial_offers", "admin_get_editorlm_trial_requests", "admin_get_editorlm_credit_rates", "admin_get_editorlm_credit_rate_operation", "admin_get_editorlm_credit_plans", "admin_get_editorlm_credit_admin_operation"}
PLAN_RPCS |= {"admin_put_editorlm_desktop_trial", "admin_set_editorlm_desktop_free_access", "admin_preview_editorlm_desktop_campaign",
              "admin_start_editorlm_desktop_campaign", "admin_get_editorlm_desktop_trials", "admin_control_editorlm_desktop_campaign"}
PLAN_RPCS |= {'get_editorlm_cloud_availability', 'admin_get_editorlm_cloud_availability', 'admin_put_editorlm_cloud_availability'}
PLAN_RPCS |= {"admin_get_editorlm_resource_cost_period", "admin_get_editorlm_resource_samples", "admin_get_editorlm_addon_estimate_inputs", "admin_get_editorlm_cost_estimate_inputs", "admin_get_editorlm_cost_quotes", "admin_put_editorlm_cost_quote", "admin_get_editorlm_managed_usage", "admin_get_editorlm_sales_prices", "admin_get_editorlm_sales_price", "admin_put_editorlm_sales_price",
              "admin_get_editorlm_checkout_status", "admin_prepare_editorlm_checkout_open",
              "admin_get_editorlm_checkout_open", "admin_close_editorlm_checkout",
              "admin_put_editorlm_purchase_policy",
              "admin_get_editorlm_failed_notices", "admin_review_editorlm_failed_notice", "admin_get_editorlm_notice_review_operation",
              "admin_get_editorlm_trial_notice_queue", "admin_resolve_editorlm_trial_notice", "admin_get_editorlm_trial_notice_operation",
              "admin_get_editorlm_upgrade_queue", "admin_recheck_editorlm_upgrade", "admin_get_editorlm_upgrade_review_operation",
              "admin_get_editorlm_addon_queue", "admin_recheck_editorlm_addon", "admin_get_editorlm_addon_review_operation",
              "admin_get_editorlm_renewal_change_queue", "admin_recheck_editorlm_renewal_change", "admin_get_editorlm_renewal_change_review_operation",
              "admin_preview_editorlm_upgrade_nonpayment", "admin_resolve_editorlm_upgrade_nonpayment", "admin_get_editorlm_upgrade_nonpayment_operation",
              "admin_preview_editorlm_addon_nonpayment", "admin_resolve_editorlm_addon_nonpayment", "admin_get_editorlm_addon_nonpayment_operation",
              "admin_get_editorlm_refund_queue", "admin_preview_editorlm_refund", "admin_decide_editorlm_refund", "admin_get_editorlm_refund_operation",
              "admin_preview_editorlm_refund_reversal", "admin_reverse_editorlm_refund", "admin_get_editorlm_refund_reversal_operation",
              "admin_preview_editorlm_dispute_resolution", "admin_resolve_editorlm_dispute", "admin_get_editorlm_dispute_resolution_operation",
              "admin_get_editorlm_adjustment_evidence",
              "admin_preview_editorlm_adjustment_recheck", "admin_request_editorlm_adjustment_recheck", "admin_get_editorlm_adjustment_recheck_operation",
              "admin_preview_editorlm_adjustment_review", "admin_accept_editorlm_adjustment_evidence", "admin_get_editorlm_adjustment_review_operation",
              "admin_preview_editorlm_refund_correction", "admin_correct_editorlm_refund", "admin_get_editorlm_refund_correction_operation",
              "admin_get_editorlm_refund_correction_history",
              "get_editorlm_portal_context",
              "admin_publish_editorlm_sales_price", "admin_get_editorlm_sales_price_operation", "admin_get_editorlm_sales_publication_operation",
              "admin_prepare_editorlm_catalog_sync", "admin_get_editorlm_catalog_sync",
              "get_editorlm_purchase_context", "get_editorlm_purchase_offer", "list_editorlm_purchase_offers",
              "prepare_editorlm_purchase_intent", "get_editorlm_purchase_intent", "cancel_editorlm_purchase_intent",
              "get_editorlm_purchase_by_action", "get_editorlm_subscription_upgrade", "prepare_editorlm_subscription_upgrade",
              "cancel_editorlm_subscription_upgrade", "accept_editorlm_subscription_upgrade", "get_editorlm_current_subscription_upgrade",
              "get_editorlm_renewal_change", "get_editorlm_current_renewal_change", "prepare_editorlm_renewal_change", "accept_editorlm_renewal_change", "cancel_editorlm_renewal_change",
              "prepare_editorlm_renewal_replacement", "prepare_editorlm_renewal_restore",
              "get_editorlm_subscription_items", "prepare_editorlm_renewal_items",
              "get_editorlm_addon_change", "prepare_editorlm_addon_change", "accept_editorlm_addon_change", "cancel_editorlm_addon_change",
              "list_editorlm_addon_offers", "get_editorlm_current_addon_change",
              "admin_get_editorlm_renewal_payment_queue", "admin_preview_editorlm_renewal_payment_resolution",
              "admin_resolve_editorlm_renewal_payment", "admin_get_editorlm_renewal_payment_resolution_operation"}


class AccountFault(Exception):
    def __init__(self, code="account_service_unavailable"):
        super().__init__(code)
        self.code = code


def validate_plan_infrastructure(data):
    if not isinstance(data, dict):
        raise AccountFault('invalid_plan_infrastructure')
    deployment, resource, disk = (data.get(key) for key in ('deployment','machine_resource','disk_gib'))
    if (not isinstance(deployment,str) or deployment not in {'unconfigured','cloud','customer'} or not isinstance(resource,str)
            or type(disk) is not int or not 0 <= disk <= 2147483647
            or deployment == 'cloud' and (disk == 0 or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',resource))
            or deployment != 'cloud' and (resource != '' or disk != 0)):
        raise AccountFault('invalid_plan_infrastructure')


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


def credit_amount(value, *, allow_zero=False):
    """Exact microcredits; zero is allowed only when explicitly requested."""
    if not isinstance(value, str) or len(value) > 30 or not re.fullmatch(r"(0|[1-9][0-9]*)(\.[0-9]{1,6})?", value):
        raise AccountFault("invalid_credit_amount")
    whole, _, fraction = value.partition(".")
    amount = int(whole) * 1000000 + int(fraction.ljust(6, "0"))
    if not (0 if allow_zero else 1) <= amount <= 9223372036854775807:
        raise AccountFault("invalid_credit_amount")
    return amount


def validate_credit_rate(data):
    if (not isinstance(data, dict) or set(data) != PLAN_ACTIONS["credit_rate"][1]
            or not isinstance(data.get("kind"), str) or data["kind"] not in {"embedding", "machine", "ocr", "transcription"}
            or data.get("kind") == "transcription" and data.get("resource") not in ("openai", "azure")
            or not isinstance(data.get("resource"), str)
            or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,79}", data["resource"])
            or type(data.get("enabled")) is not bool
            or type(data.get("expected_revision")) is not int
            or not 0 <= data["expected_revision"] < 2147483647):
        raise AccountFault("invalid_credit_rate")
    credit_amount(data.get("credits"))


class AccountGateway:
    def __init__(self, rest_url, publishable_key, *, transport=None, local_test=False, ledger_unit="tokens", deployment=None):
        url = urlsplit(rest_url)
        configured = (isinstance(deployment, AccountDeployment) and not local_test
                      and deployment.ledger_unit == ledger_unit and rest_url == deployment.supabase_origin + "/rest/v1")
        if deployment is not None and not configured:
            raise AccountFault("account_configuration_invalid")
        if ledger_unit not in {"tokens", "microcredits"} or ledger_unit == "microcredits" and not (configured or
                local_test and url.scheme == "http" and url.hostname == "127.0.0.1"):
            raise AccountFault("account_configuration_invalid")
        self.ledger_unit = ledger_unit
        self.deployment, self.local_test = deployment, local_test
        if not (configured or rest_url == "https://kggaqypblwbpttlovtns.supabase.co/rest/v1"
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
                        "admin_list_editorlm_accounts", "admin_get_editorlm_user_summary",
                        "admin_list_editorlm_credit_accounts", "admin_get_editorlm_credit_user_summary",
                        "admin_lookup_editorlm_credit_account", "admin_remove_editorlm_credits",
                        "get_current_editorlm_credit_billing", "get_editorlm_credit_ledger_history",
                        "get_current_editorlm_credit_usage_warnings", "get_editorlm_ocr_consent", "accept_editorlm_ocr_consent",
                        "get_editorlm_transcription_status", "accept_editorlm_transcription_consent",
                        "get_editorlm_credit_usage_history", "get_current_editorlm_credit_closure",
                        "request_editorlm_credit_account_closure", "finish_editorlm_credit_account_closure",
                        "admin_get_editorlm_cloud_retention_policy", "admin_put_editorlm_cloud_retention_policy",
                        "admin_get_editorlm_legal_hold", "admin_put_editorlm_legal_hold",
                        "admin_get_editorlm_storage_warning_policy", "admin_put_editorlm_storage_warning_policy",
                        "admin_get_editorlm_idle_policy", "admin_put_editorlm_idle_policy",
                        "admin_get_editorlm_grace_policy", "admin_put_editorlm_grace_policy",
                        "admin_get_editorlm_credit_warning_policy", "admin_put_editorlm_credit_warning_policy"} | PLAN_RPCS:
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
                    allowed = {"invalid_desktop_trial", "desktop_cohort_changed", "desktop_campaign_expired", "cost_quote_invalid", "cost_quote_conflict", "cost_quote_missing", "cost_quote_identity_conflict", "cost_quote_time_invalid", "payment_portal_invalid", "payment_portal_missing",
                               "checkout_control_invalid", "checkout_control_changed", "checkout_not_ready",
                               "checkout_control_missing", "checkout_control_expired", "checkout_control_receipt_conflict",
                               "purchase_policy_invalid", "purchase_policy_conflict",
                               "catalog_sync_invalid", "catalog_sync_missing", "catalog_sync_already_prepared", "catalog_sync_offer_changed",
                               "catalog_sync_state_conflict", "catalog_sync_receipt_conflict",
                               "payment_dispute_review_required",
                               "refund_review_invalid", "refund_approved_evidence_required", "refund_already_decided", "refund_evidence_conflict",
                               "refund_amount_review_required", "refund_preview_changed",
                               "adjustment_evidence_required", "adjustment_recheck_pending",
                               "adjustment_review_stale", "adjustment_fresh_read_required", "adjustment_review_already_recorded", "adjustment_review_not_needed",
                               "refund_correction_evidence_required", "refund_correction_not_needed",
                               "upgrade_nonpayment_fresh_read_required", "upgrade_nonpayment_review_required",
                               "addon_not_found", "addon_review_stale", "addon_nonpayment_fresh_read_required", "addon_nonpayment_review_required",
                               "addon_review_invalid", "addon_send_active",
                               "refund_original_decision_required", "refund_reversal_evidence_required", "refund_reversal_already_recorded", "refund_reversal_amount_invalid",
                               "dispute_resolution_invalid", "dispute_reversal_required", "dispute_financial_review_pending",
                               "dispute_resolution_not_needed", "dispute_preview_changed",
                               "payment_notice_invalid", "payment_notice_not_failed", "payment_notice_already_reviewed",
                               "trial_notice_review_invalid", "trial_notice_review_changed", "trial_notice_already_resolved", "trial_notice_provider_conflict",
                               "purchase_deployment_unconfigured", "purchase_environment_mismatch",
                               "purchase_invalid", "purchase_terms_changed", "purchase_action_conflict", "purchase_checkout_closed",
                               "purchase_offer_unavailable", "purchase_subscription_exists", "purchase_subscription_required",
                               "purchase_change_required", "purchase_in_progress", "purchase_missing", "purchase_already_sent",
                               "purchase_quote_expired", "account_inactive", "checkout_closed",
                               "upgrade_invalid", "upgrade_not_found", "upgrade_action_conflict", "upgrade_already_pending",
                               "upgrade_review_invalid", "upgrade_review_stale", "upgrade_send_active",
                               "upgrade_subscription_unavailable", "upgrade_subscription_changed", "upgrade_period_not_ready",
                               "upgrade_requires_non_decreasing_allocation", "upgrade_not_ready", "upgrade_consent_invalid",
                               "upgrade_requires_non_decreasing_price", "subscription_change_already_pending",
                               "renewal_change_invalid", "renewal_change_not_found", "renewal_change_action_conflict",
                               "renewal_change_review_invalid", "renewal_change_review_stale", "renewal_change_send_active",
                               "renewal_replacement_parent_changed", "renewal_replacement_paid_period_changed",
                               "renewal_replacement_unchanged", "renewal_replacement_contract_changed",
                               "renewal_payment_review_missing", "renewal_payment_review_invalid", "renewal_payment_review_stale",
                               "renewal_payment_rights_review_required", "renewal_payment_full_refund_required",
                               "renewal_change_not_ready", "renewal_change_subscription_changed", "renewal_change_offer_changed",
                               "renewal_change_subscription_unavailable", "renewal_change_period_unavailable", "renewal_change_requires_downgrade",
                               "renewal_change_items_invalid", "renewal_change_items_cadence",
                               "renewal_change_consent_invalid", "renewal_change_consent_conflict",
                               "renewal_change_already_sent", "renewal_change_consent_required", "renewal_change_preview_changed",
                               "upgrade_consent_conflict", "upgrade_offer_changed", "upgrade_period_changed",
                               "sales_price_invalid", "sales_price_missing", "sales_price_revision_conflict", "sales_price_identity_conflict",
                               "sales_price_publication_conflict", "sales_price_not_confirmed", "sales_price_plan_unavailable", "sales_price_capability_unavailable",
                               "invalid_credit_rate", "credit_rate_unavailable", "invalid_credit_amount", "credit_amount_overflow", "credit_rate_revision_conflict",
                               "account_not_found", "account_configuration_invalid", "account_inactive", "action_conflict",
                               "admin_required", "admin_mfa_required", "invalid_admin_action", "invalid_account_lookup", "invalid_account_list",
                               "account_closed", "account_closing", "account_unverified", "insufficient_available_credit",
                               "invalid_credit_operation", "credit_operation_conflict", "credit_cancellation_confirmation_required",
                               "closure_balance_changed", "deletion_confirmation_required", "user_closure_required", "auth_cleanup_pending",
                               "closure_inventory_required", "closure_inventory_changed", "closure_consent_invalid", "closure_legal_hold",
                               "administrator_closure_coordination_required", "company_closure_coordination_required",
                               "invalid_plan", "invalid_plan_infrastructure", "invalid_plan_capabilities", "plan_revision_conflict", "plan_unavailable", "track_unavailable",
                               "plan_assignment_exists", "paid_plan_not_enabled", "default_trial_plan_required", "invalid_free_allocation",
                               "invalid_trial_invitation", "trial_invitation_exists", "invalid_trial_group", "invalid_trial_offer", "expiring_grant_required",
                               "trial_request_unavailable", "trial_request_already_handled", "trial_request_rate_limited",
                               "trial_launch_not_ready", "trial_terms_required", "trial_legacy_fallback_forbidden",
                               "cloud_retention_invalid", "cloud_retention_conflict",
                               "legal_hold_conflict", "invalid_legal_hold", "legal_hold_review_required", "active_legal_hold_not_found",
                               "storage_warning_invalid", "storage_warning_conflict", "idle_invalid", "idle_conflict",
                               "grace_invalid", "grace_conflict", "credit_warning_invalid", "credit_warning_conflict"}
                    message = values.get("message") if isinstance(values, dict) else None
                    raise AccountFault(message if message in allowed else "account_service_unavailable")
                return values
        except (httpx.HTTPError, ValueError, UnicodeError):
            raise AccountFault() from None

    def overview(self, token):
        if self.ledger_unit == "microcredits":
            # The legacy closure workflow consumes this token-labelled shape.
            # Credit cloud closure requires its own coordinated lifecycle first.
            raise AccountFault("account_service_unavailable")
        return self._overview(self._rpc("get_editorlm_account_overview", token, {}))

    @staticmethod
    def _credit_contract(data):
        if (not isinstance(data, dict) or data.get("balance_unit") != "microcredits"
                or data.get("units_per_credit") != "1000000"):
            raise AccountFault("account_response_invalid")
        return data

    @staticmethod
    def _credit_number(value, *, signed=False):
        try:
            return credit_units(value, signed=signed)
        except ValueError:
            raise AccountFault("account_response_invalid") from None

    @classmethod
    def _credit_snapshot(cls, data):
        """Reuse structural validation without returning token-labelled balances."""
        cls._credit_contract(data)
        labels = {"tokens": "credit_units", "confirmed_balance": "confirmed_credit_units"}
        labels.update({key + "_tokens": key + "_credit_units"
                       for key in ("allowance", "used", "reserved", "available", "cancelled", "delta")})
        inverse = {new: old for old, new in labels.items()}

        def decode(value):
            if isinstance(value, list):
                return [decode(item) for item in value]
            if not isinstance(value, dict):
                return value
            if any(key in value for key in labels):
                raise AccountFault("account_response_invalid")
            return {inverse[key] if key in inverse else key:
                    (cls._credit_number(item, signed=key == "delta_credit_units") if item is not None else None) if key in inverse else decode(item)
                    for key, item in value.items()}

        return decode(data), labels

    @staticmethod
    def _label_credit_snapshot(value, labels):
        if isinstance(value, dict):
            return {labels.get(key, key): AccountGateway._label_credit_snapshot(item, labels) for key, item in value.items()}
        if isinstance(value, list):
            return [AccountGateway._label_credit_snapshot(item, labels) for item in value]
        return value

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
        # Shared structural validation only: the legacy endpoint returns tokens;
        # the credit decoder supplies exact units and relabels validated output.
        # Never silently fill a missing entitlement with zeros.
        return {**numbers, "status": data["status"], "credit_request_pending": data["credit_request_pending"],
                "provider_paused": data["provider_paused"], "admin_available": data["admin_available"], "closure": closure,
                "as_of": timestamp(data.get("as_of"))}

    def plan(self, token):
        """Separate RPC; never change the legacy seven-column account contract."""
        if self.ledger_unit == "microcredits":
            return self.billing(token)["plan"]
        return self._plan(self._rpc("get_current_editorlm_plan", token, {}))

    @staticmethod
    def _plan(data, *, allow_retrying=False):
        if not isinstance(data, dict) or any(type(data.get(key)) is not bool for key in ("service_allowed", "legacy_fallback")):
            raise AccountFault("account_response_invalid")
        administrator = data.get("administrator_access", False)
        if type(administrator) is not bool or administrator and (data.get("assignment") is not None or data["legacy_fallback"]):
            raise AccountFault("account_response_invalid")
        assignment = data.get("assignment")
        if assignment is not None:
            if (not isinstance(assignment, dict) or assignment.get("kind") not in {"trial", "personal", "company"}
                    or assignment.get("status") not in {"active", "scheduled", "expired", "revoked", "retrying"}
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
            if assignment["status"] == "retrying" and (not allow_retrying or assignment["kind"] != "personal"
                    or datetime.fromisoformat(start.replace("Z", "+00:00")) > datetime.fromisoformat(timestamp(data.get("as_of")).replace("Z", "+00:00"))):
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
        credits = self.ledger_unit == "microcredits"
        data = self._rpc("get_current_editorlm_credit_billing" if credits else "get_current_editorlm_billing_v2", token, {})
        desktop_flags = {}
        if credits:
            if not isinstance(data, dict):
                raise AccountFault("account_response_invalid")
            for flag in ("unmetered_access", "desktop_access", "desktop_trial", "trial_includes_cloud"):
                if flag in data:
                    if type(data[flag]) is not bool:
                        raise AccountFault("account_response_invalid")
                    desktop_flags[flag] = data[flag]
        if credits:
            data, labels = self._credit_snapshot(data)
        if not isinstance(data, dict) or type(data.get("plan_active")) is not bool:
            raise AccountFault("account_response_invalid")
        overview, plan = self._overview(data.get("overview")), self._plan(data.get("plan"), allow_retrying=credits)
        if plan["administrator_access"] and (overview["status"] != "active" or not overview["admin_available"]):
            raise AccountFault("account_response_invalid")
        active = desktop_flags.get("unmetered_access", False) or plan["administrator_access"] or plan["legacy_fallback"] or bool(plan["assignment"] and plan["assignment"]["status"] in {"active", "retrying"})
        if data["plan_active"] != active or plan["service_allowed"] and not active:
            raise AccountFault("account_response_invalid")
        boundary = data.get("next_change_at")
        if boundary is not None:
            timestamp(boundary)
            if datetime.fromisoformat(boundary.replace("Z", "+00:00")) <= datetime.fromisoformat(plan["as_of"].replace("Z", "+00:00")):
                raise AccountFault("account_response_invalid")
        if overview["as_of"] != plan["as_of"]:
            raise AccountFault("account_response_invalid")
        result = {"overview": overview, "plan": plan, "plan_active": data["plan_active"], "next_change_at": boundary}
        if credits:
            if plan["legacy_fallback"]:
                raise AccountFault("account_response_invalid")
            return self._label_credit_snapshot(result, labels) | {"balance_unit": "microcredits", "units_per_credit": 1000000} | desktop_flags
        return result

    def admin_plan_action(self, token, action, data, action_id, reason):
        if action not in PLAN_ACTIONS or not isinstance(data, dict) or set(data) != PLAN_ACTIONS[action][1]:
            raise AccountFault("invalid_admin_action")
        if ((action in {"credit_plan", "credits", "enable_credit_trials"} and self.ledger_unit != "microcredits")
                or (action in {"plan", "tokens", "fallback", "enable_trials"} and self.ledger_unit == "microcredits")):
            raise AccountFault("invalid_admin_action")
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise AccountFault("invalid_admin_action")
        if action == "credit_rate":
            validate_credit_rate(data)
        if action == "credit_plan":
            validate_plan_infrastructure(data)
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
            elif key in {"tokens", "duration_count", "expected_revision", "max_redemptions", "disk_gib"}:
                value = integer(value, minimum=1 if key == "duration_count" else 0)
                if key == "max_redemptions" and not 1 <= value <= 100000:
                    raise AccountFault("invalid_trial_group")
            elif key == "credits":
                credit_amount(value, allow_zero=action == "credit_plan")
            elif action == "credit_plan" and key in {"deployment", "machine_resource"}:
                pass  # Validated together with disk_gib above; an empty non-cloud resource is explicit.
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
        if action == "credit_rate":
            self._credit_rate_confirmation(result, data)
        if action in {"credit_plan", "credits"}:
            self._credit_action_confirmation(result, action, data, action_id)
        if action == "enable_credit_trials":
            self._credit_contract(result)
        if action in {"enable_trials", "enable_credit_trials"} and (result.get("web_trial_mode") is not True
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

    @staticmethod
    def _credit_action_confirmation(result, action, data, action_id):
        try:
            if not isinstance(result, dict) or result.get("unit") != "credits":
                raise AccountFault()
            expected = credit_amount(data["credits"], allow_zero=action == "credit_plan")
            row = result.get("after") if action == "credit_plan" else result
            if not isinstance(row, dict) or "tokens" in row or credit_amount(row.get("credits"), allow_zero=True) != expected:
                raise AccountFault()
            if action == "credits":
                if row.get("allocation_id") != action_id or datetime.fromisoformat(timestamp(row.get("expires_at")).replace("Z", "+00:00")) != datetime.fromisoformat(data["expires_at"].replace("Z", "+00:00")):
                    raise AccountFault()
            else:
                revision = integer(data["expected_revision"]) + 1
                if result.get("id") != data["id"] or integer(result.get("revision")) != revision:
                    raise AccountFault()
                validate_plan_infrastructure(row)
                for key in ('deployment','machine_resource','disk_gib'):
                    if type(row.get(key)) is not type(data[key]) or row[key] != data[key]:
                        raise AccountFault()
                for key, value in {"id": data["id"], "track_id": data["track_id"], "name": data["name"].strip(),
                                   "kind": data["kind"], "duration_unit": data["duration_unit"], "duration_count": data["duration_count"],
                                   "capability_ids": data["capability_ids"], "is_public": data["public"], "active": data["active"], "revision": revision}.items():
                    if type(row.get(key)) is not type(value) or row[key] != value:
                        raise AccountFault()
        except (AccountFault, KeyError, ValueError, TypeError, AttributeError):
            raise AccountFault("account_response_invalid") from None

    def admin_credit_action_operation(self, token, action, data, action_id, reason):
        if (self.ledger_unit != "microcredits" or action not in {"credit_plan", "credits"}
                or not isinstance(data, dict) or set(data) != PLAN_ACTIONS[action][1]
                or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300):
            raise AccountFault("invalid_admin_action")
        credit_amount(data.get("credits"), allow_zero=action == "credit_plan")
        if action == "credit_plan":
            validate_plan_infrastructure(data)
        result = self._rpc("admin_get_editorlm_credit_admin_operation", token,
                           {"p_action": action, "p_payload": data, "p_action_id": identifier(action_id), "p_reason": reason.strip()})
        if not isinstance(result, dict) or result.get("state") not in {"committed", "not_confirmed"}:
            raise AccountFault("account_response_invalid")
        if result["state"] == "committed":
            self._credit_action_confirmation(result.get("result"), action, data, action_id)
        return result

    @staticmethod
    def _credit_rate(row):
        try:
            if not isinstance(row, dict) or type(row.get("revision")) is not int or not 1 <= row["revision"] <= 2147483647:
                raise AccountFault()
            # The final SQL revision may be read even though it cannot be advanced.
            validate_credit_rate({key: row.get(key) for key in ("kind", "resource", "credits", "enabled")}
                                 | {"expected_revision": row["revision"] - 1})
            if row.get("per") != {"embedding": "million_tokens", "machine": "hour", "ocr": "thousand_pages", "transcription": "audio_minute"}[row["kind"]]:
                raise AccountFault()
        except AccountFault:
            raise AccountFault("account_response_invalid") from None
        return {key: row[key] for key in ("kind", "resource", "revision", "credits", "enabled", "per")}

    def _credit_rate_confirmation(self, result, data):
        row = self._credit_rate(result)
        if (row["kind"] != data["kind"] or row["resource"] != data["resource"]
                or row["enabled"] != data["enabled"] or row["revision"] != data["expected_revision"] + 1
                or credit_amount(row["credits"]) != credit_amount(data["credits"])):
            raise AccountFault("account_response_invalid")

    def admin_credit_rate_operation(self, token, data, action_id, reason):
        validate_credit_rate(data)
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise AccountFault("invalid_admin_action")
        values = {"p_" + key: value for key, value in data.items()}
        values.update(p_action_id=identifier(action_id), p_reason=reason.strip())
        result = self._rpc("admin_get_editorlm_credit_rate_operation", token, values)
        if not isinstance(result, dict) or not isinstance(result.get("state"), str) or result["state"] not in {"committed", "not_confirmed"}:
            raise AccountFault("account_response_invalid")
        if result["state"] == "committed":
            self._credit_rate_confirmation(result.get("result"), data)
        return result

    def admin_credit_rates(self, token, offset=0, limit=50):
        if type(offset) is not int or not 0 <= offset <= 1000000 or type(limit) is not int or not 1 <= limit <= 100:
            raise AccountFault("invalid_credit_rate")
        result = self._rpc("admin_get_editorlm_credit_rates", token, {"p_offset": offset, "p_limit": limit})
        if (not isinstance(result, dict) or not isinstance(result.get("rows"), list)
                or len(result["rows"]) > limit or type(result.get("offset")) is not int or result["offset"] != offset
                or type(result.get("limit")) is not int or result["limit"] != limit):
            raise AccountFault("account_response_invalid")
        total = integer(result.get("total"))
        rows = [self._credit_rate(row) for row in result["rows"]]
        keys = [(row["kind"], row["resource"]) for row in rows]
        if (len(rows) != min(limit, max(0, total - offset)) or keys != sorted(set(keys))):
            raise AccountFault("account_response_invalid")
        return {"rows": rows, "total": total, "offset": offset, "limit": limit}

    def admin_plans(self, token, account_id=None):
        credits = self.ledger_unit == "microcredits"
        result = self._rpc("admin_get_editorlm_credit_plans" if credits else "admin_get_editorlm_plans", token,
                           {"p_account_id": identifier(account_id) if account_id else None})
        if credits:
            result, labels = self._credit_snapshot(result)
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
            if credits:
                try:
                    validate_plan_infrastructure(row)
                except AccountFault:
                    raise AccountFault('account_response_invalid') from None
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
                if not isinstance(lot, dict) or lot.get("kind") not in ({"trial", "manual", "subscription", "topup"} if credits else {"trial", "manual"}):
                    raise AccountFault("account_response_invalid")
                identifier(lot.get("id"))
                if not (credits and lot["kind"] == "topup" and lot.get("expires_at") is None):
                    timestamp(lot.get("expires_at"))
                for key in ("tokens", "used_tokens", "reserved_tokens", "available_tokens"):
                    integer(lot.get(key))
        return self._label_credit_snapshot(result, labels) if credits else result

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
        credits = self.ledger_unit == "microcredits"
        data = self._rpc("get_editorlm_credit_ledger_history" if credits else "get_editorlm_credit_history", token,
                         {"p_before_id": before, "p_limit": 25})
        if credits:
            data = self._credit_contract(data).get("rows")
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
            if credits and "delta_tokens" in row:
                raise AccountFault("account_response_invalid")
            result.append({"id": identifier, "reason": reason, "kind": kind,
                           "delta_credit_units" if credits else "delta_tokens":
                           self._credit_number(row.get("delta_credit_units"), signed=True) if credits else integer(row.get("delta_tokens"), minimum=-9223372036854775808),
                           "created_at": timestamp(row.get("created_at"))})
        return result

    def usage_history(self, token, before_at=None, before_request_id=None):
        if (before_at is None) != (before_request_id is None):
            raise AccountFault("request_not_allowed")
        previous = None
        if before_at is not None:
            before_at, before_request_id = timestamp(before_at), identifier(before_request_id)
            previous = (datetime.fromisoformat(before_at.replace("Z", "+00:00")), before_request_id)
        credits = self.ledger_unit == "microcredits"
        data = self._rpc("get_editorlm_credit_usage_history" if credits else "get_editorlm_usage_history", token,
                         {"p_before_at": before_at, "p_before_request_id": before_request_id, "p_limit": 25})
        if credits:
            data = self._credit_contract(data).get("rows")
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
            if basis not in {"measured", "unknown"} or cost_basis != ("measured" if basis == "measured" else "estimated"):
                raise AccountFault("account_response_invalid")
            actual = integer(row.get("actual_tokens")) if basis == "measured" else None
            charged = integer(row.get("charged_tokens"))
            if ((basis == "unknown" and (row.get("actual_tokens") is not None or charged != 0))
                    or type(row.get("is_recovery")) is not bool or row["is_recovery"] and charged != 0
                    or charged > 0 and charged != actual):
                raise AccountFault("account_response_invalid")
            price = row.get("pricing_version")
            if (row.get("model") != "text-embedding-3-large" or not isinstance(price, str)
                    or not 1 <= len(price) <= 128 or re.search(r"[\x00-\x1f\x7f]", price)):
                raise AccountFault("account_response_invalid")
            cost = row.get("provider_cost_microusd")
            if not isinstance(cost, str) or not re.fullmatch(r"[0-9]{1,24}(?:\.[0-9]{1,24})?", cost):
                raise AccountFault("account_response_invalid")
            result.append({"request_id": request_id, "completed_at": completed_at, "actual_tokens": actual,
                           "usage_basis": basis, "charged_tokens": charged, "is_recovery": row["is_recovery"],
                           "model": row["model"], "pricing_version": price, "cost_basis": cost_basis,
                           "input_microusd_per_million_tokens": integer(row.get("input_microusd_per_million_tokens")),
                           "provider_cost_microusd": Decimal(cost)})
            if credits:
                amount = self._credit_number(row.get("charged_credit_units"))
                if charged == 0 and amount != 0:
                    raise AccountFault("account_response_invalid")
                result[-1]["charged_credit_units"] = amount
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
        credits = self.ledger_unit == "microcredits"
        result = self._rpc("admin_lookup_editorlm_credit_account" if credits else "admin_lookup_editorlm_account", token, {"p_query": query.strip()})
        if result is None:
            return None
        if credits:
            self._credit_contract(result)
        if not isinstance(result, dict) or result.get("status") not in {"invited", "active", "suspended", "closing", "deleted"}:
            raise AccountFault("account_response_invalid")
        email = result.get("email")
        if email is not None and (not isinstance(email, str) or len(email) > 320):
            raise AccountFault("account_response_invalid")
        if (any(type(result.get(key)) is not bool for key in ("skills_enabled", "closure_requested"))
                or result.get("auth_cleanup_pending") is not None and type(result["auth_cleanup_pending"]) is not bool):
            raise AccountFault("account_response_invalid")
        numbers = ({key: self._credit_number(result.get(key), signed=key == "available_credit_units")
                    for key in ("available_credit_units", "used_credit_units", "reserved_credit_units")} if credits else
                   {key: integer(result.get(key)) for key in ("allowance_tokens", "used_tokens", "reserved_tokens")})
        if not credits and numbers["allowance_tokens"] < numbers["used_tokens"] + numbers["reserved_tokens"]:
            raise AccountFault("account_response_invalid")
        return {**numbers, "id": identifier(result.get("id")), "email": email, "status": result["status"],
                "skills_enabled": result["skills_enabled"], "closure_requested": result["closure_requested"],
                "auth_cleanup_pending": result["auth_cleanup_pending"]}

    def admin_users(self, token, *, filter="all", threshold=None, days=None, track_id=None, search=None,
                    include_deleted=False, sort="created", offset=0, limit=50):
        credits = self.ledger_unit == "microcredits"
        if (filter not in (CREDIT_USER_FILTERS if credits else USER_FILTERS) or sort not in USER_SORTS or type(include_deleted) is not bool
                or type(offset) is not int or not 0 <= offset <= 1000000 or type(limit) is not int or not 1 <= limit <= 100
                or (filter == "low_balance") != (threshold is not None) or (filter in {"trial_ending", "inactive"}) != (days is not None)
                or threshold is not None and (type(threshold) is not int or not 0 <= threshold <= 1000000000000)
                or days is not None and (type(days) is not int or not 1 <= days <= 3650)
                or search is not None and (not isinstance(search, str) or not 1 <= len(search.strip()) <= 320)):
            raise AccountFault("invalid_account_list")
        result = self._rpc("admin_list_editorlm_credit_accounts" if credits else "admin_list_editorlm_accounts", token, {
            "p_filter": filter, "p_threshold": threshold, "p_days": days, "p_track_id": identifier(track_id) if track_id else None,
            "p_search": search.strip() if search else None, "p_include_deleted": include_deleted, "p_sort": sort,
            "p_offset": offset, "p_limit": limit})
        if credits:
            self._credit_contract(result)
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
            available = self._credit_number(row.get("available_credit_units"), signed=True) if credits else row.get("available_tokens")
            if not credits and (type(available) is not int or abs(available) > 9223372036854775807):
                raise AccountFault("account_response_invalid")
            plan = None
            if row.get("plan_name") is not None:
                if (not isinstance(row["plan_name"], str) or not isinstance(row.get("track_name"), str)
                        or row.get("plan_kind") not in {"trial", "personal", "company"}
                        or row.get("plan_status") not in ({"active", "expired", "revoked", "scheduled", "retrying"} if credits else {"active", "expired", "revoked", "scheduled"})
                        or row.get("plan_status") == "retrying" and row.get("plan_kind") != "personal"):
                    raise AccountFault("account_response_invalid")
                plan = {"name": row["plan_name"], "kind": row["plan_kind"], "track_id": identifier(row.get("track_id")),
                        "track_name": row["track_name"], "ends_at": timestamp(row.get("plan_ends_at")), "status": row["plan_status"]}
            rows.append({"id": identifier(row.get("id")), "email": email, "status": row["status"],
                         "created_at": timestamp(row.get("created_at")), "administrator": row["administrator"],
                         ("available_credit_units" if credits else "available_tokens"): available, "pending_request": row["pending_request"], "plan": plan,
                         "last_used_at": timestamp(row["last_used_at"]) if row.get("last_used_at") is not None else None,
                         **({key: self._credit_number(row.get(key)) for key in ("used_credit_units", "reserved_credit_units")}
                            | {key: self._aggregate_number(row.get(key)) for key in ("used_7d_credit_units", "embedding_cost_microusd")}
                            if credits else {key: integer(row.get(key)) for key in ("used_tokens", "reserved_tokens", "used_7d", "cost_microusd")})})
        return {"total": total, "offset": offset, "limit": limit, "rows": rows}

    def admin_user_summary(self, token):
        credits = self.ledger_unit == "microcredits"
        result = self._rpc("admin_get_editorlm_credit_user_summary" if credits else "admin_get_editorlm_user_summary", token, {})
        if not isinstance(result, dict):
            raise AccountFault("account_response_invalid")
        if credits:
            self._credit_contract(result)
            summary = {key: integer(result.get(key)) for key in (*USER_SUMMARY[:-2], "retrying")}
            summary.update({key: self._aggregate_number(result.get(key)) for key in ("month_credit_units", "month_embedding_cost_microusd")})
        else:
            summary = {key: integer(result.get(key)) for key in USER_SUMMARY}
        return {**summary, "month_start": timestamp(result.get("month_start")), "as_of": timestamp(result.get("as_of"))}

    @staticmethod
    def _aggregate_number(value):
        try:
            return aggregate_units(value)
        except ValueError:
            raise AccountFault("account_response_invalid") from None

    def admin_action(self, token, target, action_id, action, reason, amount=0, confirmation=""):
        target, action_id = identifier(target), identifier(action_id)
        if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 300:
            raise AccountFault("invalid_admin_action")
        args = {"p_account_id": target, "p_action_id": action_id, "p_reason": reason.strip()}
        if self.ledger_unit == "microcredits" and action not in {"add_credit", "remove_credit"} and amount not in (0, ""):
            raise AccountFault("invalid_admin_action")
        if action in {"add_credit", "remove_credit"}:
            if self.ledger_unit == "microcredits":
                if action == "add_credit":
                    raise AccountFault("expiring_grant_required")
                units = credit_amount(amount)
                result = self._rpc("admin_remove_editorlm_credits", token, {**args, "p_credits": amount})
                self._credit_contract(result)
                if (self._credit_number(result.get("removed_credit_units")) != units
                        or self._credit_number(result.get("entry_id")) == 0):
                    raise AccountFault("account_response_invalid")
                return result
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
        if self.ledger_unit == "microcredits":
            raise AccountFault("account_service_unavailable")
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
