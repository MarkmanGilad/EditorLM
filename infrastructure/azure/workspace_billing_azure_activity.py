"""Bounded, resource-scoped Activity Log evidence for a correlated VM start.

Missing/incomplete/conflicting audit data never proves that a request failed.
Only compact terminal evidence is retained; provider messages/claims are not.
"""
from datetime import datetime, timezone, timedelta
from urllib.parse import urlencode, urlsplit, parse_qs
from uuid import UUID

SELECT='eventDataId,eventName,eventTimestamp,httpRequest,operationId,operationName,resourceId,status,subStatus,subscriptionId,category'
ACTION='microsoft.compute/virtualmachines/start/action'
OPERATIONS={(ACTION,'POST'),('microsoft.compute/virtualmachines/delete','DELETE'),
            ('microsoft.compute/disks/delete','DELETE'),('microsoft.network/networkinterfaces/delete','DELETE')}


def uuid(value):
    if not isinstance(value,str): raise ValueError('azure_activity_invalid')
    return str(UUID(value))


def timestamp(value):
    if not isinstance(value,str) or len(value)>40: raise ValueError('azure_activity_invalid')
    parsed=datetime.fromisoformat(value.replace('Z','+00:00'))
    if parsed.tzinfo is None: raise ValueError('azure_activity_invalid')
    return parsed.astimezone(timezone.utc)


def interval(since_us, until_us):
    if (type(since_us) is not int or type(until_us) is not int
            or not 0<=since_us<=until_us<2**63): raise ValueError('azure_activity_invalid')
    epoch=datetime(1970,1,1,tzinfo=timezone.utc)
    return (epoch+timedelta(microseconds=max(0,since_us-300_000_000)),
            epoch+timedelta(microseconds=until_us+300_000_000))


def query_path(target, resource, since_us, until_us):
    start,end=interval(since_us,until_us)
    text=lambda value:value.isoformat(timespec='microseconds').replace('+00:00','Z')
    query="eventTimestamp ge '"+text(start)+"' and eventTimestamp le '"+text(end)+"' and resourceUri eq '"+resource+"'"
    base=target.scope.split('/resourceGroups/')[0]+'/providers/Microsoft.Insights/eventtypes/management/values'
    return base+'?'+urlencode({'api-version':'2015-04-01','$filter':query,'$select':SELECT})


def continuation(link, original):
    if not isinstance(link,str) or len(link)>16384 or any(c.isspace() for c in link):
        raise ValueError('azure_activity_page_invalid')
    parsed=urlsplit(link); initial=urlsplit(original)
    if (parsed.scheme!='https' or parsed.netloc!='management.azure.com' or parsed.fragment
            or parsed.path!=initial.path): raise ValueError('azure_activity_page_invalid')
    values=parse_qs(parsed.query,strict_parsing=True); expected=parse_qs(initial.query,strict_parsing=True)
    if any(len(v)!=1 for v in values.values()): raise ValueError('azure_activity_page_invalid')
    tokens=set(values)-set(expected)
    if tokens not in ({'$skiptoken'},{'$skipToken'}): raise ValueError('azure_activity_page_invalid')
    if any(values.get(k)!=v for k,v in expected.items()): raise ValueError('azure_activity_page_invalid')
    token=values[next(iter(tokens))][0]
    if not token or len(token)>8192: raise ValueError('azure_activity_page_invalid')
    return initial.path+'?'+urlencode({k:v[0] for k,v in values.items()})


def receipt(events, target, resource, request_id, since_us, until_us, *, action=ACTION, method='POST'):
    if (action,method) not in OPERATIONS:raise ValueError('azure_activity_invalid')
    request_id=uuid(request_id); start,end=interval(since_us,until_us)
    subscription=target.scope.split('/')[2]
    relevant=[]; anchors=set(); seen={}
    field=lambda event,key:(event.get(key) or {}).get('value') if isinstance(event.get(key),dict) else None
    for event in events:
        if not isinstance(event,dict): raise ValueError('azure_activity_invalid')
        if (not isinstance(event.get('resourceId'),str) or event['resourceId'].casefold()!=resource.casefold()
                or str(field(event,'operationName')).casefold()!=action
                or field(event,'category')!='Administrative'): continue
        if uuid(event.get('subscriptionId'))!=subscription: raise ValueError('azure_activity_invalid')
        when=timestamp(event.get('eventTimestamp'))
        if not start<=when<=end: continue
        operation=uuid(event.get('operationId')); event_id=uuid(event.get('eventDataId'))
        http=event.get('httpRequest') or {}
        if not isinstance(http,dict): raise ValueError('azure_activity_invalid')
        client=uuid(http['clientRequestId']) if http.get('clientRequestId') else None
        if client==request_id and http.get('method')==method: anchors.add(operation)
        value=(operation,client,field(event,'eventName'),field(event,'status'),field(event,'subStatus'),event['eventTimestamp'])
        if event_id in seen and seen[event_id]!=value: raise ValueError('azure_activity_conflict')
        seen[event_id]=value; relevant.append((event_id,value))
    if len(anchors)!=1: return None
    operation=next(iter(anchors)); terminals=[]
    for event_id,(op,client,name,state,substatus,when) in relevant:
        if op!=operation: continue
        if client is not None and client!=request_id: raise ValueError('azure_activity_conflict')
        if name=='EndRequest' and state in ('Succeeded','Failed','Canceled') and substatus not in ('Accepted','202'):
            terminals.append({'status':state,'operationId':operation,'eventDataId':event_id,
                              'clientRequestId':request_id,'eventTimestamp':when})
    if not terminals or len({r['status'] for r in terminals})!=1: return None
    return sorted(terminals,key=lambda r:(r['eventTimestamp'],r['eventDataId']))[-1]


def check_receipt(value, request_id):
    if (not isinstance(value,dict) or set(value)!={'status','operationId','eventDataId','clientRequestId','eventTimestamp'}
            or value['status'] not in ('Succeeded','Failed','Canceled')
            or uuid(value['clientRequestId'])!=request_id): raise ValueError('azure_activity_invalid')
    uuid(value['operationId']); uuid(value['eventDataId']); timestamp(value['eventTimestamp'])


def read_receipt(get, target, resource, request_id, since_us, until_us, *, action=ACTION, method='POST'):
    if (action,method) not in OPERATIONS:raise ValueError('azure_activity_invalid')
    original=query_path(target,resource,since_us,until_us); path=original
    events=[]; visited=set()
    for _ in range(4):
        if path in visited: raise ValueError('azure_activity_page_invalid')
        visited.add(path)
        status,_,page=get(path)
        if type(status) is not int or status!=200 or not isinstance(page,dict) or not isinstance(page.get('value'),list):
            return None
        events.extend(page['value'])
        if len(events)>10000: return None
        next_link=page.get('nextLink')
        if next_link is None or next_link=='': return receipt(events,target,resource,request_id,since_us,until_us,action=action,method=method)
        path=continuation(next_link,original)
    return None  # A truncated scan is not terminal evidence.
