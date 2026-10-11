"""Bounded owner-only read of the new controller's storage expansion status."""
import json

import httpx

from account_deployment import AccountDeployment
from account_gateway import AccountFault, _token, identifier
from cloud_workspace_client import workspace_target

STATES={'not-created','restart-required','expanding','finishing','review','applied','not-required','unavailable'}


def checked_status(value,user):
    identifier(user)
    if (not isinstance(value,dict) or set(value)!={'schemaVersion','userId','state','quotaGiB','expansionGiB'}
            or type(value['schemaVersion']) is not int or value['schemaVersion']!=1 or value['userId']!=user
            or not isinstance(value['state'],str) or value['state'] not in STATES):raise AccountFault('account_response_invalid')
    def size(v):return type(v) is int and 1<=v<=2147483647
    quota,target=value['quotaGiB'],value['expansionGiB']
    if value['state']=='unavailable':valid=quota is None and target is None
    elif value['state'] in {'expanding','finishing','review','applied'}:
        valid=size(quota) and size(target) and (value['state']!='applied' or target>=quota)
    else:valid=size(quota) and target is None
    if not valid:raise AccountFault('account_response_invalid')
    return value


def read_status(token,user,*,deployment,transport=None):
    if not isinstance(deployment,AccountDeployment) or deployment.name!='credits-new-azure':
        raise AccountFault('account_configuration_invalid')
    endpoint,_=workspace_target(deployment)
    try:
        with httpx.Client(transport=transport,trust_env=False,follow_redirects=False,timeout=httpx.Timeout(35,connect=5)) as client:
            with client.stream('POST',endpoint+'/storage-status',json={},headers={
                    'Authorization':'Bearer '+_token(token),'Content-Type':'application/json','Cache-Control':'no-store'}) as response:
                if response.status_code in (401,403):raise AccountFault('request_not_allowed')
                if response.status_code in (408,429) or response.status_code>=500:raise AccountFault('account_service_unavailable')
                if response.status_code!=200:raise AccountFault('account_response_invalid')
                data=bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data)>4096:raise AccountFault('account_response_invalid')
                try:value=json.loads(data)
                except (ValueError,UnicodeError):raise AccountFault('account_response_invalid') from None
                return checked_status(value,user)
    except httpx.HTTPError:raise AccountFault('account_service_unavailable') from None
