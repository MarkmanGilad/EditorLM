"""Controller completion receipts; hashes bind evidence, not provider truth.

The resource executor must independently verify every deletion/preservation.
This HTTP contract never accepts an account/controller ID from the request.
"""
from datetime import datetime
import hashlib
import json
import re

from machine_billing import identifier


FIELDS={'action_id','inventory_id','manifest_sha256','results','observed_at','evidence_sha256'}
KINDS={'workspace','vm','os_disk','documents_disk','network'}


def validate_resources(payload):
    if not isinstance(payload,dict) or set(payload)!=FIELDS:
        raise ValueError('closure_resource_receipt_invalid')
    for key in ('action_id','inventory_id'):identifier(payload[key])
    for key in ('manifest_sha256','evidence_sha256'):
        if not isinstance(payload[key],str) or not re.fullmatch('[a-f0-9]{64}',payload[key]):
            raise ValueError('closure_resource_receipt_invalid')
    stamp=payload['observed_at']
    if not isinstance(stamp,str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z',stamp):
        raise ValueError('closure_resource_receipt_invalid')
    datetime.fromisoformat(stamp.replace('Z','+00:00'))
    rows=payload['results']
    if not isinstance(rows,list) or len(rows)>32:raise ValueError('closure_resource_receipt_invalid')
    seen=set()
    for item in rows:
        if (not isinstance(item,dict) or set(item)!={'id','kind','state'}
                or not isinstance(item['kind'],str) or item['kind'] not in KINDS
                or not isinstance(item['state'],str) or item['state'] not in {'deleted','preserved'}
                or (item['state']=='preserved' and item['kind']!='documents_disk')
                or not isinstance(item['id'],str) or not 1<=len(item['id'])<=2048
                or any(ord(c)<32 or ord(c)==127 for c in item['id']) or item['id'].casefold() in seen):
            raise ValueError('closure_resource_receipt_invalid')
        seen.add(item['id'].casefold())


def resources_proof_request(payload):
    validate_resources(payload)
    rows=json.dumps(payload['results'],sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False)
    if len(rows)>32768:raise ValueError('closure_resource_receipt_invalid')
    intent={key:payload[key] for key in FIELDS-{'results'}}
    intent['results_transport_sha256']=hashlib.sha256(rows.encode('utf-8')).hexdigest()
    return intent,rows


def validate_resources_receipt(result,identity,payload):
    expected=dict(recorded=True,account_id=identity.account_id,controller_id=identity.controller_id,
                  action_id=payload['action_id'],inventory_id=payload['inventory_id'])
    if not isinstance(result,dict) or result!=expected or result.get('recorded') is not True:
        raise ValueError('closure_resource_response_invalid')
    return result
