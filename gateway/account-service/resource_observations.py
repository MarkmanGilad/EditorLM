"""Content-free physical resource samples from the authenticated cloud controller.

An unknown observation is not absence. This boundary grants no entitlement and
does not charge credits. Disk usage describes the filesystem, never filenames.
"""
from copy import deepcopy
from datetime import datetime
import json
import re

from account_gateway import identifier, timestamp

FIELDS = {'id', 'previous_id', 'account_id', 'workspace_id', 'instance_id', 'binding_revision', 'sampled_at', 'resources'}
RESOURCE_FIELDS = {'role', 'state', 'physical_id', 'provider_sku', 'region', 'resource', 'capacity_gib', 'power', 'used_bytes'}
ROLES = ('machine', 'os_disk', 'documents_disk')
POWERS = ('running', 'deallocated', 'stopped', 'starting', 'stopping', 'deallocating', 'unknown')


def checked(value):
    def fail(): raise ValueError('resource_observation_invalid')
    def pattern(v, expression): return isinstance(v, str) and re.fullmatch(expression, v) is not None
    if not isinstance(value, dict) or set(value) != FIELDS: fail()
    try:
        for key in ('id', 'account_id', 'workspace_id', 'instance_id'):
            if identifier(value[key]) != value[key]: fail()
        if value['previous_id'] is not None and identifier(value['previous_id']) != value['previous_id']: fail()
        if value['previous_id'] == value['id']: fail()
        if type(value['binding_revision']) is not int or not 1 <= value['binding_revision'] <= 2147483647: fail()
        at = value['sampled_at']
        if not pattern(at, r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z'): fail()
        if datetime.fromisoformat(at.replace('Z', '+00:00')).isoformat(timespec='microseconds').replace('+00:00', 'Z') != at: fail()
        if not isinstance(value['resources'], list) or len(value['resources']) != 3: fail()
        for role, item in zip(ROLES, value['resources']):
            if (not isinstance(item, dict) or set(item) != RESOURCE_FIELDS or item['role'] != role
                    or item['state'] not in ('present', 'absent', 'unknown')): fail()
            if item['state'] != 'present':
                if any(item[k] is not None for k in RESOURCE_FIELDS - {'role', 'state'}): fail()
                continue
            if identifier(item['physical_id']) != item['physical_id']: fail()
            if (not pattern(item['provider_sku'], r'[A-Za-z0-9][A-Za-z0-9._:-]{0,119}')
                    or not pattern(item['region'], r'[a-z][a-z0-9-]{0,39}') or item['region'] == 'global'): fail()
            if role == 'machine':
                if (not pattern(item['resource'], r'[a-z0-9][a-z0-9._-]{0,79}') or item['power'] not in POWERS
                        or item['capacity_gib'] is not None or item['used_bytes'] is not None): fail()
            else:
                if (item['resource'] is not None or item['power'] is not None or type(item['capacity_gib']) is not int
                        or not 1 <= item['capacity_gib'] <= 2147483647): fail()
                used = item['used_bytes']
                if used is not None and (role != 'documents_disk' or not pattern(used, r'0|[1-9][0-9]{0,18}')
                                         or int(used) > item['capacity_gib'] * 1073741824): fail()
        ids = [r['physical_id'] for r in value['resources'] if r['physical_id'] is not None]
        if len(ids) != len(set(ids)): fail()
    except (ValueError, TypeError, AttributeError): fail()
    # account_gateway identifiers raise AccountFault, handled explicitly by the
    # HTTP request validator as invalid input rather than as a provider failure.
    return deepcopy(value)


def arguments(value):
    from account_gateway import AccountFault
    try: value = checked(value)
    except AccountFault: raise ValueError('resource_observation_invalid') from None
    return (json.dumps(value, sort_keys=True, separators=(',', ':')),)


def receipt(value, controller, request):
    if (not isinstance(value, dict) or set(value) != {'id', 'controller_id', 'account_id', 'sampled_at', 'recorded_at'}
            or value['controller_id'] != controller
            or any(value[k] != request[k] for k in ('id', 'account_id', 'sampled_at'))):
        raise ValueError('resource_observation_receipt_invalid')
    timestamp(value['recorded_at'])
    return deepcopy(value)
