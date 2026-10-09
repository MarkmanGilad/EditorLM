"""Pinned Azure REST transport. No redirects, proxy env or arbitrary result URLs."""
import http.client
import json
import re
from urllib.parse import urlsplit, parse_qs
from service import Fault, MAX_RESULT, identifier

API='2024-11-30'
BASE='/documentintelligence/documentModels/prebuilt-read'


class Azure:
    def __init__(self, endpoint, credential, *, connection=http.client.HTTPSConnection):
        u=urlsplit(endpoint)
        if (u.scheme!='https' or not re.fullmatch(r'[a-z0-9-]+\.cognitiveservices\.azure\.com',u.hostname or '')
                or u.port not in (None,443) or u.username or u.password or u.query or u.fragment or u.path not in ('','/')):
            raise ValueError('invalid Azure endpoint')
        self.host,self.credential,self.connection=u.hostname,credential,connection

    def request(self, method, path, data=None, media=None):
        # Credential callback supports managed-identity bearer headers or a key
        # fetched from the server secret store; neither leaves this process.
        headers=self.credential()
        if set(headers) not in ({'Authorization'},{'Ocp-Apim-Subscription-Key'}): raise ValueError('invalid credential')
        if media: headers={**headers,'Content-Type':media}
        c=self.connection(self.host,timeout=90)
        try:
            c.request(method,path,body=data,headers=headers)
            r=c.getresponse(); raw=r.read(MAX_RESULT+1)
            if len(raw)>MAX_RESULT: raise Fault('azure_ocr_response_invalid',502)
            if r.status==429:
                try: wait=min(3600,max(5,int(r.getheader('Retry-After') or 5)))
                except ValueError: wait=5
                raise Fault('azure_ocr_unavailable',429,wait)
            if r.status==404: raise Fault('azure_ocr_result_expired',404)
            if r.status not in (200,202,204): raise Fault('azure_ocr_unavailable',502)
            return r.status,dict((k.lower(),v) for k,v in r.getheaders()),raw
        except Fault: raise
        except Exception: raise Fault('azure_ocr_unavailable',503) from None
        finally: c.close()

    def submit(self,data,media,locale=None):
        if locale not in (None,'en','he','fr','ar','ru','es','de','it','pt','uk','pl','nl','tr','el','hi','ja','ko','zh-Hans','zh-Hant'): raise Fault('azure_ocr_language_unsupported')
        status,headers,_=self.request('POST',BASE+':analyze?api-version='+API+('&locale='+locale if locale else ''),data,media)
        u=urlsplit(headers.get('operation-location',''))
        prefix=BASE+'/analyzeResults/'
        if (status!=202 or u.scheme!='https' or u.hostname!=self.host or u.port not in (None,443)
                or u.username or u.password or u.fragment or not u.path.startswith(prefix)
                or parse_qs(u.query)!= {'api-version':[API]}): raise Fault('azure_ocr_response_invalid',502)
        return identifier(u.path[len(prefix):])

    def poll(self,job):
        _,_,raw=self.request('GET',BASE+'/analyzeResults/'+identifier(job)+'?api-version='+API)
        try: return json.loads(raw)
        except Exception: raise Fault('azure_ocr_response_invalid',502) from None

    def delete(self,job):
        self.request('DELETE',BASE+'/analyzeResults/'+identifier(job)+'?api-version='+API)
