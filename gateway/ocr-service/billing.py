"""Fixed-target account metadata client. No document argument or provider calls.

Mutating calls are never retried here. The durable OCR journal must recover the
same job/receipt; a recovered dispatch receipt is not permission to send again.
"""
import http.client
import json
import re
from urllib.parse import urlsplit

from service import Fault, identifier

MAX_RESPONSE = 16384
LOCALES = {'auto','en','he','fr','ar','ru','es','de','it','pt','uk','pl','nl','tr','el','hi','ja','ko','zh-Hans','zh-Hant'}


def object_pairs(pairs):
    result = {}
    for key,value in pairs:
        if key in result: raise ValueError('duplicate field')
        result[key] = value
    return result


def sha(value):
    if not isinstance(value,str) or not re.fullmatch(r'[a-f0-9]{64}',value):
        raise Fault('azure_ocr_request_invalid')
    return value


def units(value):
    if (not isinstance(value,str) or not re.fullmatch(r'0|[1-9][0-9]{0,18}',value)
            or int(value)>9223372036854775807): raise ValueError('invalid credit receipt')
    return int(value)


class Billing:
    def __init__(self, deployment_id, service_id, credential, *, connection=http.client.HTTPSConnection):
        try:
            identifier(service_id)
            match = re.fullmatch(r'credits-new-azure:([a-z]{20}):(https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?editorlm\.com)',deployment_id)
            if not match or match[1]=='kggaqypblwbpttlovtns': raise ValueError()
            host = urlsplit(match[2]).hostname
            if host in {'app.editorlm.com','skills.editorlm.com','www.editorlm.com','cloud.editorlm.com',
                        'workspaces.editorlm.com','test-cloud.editorlm.com','test-workspaces.editorlm.com','ocr.editorlm.com'}:
                raise ValueError()
            if not callable(credential) or not callable(connection): raise ValueError()
        except (ValueError,TypeError,AttributeError,Fault):
            raise ValueError('ocr_billing_configuration_invalid') from None
        self.deployment_id,self.service_id,self.host = deployment_id,service_id,host
        self.credential,self.connection = credential,connection

    def _request(self, action, payload):
        c = None
        try:
            token = self.credential()
            if not isinstance(token,str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}',token): raise ValueError()
            raw = json.dumps(payload,separators=(',',':'),allow_nan=False).encode('utf-8')
            c = self.connection(self.host,timeout=20)
            c.request('POST','/internal/ocr-billing/'+action,body=raw,
                      headers={'Authorization':'Bearer '+token,'Content-Type':'application/json','Accept':'application/json'})
            response = c.getresponse()
            body = response.read(MAX_RESPONSE+1)
            if len(body)>MAX_RESPONSE: raise ValueError()
            if response.getheader('Content-Type','').split(';')[0].strip()!='application/json': raise ValueError()
            result = json.loads(body,object_pairs_hook=object_pairs)
            if response.status != 200:
                if not isinstance(result,dict) or set(result)!={'error'}: raise ValueError()
                code = result['error']
                if response.status==401 and code=='ocr_authentication_required': raise Fault('azure_ocr_authentication_required',401)
                if response.status==402 and code in ('allowance_exhausted','entitlement_required'): raise Fault('azure_ocr_allowance_required',402)
                if response.status==403 and code=='ocr_consent_required': raise Fault('azure_ocr_consent_required',403)
                if response.status==403 and code=='ocr_operator_required': raise Fault('azure_ocr_operator_required',403)
                if response.status in (400,403) and code in ('ocr_request_invalid','ocr_request_not_allowed'):
                    raise Fault('azure_ocr_request_invalid',response.status)
                if response.status==429 and code=='ocr_billing_unavailable':
                    try: delay=min(3600,max(1,int(response.getheader('Retry-After') or 60)))
                    except (ValueError,TypeError): delay=60
                    raise Fault('azure_ocr_unavailable',429,delay)
                raise ValueError()
            if action=='operator':
                if (not isinstance(result,dict) or set(result)!={'schema_version','action','service_id','deployment_id','operator_id','mfa_verified'}
                        or type(result['schema_version']) is not int or result['schema_version']!=1
                        or result['action']!='operator' or result['service_id']!=self.service_id
                        or result['deployment_id']!=self.deployment_id or result['mfa_verified'] is not True):raise ValueError()
                try:return identifier(result['operator_id'])
                except Fault:raise ValueError() from None
            if action=='identity':
                if not isinstance(result,dict) or set(result)!={'account_id'}: raise ValueError()
                try: return identifier(result['account_id'])
                except Fault: raise ValueError() from None
            return self._receipt(action,payload,result)
        except Fault as error:
            if (error.code,error.status) not in {
                    ('azure_ocr_authentication_required',401),('azure_ocr_allowance_required',402),
                    ('azure_ocr_consent_required',403),('azure_ocr_request_invalid',400),
                    ('azure_ocr_operator_required',403),
                    ('azure_ocr_request_invalid',403),('azure_ocr_unavailable',429)}:
                raise Fault('azure_ocr_unavailable',503) from None
            raise
        except Exception: raise Fault('azure_ocr_unavailable',503) from None
        finally:
            if c is not None:
                try: c.close()
                except Exception: pass

    def _receipt(self, action, payload, value):
        if (not isinstance(value,dict) or set(value)!={'schema_version','service_id','deployment_id','action','account_id','id','receipt'}
                or type(value['schema_version']) is not int or value['schema_version']!=1
                or value['service_id']!=self.service_id or value['deployment_id']!=self.deployment_id
                or value['action']!=action or value['account_id']!=payload['account_id'] or value['id']!=payload.get('id')
                or not isinstance(value['receipt'],dict)): raise ValueError()
        receipt=value['receipt']
        if action in ('admit','upload'):
            if (set(receipt)!={'service_id','deployment_id','policy_revision','resource','region','consent_action_id','consent_source','consent_version'}
                    or receipt['service_id']!=self.service_id or receipt['deployment_id']!=self.deployment_id
                    or type(receipt['policy_revision']) is not int or receipt['policy_revision']<1
                    or receipt['consent_version']!=f"ocr-policy:{self.service_id}:{receipt['policy_revision']}"
                    or receipt['consent_source'] not in ('trial_activation','trial_transfer','account_consent')): raise ValueError()
            try: identifier(receipt['consent_action_id'])
            except Fault: raise ValueError() from None
        elif action=='reject':
            if (set(receipt)!={'attempt_id','rejected','provider_status','rejection_sha256'} or receipt['rejected'] is not True
                    or type(receipt['provider_status']) is not int or receipt['provider_status']!=429
                    or any(receipt[key]!=payload[key] for key in ('attempt_id','rejection_sha256'))): raise ValueError()
            return receipt
        elif action=='delivery':
            if (set(receipt)!={'recorded','pages','result_sha256'} or receipt['recorded'] is not True
                    or type(receipt['pages']) is not int or receipt['pages']!=payload['pages']
                    or receipt['result_sha256']!=payload['result_sha256']): raise ValueError()
            return receipt
        else:
            keys={'balance_unit','units_per_credit','reservation_id','account_id','payload_sha256','pages','resource',
                  'locale','consent_version','region','rate_revision','reserved_credit_units','charged_credit_units',
                  'measured_pages','state','outcome','receipt_sha256'}
            if action=='dispatch': keys.update({'dispatch_permitted','attempt_id','attempt_state'})
            if receipt.get('unmetered') is True: keys.add('unmetered')
            if (set(receipt)!=keys or receipt['balance_unit']!='microcredits' or receipt['units_per_credit']!='1000000'
                    or receipt['reservation_id']!=payload['id'] or receipt['account_id']!=payload['account_id']
                    or type(receipt['pages']) is not int or not 1<=receipt['pages']<=16
                    or type(receipt['rate_revision']) is not int or receipt['rate_revision']<1
                    or not isinstance(receipt['locale'],str) or receipt['locale'] not in LOCALES
                    or not isinstance(receipt['consent_version'],str)
                    or not re.fullmatch('ocr-policy:'+re.escape(self.service_id)+r':[1-9][0-9]*',receipt['consent_version'])
                    or (units(receipt['reserved_credit_units'])==0) != (receipt.get('unmetered') is True)): raise ValueError()
            if not isinstance(receipt['payload_sha256'],str) or not re.fullmatch(r'[a-f0-9]{64}',receipt['payload_sha256']): raise ValueError()
            state=receipt['state']
            if state in ('settled','released'):
                charged=units(receipt['charged_credit_units']);measured=receipt['measured_pages']
                if (type(measured) is not int or not 0<=measured<=receipt['pages']
                        or charged>units(receipt['reserved_credit_units'])): raise ValueError()
                if state=='settled':
                    if receipt['outcome']!='delivered' or measured<1: raise ValueError()
                elif charged!=0 or measured!=0 or receipt['outcome'] not in ('not_submitted','provider_failed','reconciled_failure'):
                    raise ValueError()
                if receipt['outcome']=='not_submitted':
                    if receipt['receipt_sha256'] is not None: raise ValueError()
                elif not isinstance(receipt['receipt_sha256'],str) or not re.fullmatch(r'[a-f0-9]{64}',receipt['receipt_sha256']):
                    raise ValueError()
            elif state not in ('reserved','dispatched','uncertain') or any(receipt[key] is not None
                    for key in ('charged_credit_units','measured_pages','outcome','receipt_sha256')): raise ValueError()
            if action=='reserve' and any(receipt[key]!=payload[key] for key in ('payload_sha256','pages','locale')): raise ValueError()
            if action=='dispatch' and (receipt['attempt_id']!=payload['attempt_id']
                    or receipt['attempt_state'] not in ('permitted','uncertain','rejected')
                    or type(receipt['dispatch_permitted']) is not bool
                    or (payload['uncertain'] and receipt['attempt_state']!='uncertain')
                    or (receipt['dispatch_permitted'] and (payload['uncertain'] or state!='dispatched'
                        or receipt['attempt_state']!='permitted'))): raise ValueError()
            if action=='capture' and (state!='settled' or receipt['receipt_sha256']!=payload['result_sha256']): raise ValueError()
            if action=='release' and (state!='released' or any(receipt[key]!=payload[key] for key in ('outcome','receipt_sha256'))): raise ValueError()
        if (not isinstance(receipt['resource'],str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}',receipt['resource'])
                or not isinstance(receipt['region'],str) or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}',receipt['region'])): raise ValueError()
        return receipt

    def authenticate(self, bearer):
        if not isinstance(bearer,str) or not re.fullmatch(r'[^\s\x00-\x1f]{1,16384}',bearer):
            raise Fault('azure_ocr_authentication_required',401)
        return self._request('identity',{'access_token':bearer})

    def admit(self, owner, job=None):
        if job is not None:
            return self._request('upload',{'account_id':identifier(owner),'id':identifier(job)})
        return self._request('admit',{'account_id':identifier(owner)})

    def authenticate_operator(self, bearer):
        if not isinstance(bearer,str) or not re.fullmatch(r'[^\s\x00-\x1f]{1,16384}',bearer):
            raise Fault('azure_ocr_authentication_required',401)
        return self._request('operator',{'access_token':bearer})

    def reserve(self, owner, job, payload_sha256, pages, locale):
        if type(pages) is not int or not 1<=pages<=16 or not isinstance(locale,str) or locale not in LOCALES:
            raise Fault('azure_ocr_request_invalid')
        return self._request('reserve',{'account_id':identifier(owner),'id':identifier(job),
                                       'payload_sha256':sha(payload_sha256),'pages':pages,'locale':locale})

    def dispatch(self, owner, job, attempt_id, *, uncertain=False):
        if type(uncertain) is not bool: raise Fault('azure_ocr_request_invalid')
        return self._request('dispatch',{'account_id':identifier(owner),'id':identifier(job),
                                        'attempt_id':identifier(attempt_id),'uncertain':uncertain})

    def reject(self, owner, job, attempt_id, provider_status, rejection_sha256):
        if type(provider_status) is not int or provider_status!=429: raise Fault('azure_ocr_request_invalid')
        return self._request('reject',{'account_id':identifier(owner),'id':identifier(job),'attempt_id':identifier(attempt_id),
                                      'provider_status':provider_status,'rejection_sha256':sha(rejection_sha256)})

    def delivery(self, owner, job, result_sha256, pages):
        if type(pages) is not int or not 1<=pages<=16: raise Fault('azure_ocr_request_invalid')
        return self._request('delivery',{'account_id':identifier(owner),'id':identifier(job),
                                        'result_sha256':sha(result_sha256),'pages':pages})

    def capture(self, owner, job, result_sha256):
        return self._request('capture',{'account_id':identifier(owner),'id':identifier(job),'result_sha256':sha(result_sha256)})

    def release(self, owner, job, outcome, receipt_sha256=None):
        if outcome not in ('not_submitted','provider_failed','reconciled_failure'): raise Fault('azure_ocr_request_invalid')
        if outcome=='not_submitted':
            if receipt_sha256 is not None: raise Fault('azure_ocr_request_invalid')
        else: sha(receipt_sha256)
        return self._request('release',{'account_id':identifier(owner),'id':identifier(job),'outcome':outcome,'receipt_sha256':receipt_sha256})

    def receipt(self, owner, job):
        return self._request('receipt',{'account_id':identifier(owner),'id':identifier(job)})
