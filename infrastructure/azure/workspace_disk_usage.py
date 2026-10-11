"""Content-free filesystem usage evidence, tied to the delivered quota request."""
from copy import deepcopy
import re

from workspace_billing_funding import digest

FIELDS = {'requestHash', 'observedAtUs', 'usedBytes', 'filesystemBytes'}
MAX_AGE_US = 120_000_000


def checked(value, request):
    if value is None: return None
    if (not isinstance(value, dict) or set(value) != FIELDS or value['requestHash'] != digest(request)
            or type(value['observedAtUs']) is not int or value['observedAtUs'] < 0):
        raise ValueError('workspace_disk_usage_invalid')
    for key in ('usedBytes', 'filesystemBytes'):
        if not isinstance(value[key], str) or re.fullmatch(r'0|[1-9][0-9]{0,18}', value[key]) is None:
            raise ValueError('workspace_disk_usage_invalid')
    if not 0 <= int(value['usedBytes']) <= int(value['filesystemBytes']) <= request['policy']['registered_disk_gib'] * 1073741824:
        raise ValueError('workspace_disk_usage_invalid')
    if int(value['filesystemBytes']) == 0: raise ValueError('workspace_disk_usage_invalid')
    return deepcopy(value)


def current(record, resource, now):
    """Never reuse another boot, disk, pending policy or stale observation."""
    try:
        from workspace_billing_storage_control import checked_state
        storage = checked_state(record)
        if storage['delivered'] is not True: return None
        value = checked(record.get('billingDiskUsage'), storage['request'])
        if value is None or not value['observedAtUs'] <= now < value['observedAtUs'] + MAX_AGE_US: return None
        if storage['request']['diskBinding']['diskUniqueId'] != resource['physical_id']: return None
        if int(value['filesystemBytes']) > resource['capacity_gib'] * 1073741824: return None
        return value['usedBytes']
    except (ValueError, KeyError, TypeError): return None
