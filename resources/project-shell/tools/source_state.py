"""Source identity/revision transitions for the existing registry, no I/O.

The registry writer owns locking, source validation and publication. This module
does not migrate records or infer approvals from their processing history.
"""
import hashlib
import json
import re
import uuid
from copy import deepcopy
from datetime import datetime

DOMAINS = ('extraction', 'completion', 'summary', 'embedding')
STATUSES = {'not_required', 'pending', 'processing', 'finished', 'failed'}
MAX_INTEGER = 9007199254740991


def _hash(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def _state(status, note=''):
    return dict(status=status, note=note)


def _relative_artifact_path(value):
    return (isinstance(value, str) and bool(value) and not re.search(r'[\\:\x00]', value)
            and all(part and part not in ('.', '..') for part in value.split('/')))


def valid_active_source_operations(value):
    if not isinstance(value, dict):
        return False
    keys = {'operationId', 'ownerId', 'ownerPid', 'sourceId', 'versionId', 'sourceSha256', 'canonicalRevision', 'startedAt', 'heartbeatAt'}
    for domain, item in value.items():
        if (domain not in DOMAINS or not isinstance(item, dict) or set(item) != keys
                or any(not isinstance(item.get(key), str) or not item[key].strip() or len(item[key]) > 128 for key in ('operationId', 'ownerId', 'sourceId'))
                or type(item['ownerPid']) is not int or not 0 < item['ownerPid'] <= MAX_INTEGER
                or not isinstance(item['versionId'], str) or not re.fullmatch('v[1-9][0-9]*', item['versionId'])
                or not _hash(item['sourceSha256']) or type(item['canonicalRevision']) is not int
                or not 0 <= item['canonicalRevision'] <= MAX_INTEGER):
            return False
        try:
            if datetime.fromisoformat(item['heartbeatAt'].replace('Z', '+00:00')) < datetime.fromisoformat(item['startedAt'].replace('Z', '+00:00')):
                return False
        except (ValueError, TypeError, AttributeError):
            return False
    return True


def assert_source_operation(record, domain, expected):
    active = record.get('activeOperations', {}).get(domain)
    if not active or any(active.get(key) != expected.get(key) for key in ('operationId', 'ownerId', 'ownerPid')):
        raise ValueError('Source operation ownership changed; publication rejected.')
    assert_source_revision(record, active)
    assert_source_revision(record, expected)

def valid_source_lifecycle(value):
    if (not isinstance(value, dict) or not isinstance(value.get('sourceId'), str)
            or not value['sourceId'].strip() or len(value['sourceId']) > 128
            or not isinstance(value.get('versions'), dict) or not value['versions']
            or not isinstance(value.get('currentVersion'), str) or not re.fullmatch('v[1-9][0-9]*', value['currentVersion'])
            or not isinstance(value.get('maintenance'), dict) or not isinstance(value['maintenance'].get('approvalRefs'), dict)):
        return False
    if 'ocrLanguageSelection' in value:
        languages = value['ocrLanguageSelection']
        if (not isinstance(languages, list) or not 1 <= len(languages) <= 12
                or any(not isinstance(code, str) or not re.fullmatch('[a-z]{3}(?:_[a-z]{3,8})?', code) for code in languages)
                or len(set(languages)) != len(languages)):
            return False
    if 'activeOperations' in value and not valid_active_source_operations(value['activeOperations']):
        return False
    maximum = 0
    for version_id, version in value['versions'].items():
        match = re.fullmatch('v([1-9][0-9]*)', version_id)
        if not match or int(match[1]) > MAX_INTEGER or not isinstance(version, dict):
            return False
        number = int(match[1])
        revision = version.get('canonicalRevision')
        if (not _hash(version.get('sourceSha256')) or type(revision) is not int or not 0 <= revision <= MAX_INTEGER
                or any(key not in version or version[key] is not None and not _hash(version[key])
                       for key in ('canonicalTextSha256', 'locationMapSha256', 'locationsSha256'))
                or not isinstance(version.get('domains'), dict) or set(version['domains']) != set(DOMAINS)
                or (version['canonicalTextSha256'] is None) != (revision == 0)
                or any(key in version and not _relative_artifact_path(version[key]) for key in ('parsedTextPath', 'locationMapPath'))):
            return False
        try:
            for domain in DOMAINS:
                _validate_domain_state(version['domains'][domain])
        except (ValueError, TypeError):
            return False
        maximum = max(maximum, number)
    if value['currentVersion'] != 'v' + str(maximum):
        return False
    for domain, refs in value['maintenance']['approvalRefs'].items():
        if (domain not in DOMAINS or not isinstance(refs, list)
                or any(not isinstance(ref, str) or not ref.strip() or len(ref) > 128 for ref in refs)
                or len(set(refs)) != len(refs)):
            return False
    return True


def valid_source_approval(value):
    if (not isinstance(value, dict) or not isinstance(value.get('sourceId'), str) or not value['sourceId'].strip()
            or not isinstance(value.get('domains'), list) or not value['domains']
            or any(domain not in DOMAINS for domain in value['domains']) or len(set(value['domains'])) != len(value['domains'])
            or not isinstance(value.get('contexts'), list)
            or any(not isinstance(context, str) or not context.strip() for context in value['contexts'])
            or len(set(value['contexts'])) != len(value['contexts']) or type(value.get('maintainOnUpdate')) is not bool
            or not isinstance(value.get('approvedAt'), str) or not isinstance(value.get('requestQuote'), str)
            or not value['requestQuote'].strip() or len(value['requestQuote']) > 16000):
        return False
    try:
        datetime.fromisoformat(value['approvedAt'].replace('Z', '+00:00'))
    except ValueError:
        return False
    if 'approvedVersionId' in value and (not isinstance(value['approvedVersionId'], str) or not re.fullmatch('v[1-9][0-9]*', value['approvedVersionId'])):
        return False
    replacements = value.get('replacesApprovalIds')
    if 'replacesApprovalIds' in value and (not isinstance(replacements, list) or not replacements
            or any(not isinstance(item, str) or not re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}', item) for item in replacements)
            or len(set(replacements)) != len(replacements)):
        return False
    scope = value.get('scope')
    if not isinstance(scope, dict):
        return False
    if scope.get('kind') == 'whole_source':
        return set(scope) == {'kind'}
    return (scope.get('kind') == 'source_locations' and isinstance(scope.get('versionId'), str)
            and re.fullmatch('v[1-9][0-9]*', scope['versionId']) is not None
            and isinstance(scope.get('locations'), list) and 0 < len(scope['locations']) <= 10000
            and all(isinstance(location, str) and location.strip() for location in scope['locations'])
            and set(scope) <= {'kind', 'versionId', 'locations'})


def summary_approvals(record, approvals):
    selected = []
    for identifier in record.get('maintenance', {}).get('approvalRefs', {}).get('summary', []):
        approval = approvals.get(identifier)
        if not valid_source_approval(approval) or approval['sourceId'] != record['sourceId'] or 'summary' not in approval['domains']:
            continue
        scope = approval['scope']
        same_version = (approval.get('approvedVersionId') == record['currentVersion']
                        or scope['kind'] == 'source_locations' and scope['versionId'] == record['currentVersion'])
        if not approval['maintainOnUpdate'] and not same_version:
            continue
        selected.append(dict(id=identifier, approval=approval, requiresScopeMapping=scope['kind'] == 'source_locations' and scope['versionId'] != record['currentVersion']))
    return selected


def selected_summary_approvals(record, approvals):
    return [item for item in summary_approvals(record, approvals) if not item['requiresScopeMapping']]


def empty_source_registry():
    return dict(schemaVersion=2, sources={}, deletedSources={}, approvals={}, unresolvedIdentities={})


def validate_source_registry(value):
    if isinstance(value, dict) and value.get('schemaVersion') == 1:
        raise ValueError('Unsupported source registry schema. Use a new test project; existing project data is unchanged. No migration is available.')
    if (not isinstance(value, dict) or value.get('schemaVersion') != 2
            or any(not isinstance(value.get(key), dict) for key in ('sources', 'deletedSources', 'approvals', 'unresolvedIdentities'))):
        raise ValueError('Invalid source registry schema. Preserve the existing registry and source-registry.json.bak.')
    identities = set()
    records = list(value['sources'].values()) + [item.get('record') if isinstance(item, dict) else None for item in value['deletedSources'].values()]
    for record in records:
        if (not valid_source_lifecycle(record) or record.get('sourceSha256') != record['versions'][record['currentVersion']]['sourceSha256']
                or record['sourceId'] in identities):
            raise ValueError('Invalid source identity or version history. Preserve the existing registry and source-registry.json.bak.')
        identities.add(record['sourceId'])
    for source_id, item in value['deletedSources'].items():
        if source_id != item['record']['sourceId'] or not isinstance(item.get('lastPath'), str) or not isinstance(item.get('deletedAt'), str):
            raise ValueError('Invalid deleted source metadata.')
        try:
            datetime.fromisoformat(item['deletedAt'].replace('Z', '+00:00'))
        except ValueError as error:
            raise ValueError('Invalid deleted source metadata.') from error
    if (any(not valid_source_approval(approval) for approval in value['approvals'].values())
            or any(not isinstance(item, dict) for item in value['unresolvedIdentities'].values())):
        raise ValueError('Invalid source registry metadata.')
    return value


def _fresh_version(source_sha256, summary_not_required):
    if not _hash(source_sha256):
        raise ValueError('A source version requires an observed SHA-256.')
    return dict(sourceSha256=source_sha256, canonicalRevision=0, canonicalTextSha256=None,
                locationMapSha256=None, locationsSha256=None, domains={
                    'extraction': _state('pending'),
                    'completion': _state('pending', 'Completion needs have not been assessed.'),
                    'summary': _state('not_required' if summary_not_required else 'pending', 'Summary not selected.' if summary_not_required else 'Selected summary is pending.'),
                    'embedding': _state('pending', 'Awaiting an approved source scope.')})


def create_source_lifecycle(source_sha256, summary_not_required=True, source_id=None):
    source_id = source_id if source_id is not None else 'source-' + str(uuid.uuid4())
    if not isinstance(source_id, str) or not source_id.strip() or len(source_id) > 128:
        raise ValueError('Invalid source identity.')
    return dict(sourceId=source_id, currentVersion='v1', versions={'v1': _fresh_version(source_sha256, summary_not_required)},
                maintenance=dict(approvalRefs={}))


def source_content_binding(record):
    return dict(sourceId=record['sourceId'], versionId=record['currentVersion'], sourceSha256=record['sourceSha256'])


def source_revision(record):
    version = record['versions'].get(record['currentVersion'])
    if version is None:
        raise ValueError('Current source version is missing.')
    return dict(sourceId=record['sourceId'], versionId=record['currentVersion'],
                sourceSha256=version['sourceSha256'], canonicalRevision=version['canonicalRevision'])


def assert_source_revision(record, expected):
    if not isinstance(expected, dict) or any(expected.get(key) != value for key, value in source_revision(record).items()):
        raise ValueError('Source identity, version or canonical revision changed; publication rejected.')


def advance_source_version(record, source_sha256, summary_not_required=True):
    if not _hash(source_sha256):
        raise ValueError('A source version requires an observed SHA-256.')
    if source_revision(record)['sourceSha256'] == source_sha256:
        return False
    ids = record['versions'].keys()
    if any(re.fullmatch('v[1-9][0-9]*', key) is None for key in ids):
        raise ValueError('Invalid source version history.')
    number = max(int(key[1:]) for key in ids) + 1
    if number > MAX_INTEGER:
        raise ValueError('Source version counter exhausted.')
    next_version = 'v' + str(number)
    record['versions'][next_version] = _fresh_version(source_sha256, summary_not_required)
    record['currentVersion'] = next_version
    return True


def fingerprint_canonical_locations(entries):
    keys = ('elementId', 'pageNumber', 'parsedTextLineEnd', 'parsedTextLineStart', 'sourceLocation', 'unitIndex', 'unitKind')
    locations = [{key: entry[key] for key in keys if key in entry} for entry in entries]
    return hashlib.sha256(json.dumps(locations, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()


def _validate_domain_state(value):
    if (not isinstance(value, dict) or value.get('status') not in STATUSES
            or not isinstance(value.get('note'), str) or len(value['note']) > 4000
            or set(value) - {'status', 'note'}):
        raise ValueError('Invalid source domain state.')


def publish_canonical_revision(record, expected, publication, completion, *, renew_revision=False):
    assert_source_revision(record, expected)
    if (not _hash(publication.get('canonicalTextSha256'))
            or any(publication.get(key) is not None and not _hash(publication[key]) for key in ('locationMapSha256', 'locationsSha256'))):
        raise ValueError('Invalid canonical publication fingerprints.')
    if (not _relative_artifact_path(publication.get('parsedTextPath'))
            or 'locationMapPath' in publication and not _relative_artifact_path(publication['locationMapPath'])
            or set(publication) - {'canonicalTextSha256', 'locationMapSha256', 'locationsSha256', 'parsedTextPath', 'locationMapPath'}):
        raise ValueError('Invalid canonical publication artifacts.')
    _validate_domain_state(completion)
    version = record['versions'][record['currentVersion']]
    changed = renew_revision or version['canonicalTextSha256'] != publication['canonicalTextSha256'] or version['locationsSha256'] != publication['locationsSha256']
    if changed:
        if version['canonicalRevision'] >= MAX_INTEGER:
            raise ValueError('Canonical revision counter exhausted.')
        version['canonicalRevision'] += 1
        if version['domains']['summary']['status'] != 'not_required':
            version['domains']['summary'] = _state('pending', 'Canonical publication changed.')
        version['domains']['embedding'] = _state('pending', 'Canonical publication changed; reconcile the index.')
    version.update(publication)
    if 'locationMapPath' not in publication:
        version.pop('locationMapPath', None)
    version['domains']['extraction'] = _state('finished')
    version['domains']['completion'] = deepcopy(completion)
    return changed


def publish_domain_state(record, expected, domain, value):
    assert_source_revision(record, expected)
    if domain not in DOMAINS:
        raise ValueError('Unknown source domain.')
    _validate_domain_state(value)
    record['versions'][record['currentVersion']]['domains'][domain] = deepcopy(value)
