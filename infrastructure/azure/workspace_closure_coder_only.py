"""Owner-requested closure of a pinned Coder identity before compute exists.

No adoption by name, resource registration, or administrator approval. Complete
provider inventories and the existing durable executor are still required.
"""
from copy import deepcopy
import re

from workspace_billing import identifier
from workspace_closure_inventory import CONTEXT, digest, require
from workspace_closure_unprovisioned import UnprovisionedInventory

FIELDS = {'workspaceId', 'coderOwnerId', 'url', 'vmName', 'computeOwnerId', 'billingIdentity'}


def coder_only_context(record, user, email, template=None):
    from workspace_closure_reconciliation import entry_only
    require(isinstance(record, dict) and FIELDS <= set(record))
    require(entry_only({k: v for k, v in record.items() if k not in FIELDS}, user, email))
    identity = record['billingIdentity']
    require(isinstance(identity, dict) and set(identity) == {
        'schemaVersion', 'operationId', 'templateId', 'target', 'workspaceId', 'coderOwnerId', 'url'})
    require(type(identity['schemaVersion']) is int and identity['schemaVersion'] == 1
            and identity['target'] == 'dedicated-test')
    for field in ('workspaceId', 'coderOwnerId', 'operationId', 'templateId'): identifier(identity[field])
    require(template is None or identity['templateId'] == template)
    require(all(record[field] == identity[field] for field in ('workspaceId', 'coderOwnerId', 'url'))
            and record['computeOwnerId'] == user
            and record['vmName'] == 'editorlm-ws-' + identity['workspaceId'][:8])
    require(isinstance(identity['url'], str) and identity['url'].startswith('https://')
            and len(identity['url']) <= 2048)
    return {field: deepcopy(record.get(field)) for field in CONTEXT} | {
        'coderOnly': True, 'preparationSha256': digest(record)}


def validate_context(context, user):
    require(isinstance(context, dict) and set(context) == set(CONTEXT) | {'coderOnly', 'preparationSha256'}
            and context.get('coderOnly') is True and context.get('userId') == user
            and isinstance(context.get('preparationSha256'), str)
            and re.fullmatch('[a-f0-9]{64}', context['preparationSha256']))
    identity = context.get('billingIdentity')
    require(isinstance(identity, dict) and identity.get('target') == 'dedicated-test'
            and type(identity.get('schemaVersion')) is int and identity['schemaVersion'] == 1)
    for field in ('workspaceId', 'coderOwnerId', 'operationId', 'templateId'): identifier(identity.get(field))
    require(all(context.get(key) == identity.get(key) for key in ('workspaceId', 'coderOwnerId', 'url'))
            and context.get('computeOwnerId') == user
            and all(context.get(key) is None for key in ('billingCompute', 'billingComputeHistory',
                'billingRegistration', 'diskId', 'diskUniqueId', 'filesystemUuid', 'diskContract', 'generation', 'operation')))


def inventories(collector, context, *, absent=False):
    validate_context(context, context['userId'])
    reader = UnprovisionedInventory(collector)
    def scan():
        coder = reader._coder(context['userId'], context['email'],
            expected_workspace=None if absent else context['workspaceId'])
        require(coder['ownerId'] == context['coderOwnerId'])
        azure = reader._azure(context['userId'])
        for item in azure.values():
            tags = {key.casefold(): value.casefold() for key, value in (item.get('tags') or {}).items()}
            require(tags.get('workspaceid') != context['workspaceId']
                    and not item['name'].casefold().startswith(context['vmName'].casefold()))
        return coder, azure
    first = scan()
    require(scan() == first)
    return first


def collect(collector, user, email):
    with collector.c.lock:
        record = collector.c.read(user)
        context = coder_only_context(record, user, email, collector.c.configuration['templateId'])
        for jobs in (getattr(collector.c, 'jobs', {}), getattr(getattr(collector.c, 'lifecycle_manager', None), 'jobs', {})):
            job = jobs.get(user); require(job is None or job.done())
        coder, azure = inventories(collector, context)
        from workspace_closure_resources import ClosureResources
        value = ClosureResources(collector)._workspace({'context': context})
        require(value is not None and value['deleted'] is False
                and value['latest_build']['job'].get('status') in {'succeeded', 'failed', 'canceled'}
                and value['latest_build'].get('transition') in {'start', 'stop'})
        require(collector.c.read(user) == record)
        evidence = dict(schemaVersion=1, controllerId=collector.controller, context=context,
            power='absent', resources=[], absence={'coderSha256': digest(coder), 'azureSha256': digest(azure)})
        return dict(workspace_id=context['workspaceId'], binding_revision=0,
            resources=[{'id': context['workspaceId'], 'kind': 'workspace'}],
            evidence_sha256=digest(evidence), evidence=evidence)
