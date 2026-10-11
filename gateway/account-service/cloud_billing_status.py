"""Bounded owner-only current compute evidence from the dedicated controller."""
import json
import httpx
from datetime import datetime,timedelta,timezone

from account_deployment import AccountDeployment
from account_gateway import AccountFault, _token, identifier
from cloud_workspace_client import workspace_target
from credit_values import credit_units

POWERS={'not-created','running','deallocated','absent','unknown'}
OPERATIONS={'none','starting','stopping','archiving','restoring','changing','closing','unknown'}
FIELDS={'schemaVersion','userId','observedAtUs','power','operation','funding','fundingReason',
        'hourlyCreditUnits','rateRevision','rateAppliesUntilUs','chargeMode','stopBlocker','workloadObservedAtUs'}


def require(value):
    if not value:raise AccountFault('account_response_invalid')


def checked_status(value,user):
    identifier(user)
    try:
        require(isinstance(value,dict) and set(value)==FIELDS)
        require(type(value['schemaVersion']) is int and value['schemaVersion']==1 and value['userId']==user)
        choices={'power':POWERS,'operation':OPERATIONS,'funding':{'inactive','unknown','funded','grace','draining'},
            'chargeMode':{'inactive','unknown','reserved','operator-covered'},
            'stopBlocker':{'not-running','operation','unknown','none','editor','background'}}
        require(all(isinstance(value[k],str) and value[k] in options for k,options in choices.items()))
        observed=credit_units(value['observedAtUs'])
        datetime(1970,1,1,tzinfo=timezone.utc)+timedelta(microseconds=observed)
        if value['stopBlocker'] in {'none','editor','background'}:
            workload=credit_units(value['workloadObservedAtUs'])
            require(value['power']=='running' and value['operation']=='none' and 0<=observed-workload<=90_000_000)
        else:require(value['workloadObservedAtUs'] is None)
        require(value['fundingReason'] is None or isinstance(value['fundingReason'],str) and value['fundingReason'] in {'funding_denied','account_service_unavailable'})
        require(value['funding']=='draining' or value['fundingReason'] is None)
        rate=value['hourlyCreditUnits']; revision=value['rateRevision']; end=value['rateAppliesUntilUs']
        if value['chargeMode']=='reserved':
            require(value['power']=='running' and credit_units(rate)>0 and credit_units(end)>observed)
            require(type(revision) is int and 1<=revision<=2147483647)
        else: require(rate is None and revision is None and end is None)
        if value['power'] in {'not-created','deallocated','absent'}:
            require(value['chargeMode']=='inactive' and value['funding']=='inactive' and value['stopBlocker']=='not-running')
        elif value['power']=='unknown':
            require(value['chargeMode']=='unknown' and value['funding']=='unknown' and value['stopBlocker']=='unknown')
        else:
            require(value['chargeMode']!='inactive' and value['funding']!='inactive' and value['stopBlocker']!='not-running')
        require(value['funding']!='funded' or value['chargeMode']=='reserved')
        require(value['funding']!='grace' or value['chargeMode']=='operator-covered')
        require(value['funding']!='draining' or value['fundingReason'] is not None)
        return dict(value)
    except (ValueError,TypeError,KeyError,OverflowError):raise AccountFault('account_response_invalid') from None


def unique_object(items):
    result={}
    for key,value in items:
        if key in result:raise ValueError('duplicate field')
        result[key]=value
    return result


def read_status(token,user,*,deployment,transport=None):
    return owner_call(token,user,deployment=deployment,transport=transport,route='billing-status',check=checked_status)


def checked_stop(value,user):
    identifier(user)
    require(isinstance(value,dict) and set(value)=={'schemaVersion','userId','action'}
            and type(value['schemaVersion']) is int and value['schemaVersion']==1 and value['userId']==user
            and isinstance(value['action'],str) and value['action'] in {'accepted','busy','unavailable'})
    return value['action']


def request_stop(token,user,*,deployment,transport=None):
    return owner_call(token,user,deployment=deployment,transport=transport,route='owner-stop',check=checked_stop)


def owner_call(token,user,*,deployment,transport,route,check):
    if not isinstance(deployment,AccountDeployment) or deployment.name!='credits-new-azure':
        raise AccountFault('account_configuration_invalid')
    endpoint,_=workspace_target(deployment)
    try:
        with httpx.Client(transport=transport,trust_env=False,follow_redirects=False,timeout=httpx.Timeout(35,connect=5)) as client:
            with client.stream('POST',endpoint+'/'+route,json={},headers={
                    'Authorization':'Bearer '+_token(token),'Content-Type':'application/json','Cache-Control':'no-store'}) as response:
                if response.status_code in (401,403):raise AccountFault('request_not_allowed')
                if response.status_code in (408,429) or response.status_code>=500:raise AccountFault('account_service_unavailable')
                if response.status_code!=200:raise AccountFault('account_response_invalid')
                data=bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data)>4096:raise AccountFault('account_response_invalid')
                try:value=json.loads(data,object_pairs_hook=unique_object)
                except (ValueError,UnicodeError):raise AccountFault('account_response_invalid') from None
                return check(value,user)
    except httpx.HTTPError:raise AccountFault('account_service_unavailable') from None
