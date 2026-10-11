"""Controller observation receipt, separate from a planned machine binding.

The controller must observe the physical disk before calling this boundary.
Acceptance records that assertion; it neither changes the logical quota nor
permits disk creation, resizing, machine admission or a financial operation.
"""
import re

from account_gateway import timestamp
from machine_billing import identifier

FIELDS = ('account_id', 'workspace_id', 'instance_id', 'binding_revision',
          'disk_id', 'disk_unique_id', 'disk_gib')


def validate_disk_observation(value):
    if not isinstance(value, dict) or set(value) != set(FIELDS):
        raise ValueError('machine_request_invalid')
    for key in ('account_id', 'workspace_id', 'instance_id', 'disk_unique_id'):
        identifier(value[key])
    for key in ('binding_revision', 'disk_gib'):
        if type(value[key]) is not int or not 1 <= value[key] <= 2147483647:
            raise ValueError('machine_request_invalid')
    prefix = r'/subscriptions/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/resourceGroups/[A-Za-z0-9_.()-]{1,90}'
    suffix = '/providers/Microsoft.Compute/disks/editorlm-ws-' + value['workspace_id'][:8] + '-data'
    if (not isinstance(value['disk_id'], str)
            or re.fullmatch(prefix + re.escape(suffix), value['disk_id']) is None):
        raise ValueError('machine_request_invalid')
    return tuple(value[key] for key in FIELDS)


def validate_disk_receipt(value, controller, request):
    if (not isinstance(value, dict) or set(value) != set(FIELDS) | {'controller_id', 'recorded_at'}
            or value['controller_id'] != controller
            or any(type(value[k]) is not type(request[k]) or value[k] != request[k] for k in FIELDS)):
        raise ValueError('machine_response_invalid')
    timestamp(value['recorded_at'])

