"""Owner-approved startup-token reads for the isolated NEW Coder only.

No public endpoint, credential cache, arbitrary provider path or write operation.
The usual Coder client keeps its restricted token; only a narrowly matched state
read uses the existing root-private operator credential inside this local helper.
"""
from copy import deepcopy
import http.client
import json
import os
from pathlib import Path
import re
import stat

from workspace_control import Coder, Fault, checked_uuid

OPERATOR=Path('/var/lib/editorlm-coder-credit/operator.json')
LIMIT=8*1024*1024
TOKEN=re.compile(r'[A-Za-z0-9_-]{20,256}')


def require(condition):
    if not condition:raise Fault('coder_startup_unavailable')


def policy(configuration):
    value=configuration.get('coderStartupHelper')
    require(configuration.get('deploymentTarget')=='dedicated-test'
        and (configuration.get('accountDeployment') or {}).get('name')=='credits-new-azure'
        and isinstance(value,dict) and set(value)=={'organizationId','operatorId','owners'})
    for field in ('organizationId','operatorId'):checked_uuid(value[field])
    checked_uuid(configuration['templateId'])
    owners=value['owners'];allowed=configuration.get('allowedEmails')
    require(isinstance(owners,dict) and 1<=len(owners)<=5 and isinstance(allowed,list) and allowed)
    for owner,email in owners.items():
        checked_uuid(owner)
        require(owner!=value['operatorId'] and isinstance(email,str) and email==email.casefold()
            and email in [item.casefold() for item in allowed])
    require(len(set(owners.values()))==len(owners))
    return dict(deepcopy(value),templateId=configuration['templateId'])


def operator_token():
    require(os.name=='posix' and os.geteuid()==0)
    for part in (OPERATOR,*OPERATOR.parents):
        info=part.lstat()
        require(not stat.S_ISLNK(info.st_mode) and info.st_uid==0 and info.st_mode&0o022==0)
    with os.fdopen(os.open(OPERATOR,os.O_RDONLY|os.O_NOFOLLOW),'rb') as stream:
        info=os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and info.st_mode&0o077==0 and info.st_size<=4096)
        value=json.loads(stream.read(4097))
    require(isinstance(value,dict) and isinstance(value.get('token'),str) and TOKEN.fullmatch(value['token']))
    return value['token']


class LocalReads:
    """Fixed loopback, GET-only and bounded; redirects/proxies are not followed."""
    def __init__(self,token):self.token=token

    def __call__(self,route):
        require(route=='/users/me' or re.fullmatch(r'/(?:users|workspaces|workspacebuilds)/[a-f0-9-]{36}(?:/state)?',route))
        connection=http.client.HTTPConnection('127.0.0.1',3001,timeout=20)
        try:
            connection.request('GET','/api/v2'+route,headers={'Coder-Session-Token':self.token})
            response=connection.getresponse()
            if response.status==401:raise Fault('coder_authentication_failed')
            require(response.status==200)
            raw=response.read(LIMIT+1);require(len(raw)<=LIMIT)
            value=json.loads(raw);require(isinstance(value,dict))
            return value
        finally:connection.close()


def snapshot(read,selected,build_id):
    build=read('/workspacebuilds/'+build_id)
    require(build.get('id')==build_id and build.get('status')=='running'
        and build.get('transition')=='start' and (build.get('job') or {}).get('status')=='succeeded')
    checked_uuid(build.get('template_version_id'))
    workspace_id=checked_uuid(build.get('workspace_id'))
    workspace=read('/workspaces/'+workspace_id)
    owner_id=checked_uuid(workspace.get('owner_id'))
    require(owner_id in selected['owners'] and workspace.get('id')==workspace_id
        and workspace.get('organization_id')==selected['organizationId']
        and workspace.get('template_id')==selected['templateId'] and workspace.get('deleted',False) is False
        and workspace.get('name')=='integration-workspace')
    latest=workspace.get('latest_build')
    require(isinstance(latest,dict) and all(latest.get(k)==build.get(k) for k in ('id','workspace_id','status','transition','template_version_id'))
        and (latest.get('job') or {}).get('status')=='succeeded')
    owner=read('/users/'+owner_id)
    require(owner.get('id')==owner_id and owner.get('email','').casefold()==selected['owners'][owner_id]
        and owner.get('status')=='active' and owner.get('login_type')=='oidc'
        and isinstance(owner.get('roles'),list)
        and all(isinstance(role,dict) and role.get('name') not in {'owner','user-admin','template-admin'} for role in owner['roles']))
    # Compare stable authorization fields, not timestamps/counters that may change.
    return {'workspace':{k:workspace.get(k) for k in ('id','owner_id','organization_id','template_id','name','deleted')},
        'build':{k:build.get(k) for k in ('id','workspace_id','status','transition','template_version_id')},
        'owner':{k:owner.get(k) for k in ('id','email','status','login_type','roles')}}


def startup_state(read,selected,build_id):
    checked_uuid(build_id)
    operator=read('/users/me');require(operator.get('id')==selected['operatorId'] and operator.get('status')=='active')
    before=snapshot(read,selected,build_id)
    state=read('/workspacebuilds/'+build_id+'/state')
    require(isinstance(state.get('resources'),list))
    agents=[resource for resource in state['resources'] if isinstance(resource,dict) and resource.get('type')=='coder_agent']
    require(len(agents)==1 and agents[0].get('name')=='main' and agents[0].get('mode')=='managed'
        and isinstance(agents[0].get('instances'),list) and len(agents[0]['instances'])==1)
    instance=agents[0]['instances'][0];require(isinstance(instance,dict) and isinstance(instance.get('attributes'),dict))
    token=instance['attributes'].get('token');require(isinstance(token,str) and TOKEN.fullmatch(token))
    require(snapshot(read,selected,build_id)==before)
    operator_after=read('/users/me');require(operator_after.get('id')==selected['operatorId'] and operator_after.get('status')=='active')
    # Never return the provider state or its other secrets to the controller.
    return {'resources':[{'type':'coder_agent','name':'main','instances':[{'attributes':{'token':token}}]}]}


class StartupCoder(Coder):
    def __init__(self,configuration,*,token,token_provider=None):
        self.startup_policy=policy(configuration)
        super().__init__(configuration,token=token,isolated=True,token_provider=token_provider)

    def call(self,method,route,body=None):
        matched=re.fullmatch(r'/workspacebuilds/([a-f0-9-]{36})/state',route)
        if matched:
            require(method=='GET' and body is None)
            try:
                return startup_state(LocalReads(operator_token()),self.startup_policy,matched[1])
            except Exception as error:
                if isinstance(error,Fault) and error.code=='coder_authentication_failed':
                    raise Fault('coder_authentication_failed') from None
                # Provider bodies, credential values and parsing context never leak.
                raise Fault('coder_startup_unavailable') from None
        value=super().call(method,route,body)
        # Coder 2.36.7 omits deleted from its Workspace DTO. A successful exact
        # GET without include_deleted excludes deleted workspaces (410 otherwise).
        # See coderd/workspaces.go:66-91 and codersdk/workspaces.go:29-79.
        if method=='GET' and re.fullmatch(r'/workspaces/[a-f0-9-]{36}',route):
            require(isinstance(value,dict) and value.get('id')==route.rsplit('/',1)[1])
            return dict(value,deleted=False) if 'deleted' not in value else value
        if method=='GET' and re.fullmatch(r'/workspaces(?:\?limit=[0-9]+&offset=[0-9]+)?',route):
            require(isinstance(value,dict) and isinstance(value.get('workspaces'),list))
            items=value['workspaces']
        elif method=='POST' and re.fullmatch(r'/users/[a-f0-9-]{36}/workspaces',route):
            items=[value]
        else:return value
        normalized=[]
        for item in items:
            require(isinstance(item,dict));workspace_id=checked_uuid(item.get('id'))
            if 'deleted' not in item:
                fresh=self.call('GET','/workspaces/'+workspace_id)
                require(all(fresh.get(k)==item.get(k) for k in ('id','owner_id','template_id','name'))
                    and fresh.get('deleted') is False)
                item=dict(item,deleted=False)
            normalized.append(item)
        return dict(value,workspaces=normalized) if method=='GET' else normalized[0]
