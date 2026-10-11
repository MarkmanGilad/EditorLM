"""Owner-only cloud closure contract. Monetary commands retain exact wire strings."""
import copy
import re

from account_gateway import AccountFault, identifier, timestamp
from credit_values import credit_units

NOTICE = 'credit-cloud-closure-v1'
SCOPES = ('retain_documents', 'delete_documents')
KINDS = ('workspace', 'vm', 'os_disk', 'documents_disk', 'network')
BLOCKERS = ('administrator_coordination_required', 'company_coordination_required', 'unsettled_work',
            'subscription_cancellation_pending', 'payment_reconciliation_pending',
            'adjustment_reconciliation_pending', 'financial_review_pending', 'legal_hold',
            'resource_confirmation_pending')


def uuid(value):
    if identifier(value) != value:
        raise AccountFault('account_response_invalid')
    return value


def digest(value):
    if not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value):
        raise AccountFault('account_response_invalid')


def checked_snapshot(value):
    try:
        if not isinstance(value, dict) or value.get('balance_unit') != 'microcredits' or value.get('units_per_credit') != '1000000':
            raise ValueError()
        fields = {'balance_unit', 'units_per_credit', 'state'}
        if value['state'] == 'confirmation_required':
            fields |= {'notice_version', 'inventory_id', 'manifest', 'manifest_sha256', 'expires_at',
                       'remaining_credit_units', 'reserved_credit_units'}
            uuid(value['inventory_id']); digest(value['manifest_sha256']); timestamp(value['expires_at'])
            if value['notice_version'] != NOTICE or credit_units(value['reserved_credit_units']) > credit_units(value['remaining_credit_units']):
                raise ValueError()
            manifest = value['manifest']
            if not isinstance(manifest, dict) or set(manifest) != {'controller_id', 'workspace_id', 'resources'}:
                raise ValueError()
            uuid(manifest['controller_id'])
            if manifest['workspace_id'] is not None:
                uuid(manifest['workspace_id'])
            resources = manifest['resources']
            if not isinstance(resources, list) or len(resources) > 32 or manifest['workspace_id'] is None and resources:
                raise ValueError()
            seen = set()
            for item in resources:
                if (not isinstance(item, dict) or set(item) != {'kind', 'id'} or item['kind'] not in KINDS
                        or not isinstance(item['id'], str) or not 1 <= len(item['id']) <= 2048
                        or any(ord(c) < 32 or ord(c) == 127 for c in item['id']) or item['id'].casefold() in seen):
                    raise ValueError()
                seen.add(item['id'].casefold())
        elif value['state'] in ('closing', 'closed', 'closed_auth_cleanup_pending'):
            fields |= {'action_id', 'scope', 'confirmed_credit_units', 'blockers'}
            uuid(value['action_id']); credit_units(value['confirmed_credit_units'])
            if value['scope'] not in SCOPES or not isinstance(value['blockers'], list):
                raise ValueError()
            blockers = value['blockers']
            if any(not isinstance(item, str) or item not in BLOCKERS for item in blockers) or len(set(blockers)) != len(blockers):
                raise ValueError()
            if value['state'] == 'closing':
                fields |= {'confirmed_at', 'inventory_id'}
                uuid(value['inventory_id']); timestamp(value['confirmed_at'])
            else:
                fields |= {'cancelled_credit_units', 'closed_at', 'retention_until'}
                credit_units(value['cancelled_credit_units']); timestamp(value['closed_at']); timestamp(value['retention_until'])
                if blockers:
                    raise ValueError()
        else:
            raise ValueError()
        if set(value) != fields:
            raise ValueError()
    except (KeyError, ValueError, TypeError, AccountFault):
        raise AccountFault('account_response_invalid') from None
    return copy.deepcopy(value)


class CreditClosureGateway:
    def __init__(self, gateway):
        if gateway.ledger_unit != 'microcredits':
            raise AccountFault('account_configuration_invalid')
        self.gateway = gateway

    def preview(self, token):
        return checked_snapshot(self.gateway._rpc('get_current_editorlm_credit_closure', token, {}))

    def request(self, token, command):
        result = checked_snapshot(self.gateway._rpc('request_editorlm_credit_account_closure', token, command))
        if (result['state'] == 'confirmation_required'
                or any(result[key] != command['p_' + key] for key in ('action_id', 'scope', 'confirmed_credit_units'))
                or result['state'] == 'closing' and result['inventory_id'] != command['p_inventory_id']):
            raise AccountFault('account_response_invalid')
        return result

    def finish(self, token, expected):
        uuid(expected['action_id'])
        result=checked_snapshot(self.gateway._rpc('finish_editorlm_credit_account_closure',token,
                                                  {'p_action_id':expected['action_id']}))
        if (result['state']=='confirmation_required'
                or any(result[key]!=expected[key] for key in ('action_id','scope','confirmed_credit_units'))
                or result['state']=='closing' and result['inventory_id']!=expected['inventory_id']):
            raise AccountFault('account_response_invalid')
        return result
