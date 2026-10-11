"""Shared bounded resource removal steps with caller-owned authority and journals.

The caller retains consent, scheduling and completion semantics. This module
never starts a worker and cannot grant deletion authority itself.
"""
from copy import deepcopy
import re
from uuid import uuid4

from workspace_billing import identifier
from workspace_closure_inventory import digest, require
from workspace_closure_resources import check_terminal

ORDER={'vm':0,'os_disk':1,'network':2,'documents_disk':3,'workspace':4}
MAX_ATTEMPTS=8


def new_steps(resources):
    return [dict(resource=deepcopy(item),state='pending',requestId=None,responseCode=None,
        evidenceSha256=None,submittedAtUs=None,failedAttempts=[],providerOperationId=None)
        for item in sorted(resources,key=lambda item:ORDER[item['kind']])]


def validate_steps(steps, resources):
    require(isinstance(steps,list))
    expected=sorted(resources,key=lambda item:ORDER[item['kind']])
    require(len(expected)==len(steps))
    for row,item in zip(steps,expected):
        require(isinstance(row,dict) and set(row)=={'resource','state','requestId','responseCode','evidenceSha256','submittedAtUs','failedAttempts','providerOperationId'}
            and row['resource']==item and row['state'] in {'pending','submitted','accepted','rejected','done','retryable'}
            and isinstance(row['failedAttempts'],list) and len(row['failedAttempts'])<=MAX_ATTEMPTS)
        if row['requestId'] is not None:identifier(row['requestId'])
        if row['providerOperationId'] is not None:
            identifier(row['providerOperationId']);require(item['kind']=='workspace')
        require(row['submittedAtUs'] is None or type(row['submittedAtUs']) is int and 0<=row['submittedAtUs']<2**63)
        require(row['responseCode'] is None or type(row['responseCode']) is int and 100<=row['responseCode']<=599)
        require(row['evidenceSha256'] is None or isinstance(row['evidenceSha256'],str) and re.fullmatch('[a-f0-9]{64}',row['evidenceSha256']))
        if row['state'] in {'submitted','accepted','rejected','retryable'}:
            require(row['requestId'] is not None and row['submittedAtUs'] is not None)
        if row['state']=='done':require(row['evidenceSha256'] is not None)
        seen=set()
        for attempt in row['failedAttempts']:
            require(isinstance(attempt,dict) and set(attempt)=={'requestId','submittedAtUs','responseCode','terminal','providerOperationId'}
                and type(attempt['submittedAtUs']) is int and 0<=attempt['submittedAtUs']<2**63
                and (attempt['responseCode'] is None or type(attempt['responseCode']) is int and 100<=attempt['responseCode']<=599)
                and attempt['requestId'] not in seen)
            check_terminal(attempt['terminal'],item,attempt['requestId'],attempt['providerOperationId'])
            require(attempt['terminal']['status'] in {'Failed','Canceled'})
            seen.add(attempt['requestId'])
        if row['state']=='retryable':
            require(row['failedAttempts'] and row['failedAttempts'][-1]['requestId']==row['requestId']
                and row['failedAttempts'][-1]['submittedAtUs']==row['submittedAtUs']
                and row['failedAttempts'][-1]['responseCode']==row['responseCode']
                and row['failedAttempts'][-1]['providerOperationId']==row['providerOperationId']
                and digest(row['failedAttempts'][-1]['terminal'])==row['evidenceSha256'])
        if row['state'] in {'submitted','accepted','rejected'}:require(row['requestId'] not in seen)


def advance_resource_steps(resources, plan, journal, *, clock_us, authorize, persist):
    validate_steps(journal['steps'],plan['resources'])
    for index,row in enumerate(journal['steps']):
        if row['state']=='done':continue
        observation=resources.observe(plan,row['resource'])
        authorize()
        desired='preserved' if row['resource']['action']=='preserve' else 'deleted'
        if observation['state']==desired:
            saved=deepcopy(journal);saved['steps'][index].update(state='done',evidenceSha256=observation['evidence_sha256'])
            persist(saved,journal)
            return {'state':'working'}
        if row['state']=='rejected' or observation['state']=='failed' and row['state'] not in {'submitted','accepted','retryable'}:
            return {'state':'requires_attention'}
        if observation['state']=='pending':
            return {'state':'pending'}
        if row['state'] in {'submitted','accepted'}:
            terminal=resources.terminal_attempt(row['resource'],row['requestId'],row['submittedAtUs'],
                clock_us(),plan=plan,provider_operation=row['providerOperationId'])
            authorize()
            if terminal is None or terminal['status']=='Succeeded':
                return {'state':'requires_attention' if observation['state']=='failed' else 'pending'}
            saved=deepcopy(journal)
            saved['steps'][index]['failedAttempts'].append(dict(requestId=row['requestId'],
                submittedAtUs=row['submittedAtUs'],responseCode=row['responseCode'],terminal=terminal,
                providerOperationId=row['providerOperationId']))
            saved['steps'][index].update(state='retryable',evidenceSha256=digest(terminal))
            persist(saved,journal)
            # A later continuation, with fresh authority and
            # physical identity checks, may dispatch the next attempt.
            return {'state':'working'}
        if len(row['failedAttempts'])>=MAX_ATTEMPTS:
            return {'state':'requires_attention'}
        retry_operation=row['providerOperationId'] if row['state']=='retryable' and row['resource']['kind']=='workspace' else None
        require(row['resource']['action']=='delete')
        if retry_operation is not None:
            require(observation['state']=='failed' and observation.get('provider_operation_id')==retry_operation)
        else:require(observation['state']=='present')
        saved=deepcopy(journal);saved['steps'][index].update(state='submitted',requestId=str(uuid4()),
            submittedAtUs=clock_us(),responseCode=None,evidenceSha256=observation['evidence_sha256'],providerOperationId=None)
        persist(saved,journal)
        reply=resources.submit(plan,row['resource'],saved['steps'][index]['requestId'],retry_operation=retry_operation)
        result=deepcopy(saved)
        if reply['status'] is None:
            require(reply['observation']['state'] in {'deleted','pending','failed'})
            result['steps'][index].update(state='done' if reply['observation']['state']=='deleted' else 'accepted',
                evidenceSha256=reply['observation']['evidence_sha256'])
        else:
            code=reply['status']
            result['steps'][index].update(state='accepted' if code in {200,201,202,204,404} else 'rejected' if 400<=code<500 and code not in {408,429} else 'submitted',
                responseCode=code,evidenceSha256=reply['evidence_sha256'],providerOperationId=reply['provider_operation_id'])
        persist(result,saved)
        return {'state':'pending'}
    return None
