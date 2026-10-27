"""Verified account-to-control request. No Coder administrator credential here."""
import re
import logging
import json
from urllib.parse import urlsplit

import httpx
from account_gateway import AccountFault
from account_deployment import AccountDeployment, NEW_CLOUD_ORIGIN, NEW_WORKSPACE_DOMAIN

ENDPOINT = 'https://cloud.editorlm.com/api/editorlm/workspace'


def workspace_target(deployment=None):
    if deployment is None:
        return ENDPOINT, "workspaces.editorlm.com"
    if not isinstance(deployment, AccountDeployment):
        raise AccountFault('account_configuration_invalid')
    if deployment.ledger_unit == "microcredits":
        return NEW_CLOUD_ORIGIN + '/api/editorlm/workspace', NEW_WORKSPACE_DOMAIN
    return ENDPOINT, "workspaces.editorlm.com"


def checked_workspace(value, user_id, *, deployment=None):
    _, domain = workspace_target(deployment)
    workspace_name = 'integration-workspace' if isinstance(deployment, AccountDeployment) and deployment.name == 'credits-new-azure' else 'my-workspace'
    if (not isinstance(value, dict) or value.get('schemaVersion') != 1 or value.get('userId') != user_id
            or value.get('status') not in {'pending', 'ready'}
            or not isinstance(value.get('bridgeKeyHash'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', value['bridgeKeyHash'])):
        raise AccountFault('account_response_invalid')
    allowed = {'schemaVersion', 'userId', 'status', 'bridgeKeyHash'} | ({'url'} if value['status'] == 'ready' else set())
    if value['status'] == 'pending' and value.get('reason') in {'capacity', 'release-update'}:
        allowed.add('reason')
    if set(value) != allowed or type(value['schemaVersion']) is not int:
        raise AccountFault('account_response_invalid')
    if value['status'] == 'ready':
        parts = urlsplit(value.get('url', ''))
        if (parts.scheme != 'https' or parts.username or parts.password or parts.port not in (None, 443)
                or parts.path not in ('', '/') or parts.query or parts.fragment
                or not re.fullmatch(r'editorlm--' + re.escape(workspace_name) + r'--[a-z0-9-]+\.' + re.escape(domain), parts.hostname or '')
                or len((parts.hostname or '').split('.')[0]) > 63):
            raise AccountFault('account_response_invalid')
    elif 'url' in value:
        raise AccountFault('account_response_invalid')
    return value


def prepare_workspace(access_token, user_id, *, transport=None, deployment=None):
    endpoint, _ = workspace_target(deployment)
    try:
        with httpx.Client(transport=transport, trust_env=False, follow_redirects=False,
                          timeout=httpx.Timeout(35, connect=5)) as client:
            with client.stream('POST', endpoint, json={}, headers={'Authorization': 'Bearer ' + access_token,
                    'Content-Type': 'application/json', 'Cache-Control': 'no-store'}) as response:
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 8192:
                        raise AccountFault('account_response_invalid')
                if response.status_code == 402:
                    raise AccountFault('workspace_start_denied')
                if response.status_code in (401, 403):
                    raise AccountFault('request_not_allowed')
                if (response.status_code == 503 and isinstance(deployment, AccountDeployment)
                        and deployment.name == 'credits-new-azure'
                        and response.headers.get('content-type', '').startswith('application/json')):
                    try:
                        terminal = json.loads(data) == {'error': 'workspace_start_failed'}
                    except ValueError:
                        terminal = False
                    if terminal:
                        raise AccountFault('workspace_start_failed')
                if response.status_code in (408, 429) or response.status_code >= 500:
                    raise AccountFault('account_service_unavailable')
                if response.status_code != 200 or not response.headers.get('content-type', '').startswith('application/json'):
                    logging.getLogger(__name__).warning('Workspace response rejected: status=%d json=%s',
                        response.status_code, response.headers.get('content-type', '').startswith('application/json'))
                    raise AccountFault('account_response_invalid')
                try:
                    return checked_workspace(json.loads(data), user_id, deployment=deployment)
                except ValueError:
                    raise AccountFault('account_response_invalid') from None
    except httpx.HTTPError:
        raise AccountFault('account_service_unavailable') from None


def prepare_closure_inventory(access_token, user_id, inventory_id, *, deployment, transport=None):
    """Use the existing owner-authenticated controller path, on the new target only."""
    from account_gateway import _token, timestamp
    from credit_closure_gateway import uuid, digest
    import json
    if not isinstance(deployment, AccountDeployment) or deployment.name != 'credits-new-azure':
        raise AccountFault('account_configuration_invalid')
    uuid(user_id); uuid(inventory_id)
    endpoint, _ = workspace_target(deployment)
    try:
        with httpx.Client(transport=transport, trust_env=False, follow_redirects=False,
                          timeout=httpx.Timeout(35, connect=5)) as client:
            with client.stream('POST', endpoint + '/closure-inventory', json={'inventory_id': inventory_id},
                               headers={'Authorization': 'Bearer ' + _token(access_token),
                                        'Content-Type': 'application/json', 'Cache-Control': 'no-store'}) as response:
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 8192:
                        raise AccountFault('account_response_invalid')
                if response.status_code in (401, 403):
                    raise AccountFault('request_not_allowed')
                if response.status_code in (408, 429) or response.status_code >= 500:
                    raise AccountFault('account_service_unavailable')
                if response.status_code == 409:
                    raise AccountFault('closure_inventory_changed')
                if response.status_code != 200 or not response.headers.get('content-type', '').startswith('application/json'):
                    raise AccountFault('account_response_invalid')
                result = json.loads(data)
                if (not isinstance(result, dict) or set(result) != {'account_id', 'controller_id', 'workspace_id',
                        'binding_revision', 'id', 'manifest_sha256', 'expires_at'}
                        or result['account_id'] != user_id or result['id'] != inventory_id
                        or type(result['binding_revision']) is not int or not 0 <= result['binding_revision'] <= 2147483647):
                    raise AccountFault('account_response_invalid')
                uuid(result['controller_id']); digest(result['manifest_sha256']); timestamp(result['expires_at'])
                if result['workspace_id'] is not None:
                    uuid(result['workspace_id'])
                elif result['binding_revision'] != 0:
                    raise AccountFault('account_response_invalid')
                return result
    except (ValueError, TypeError):
        raise AccountFault('account_response_invalid') from None
    except httpx.HTTPError:
        raise AccountFault('account_service_unavailable') from None


def execute_closure_step(access_token, user_id, inventory_id, action_id, *, deployment, transport=None):
    """Advance the confirmed inventory on a manual owner continuation request."""
    from account_gateway import _token
    from credit_closure_gateway import uuid
    import json
    if not isinstance(deployment, AccountDeployment) or deployment.name != 'credits-new-azure':
        raise AccountFault('account_configuration_invalid')
    uuid(user_id);uuid(inventory_id);uuid(action_id)
    endpoint,_=workspace_target(deployment)
    try:
        with httpx.Client(transport=transport,trust_env=False,follow_redirects=False,
                          timeout=httpx.Timeout(35,connect=5)) as client:
            with client.stream('POST',endpoint+'/closure-execute',json={'inventory_id':inventory_id},
                    headers={'Authorization':'Bearer '+_token(access_token),'Content-Type':'application/json','Cache-Control':'no-store'}) as response:
                data=bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data)>8192:raise AccountFault('account_response_invalid')
                if response.status_code in (401,403):raise AccountFault('request_not_allowed')
                if response.status_code in (408,429) or response.status_code>=500:raise AccountFault('account_service_unavailable')
                if response.status_code==409:raise AccountFault('closure_execution_not_ready')
                if response.status_code!=200 or not response.headers.get('content-type','').startswith('application/json'):
                    raise AccountFault('account_response_invalid')
                result=json.loads(data)
                if not isinstance(result,dict) or result.get('action_id')!=action_id:raise AccountFault('account_response_invalid')
                if result.get('recorded') is True:
                    if (set(result)!={'recorded','account_id','controller_id','action_id','inventory_id'}
                            or result['account_id']!=user_id or result['inventory_id']!=inventory_id):
                        raise AccountFault('account_response_invalid')
                    uuid(result['controller_id'])
                elif set(result)!={'state','action_id'} or result['state'] not in {'working','pending','requires_attention'}:
                    raise AccountFault('account_response_invalid')
                return result
    except (ValueError,TypeError):raise AccountFault('account_response_invalid') from None
    except httpx.HTTPError:raise AccountFault('account_service_unavailable') from None
