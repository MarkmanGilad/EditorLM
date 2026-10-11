"""Authenticated controller inventory metadata; never a browser deletion order.

The controller must observe ownership and completeness before calling this gate.
Hashes bind the transport/consent records; they do not prove Azure observations.
"""
import hashlib
import json
import re
from datetime import datetime, timedelta

from machine_billing import identifier


def validate_inventory(payload):
    if (not isinstance(payload, dict) or set(payload) != {
            'inventory_id', 'workspace_id', 'resources', 'binding_revision', 'evidence_sha256', 'observed_at'}):
        raise ValueError('closure_inventory_invalid')
    identifier(payload['inventory_id'])
    if (not isinstance(payload['observed_at'], str)
            or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z', payload['observed_at'])):
        raise ValueError('closure_inventory_invalid')
    datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00'))
    if payload['workspace_id'] is not None:
        identifier(payload['workspace_id'])
    if (type(payload['binding_revision']) is not int or not 0 <= payload['binding_revision'] <= 2147483647
            or not isinstance(payload['evidence_sha256'], str)
            or not re.fullmatch(r'[a-f0-9]{64}', payload['evidence_sha256'])
            or not isinstance(payload['resources'], list) or len(payload['resources']) > 32):
        raise ValueError('closure_inventory_invalid')
    seen = set()
    for resource in payload['resources']:
        if (not isinstance(resource, dict) or set(resource) != {'id', 'kind'}
                or resource['kind'] not in ('workspace', 'vm', 'os_disk', 'documents_disk', 'network')
                or not isinstance(resource['id'], str) or not 1 <= len(resource['id']) <= 2048
                or any(ord(char) < 32 or ord(char) == 127 for char in resource['id'])
                or resource['id'].casefold() in seen):
            raise ValueError('closure_inventory_invalid')
        seen.add(resource['id'].casefold())
    if payload['workspace_id'] is None and (payload['resources'] or payload['binding_revision'] != 0):
        raise ValueError('closure_inventory_invalid')


def inventory_proof_request(identity, payload):
    validate_inventory(payload)
    manifest = json.dumps({'controller_id': identity.controller_id,
                          'workspace_id': payload['workspace_id'], 'resources': payload['resources']},
                         sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False)
    if len(manifest) > 32768:
        raise ValueError('closure_inventory_invalid')
    # Keep the signed envelope within the existing 4096-byte/60-second contract.
    # This transport hash is distinct from SQL's jsonb consent-manifest hash.
    intent = {key: payload[key] for key in ('inventory_id', 'binding_revision', 'evidence_sha256', 'observed_at')}
    intent['manifest_transport_sha256'] = hashlib.sha256(manifest.encode('utf-8')).hexdigest()
    return intent, manifest


def validate_inventory_receipt(result, identity, payload):
    if (not isinstance(result, dict) or set(result) != {
            'account_id', 'controller_id', 'workspace_id', 'binding_revision', 'id', 'manifest_sha256', 'expires_at'}
            or result['account_id'] != identity.account_id or result['controller_id'] != identity.controller_id
            or result['workspace_id'] != payload['workspace_id'] or result['id'] != payload['inventory_id']
            or type(result['binding_revision']) is not int or result['binding_revision'] != payload['binding_revision']
            or not isinstance(result['manifest_sha256'], str)
            or not re.fullmatch(r'[a-f0-9]{64}', result['manifest_sha256'])
            or not isinstance(result['expires_at'], str)):
        raise ValueError('closure_inventory_response_invalid')
    expires = datetime.fromisoformat(result['expires_at'].replace('Z', '+00:00'))
    observed = datetime.fromisoformat(payload['observed_at'].replace('Z', '+00:00'))
    if expires.tzinfo is None or expires != observed + timedelta(minutes=10):
        raise ValueError('closure_inventory_response_invalid')
    # An exact retry can legitimately return an expired receipt. It must not
    # refresh its lifetime; the owner preview enforces expiry before consent.
    return result
