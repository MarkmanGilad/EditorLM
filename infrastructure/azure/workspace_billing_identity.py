"""Explicit new-account identity target; parsing performs no network requests.

The operator supplies the same project/origin/unit as AccountDeployment in the
account service. Nothing here provisions credentials, a service or a database.
"""
from dataclasses import dataclass
from datetime import datetime
import re
from uuid import UUID

from workspace_billing_client import checked_account_origin

LEGACY_PROJECT = 'kggaqypblwbpttlovtns'


@dataclass(frozen=True)
class BillingIdentityTarget:
    project_ref: str
    account_origin: str

    @property
    def auth_url(self):
        return 'https://' + self.project_ref + '.supabase.co/auth/v1/user'

    @property
    def billing_url(self):
        return 'https://' + self.project_ref + '.supabase.co/rest/v1/rpc/get_current_editorlm_credit_billing'

    @property
    def closure_url(self):
        return 'https://' + self.project_ref + '.supabase.co/rest/v1/rpc/get_current_editorlm_credit_closure'


def checked_closing_inventory(value, inventory_id):
    """Validate the owner-scoped RPC before permitting an inventory replay.

    This authorizes neither workspace access nor resource execution. The
    caller must still have the protected original observation on disk.
    """
    try:
        if (not isinstance(value, dict) or set(value) != {'balance_unit', 'units_per_credit', 'state',
                'action_id', 'scope', 'confirmed_credit_units', 'confirmed_at', 'inventory_id', 'blockers'}
                or value['balance_unit'] != 'microcredits' or value['units_per_credit'] != '1000000'
                or value['state'] != 'closing' or value['inventory_id'] != inventory_id
                or str(UUID(value['action_id'])) != value['action_id']
                or value['scope'] not in ('retain_documents', 'delete_documents')
                or not isinstance(value['confirmed_credit_units'], str)
                or not re.fullmatch(r'0|[1-9][0-9]{0,18}', value['confirmed_credit_units'])
                or int(value['confirmed_credit_units']) > 9223372036854775807
                or not isinstance(value['confirmed_at'], str)
                or datetime.fromisoformat(value['confirmed_at'].replace('Z', '+00:00')).tzinfo is None
                or not isinstance(value['blockers'], list)
                or not all(isinstance(item, str) for item in value['blockers'])
                or len(value['blockers']) != len(set(value['blockers']))
                or not set(value['blockers']) <= {'administrator_coordination_required', 'company_coordination_required',
                    'unsettled_work', 'subscription_cancellation_pending', 'payment_reconciliation_pending',
                    'adjustment_reconciliation_pending', 'financial_review_pending', 'legal_hold',
                    'resource_confirmation_pending'}):
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise ValueError('workspace_closure_identity_invalid') from None


def identity_target(configuration):
    descriptor = configuration.get('accountDeployment')
    if (configuration.get('deploymentTarget') != 'dedicated-test'
            or not isinstance(descriptor, dict)
            or set(descriptor) != {'name', 'projectRef', 'origin', 'ledgerUnit'}
            or descriptor.get('name') != 'credits-new-azure'
            or descriptor.get('ledgerUnit') != 'microcredits'
            or not isinstance(descriptor.get('projectRef'), str)
            or not re.fullmatch(r'[a-z]{20}', descriptor['projectRef'])
            or descriptor['projectRef'] == LEGACY_PROJECT
            or not isinstance(configuration.get('publishableKey'), str)
            or not re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]+', configuration['publishableKey'])):
        raise ValueError('workspace_account_target_invalid')
    try:
        origin = checked_account_origin(descriptor['origin'])
    except ValueError:
        raise ValueError('workspace_account_target_invalid') from None
    return BillingIdentityTarget(descriptor['projectRef'], origin)
