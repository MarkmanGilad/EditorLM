"""Assemble immutable cloud candidates from already-frozen local archives.

No downloads, signature keys, deployment, or archive code execution. Candidate
validation proves package contents, not full interactive release acceptance.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import stat
import subprocess
import tarfile
import tempfile
import zipfile

from cloud_release_contract import (ACTIVITY_HELPERS, NATIVE_ACTIVITY, MAX_DOCUMENT, MAX_MANIFEST, PROFILES, activity_targets, digest, fields, integer,
                                    name, parse, require, safe_path, validate_manifest)
from cloud_release_installer import plain, prepare


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def inventory(archive, description):
    """Inventory bounded members without extracting anything or following links."""
    files = []; metadata = []; seen = set(); total = 0
    def add(path, stream, size, mode, link=None):
        nonlocal total
        safe_path(path)
        require(path not in seen and integer(size) and size <= 2_000_000_000 - total, 'archive_expansion_limit')
        seen.add(path); total += size
        value = {'path': path, 'sha256': hashlib.file_digest(stream, 'sha256').hexdigest(),
                 'bytes': size, 'mode': mode}
        if link is not None: value['linkTarget'] = link
        files.append(value)
    if description['format'] == 'vsix':
        with zipfile.ZipFile(archive) as package:
            require(len(package.infolist()) <= 50000, 'archive_entry_limit')
            for item in package.infolist():
                safe_path(item.filename.rstrip('/'))
                require(not stat.S_ISLNK(item.external_attr >> 16), 'archive_link_forbidden')
                if item.is_dir() or not item.filename.startswith('extension/'): continue
                with package.open(item) as stream:
                    add(item.filename[len('extension/'):], stream, item.file_size,
                        0o755 if (item.external_attr >> 16) & 0o111 else 0o644)
    else:
        import io
        prefix = description.get('stripPrefix')
        with tarfile.open(archive, 'r:*') as package:
            for count, item in enumerate(package):
                require(count < 50000, 'archive_entry_limit'); safe_path(item.name)
                if item.name == 'component-manifest.json':
                    require(item.isfile() and 0 < item.size <= MAX_DOCUMENT and not metadata, 'artifact_metadata_invalid')
                    metadata.append({'path': item.name, 'bytes': item.size,
                                     'sha256': hashlib.file_digest(package.extractfile(item), 'sha256').hexdigest()})
                    continue
                if prefix and item.name == prefix and item.isdir(): continue
                if prefix: require(item.name.startswith(prefix + '/'), 'archive_prefix_mismatch')
                path = item.name[len(prefix) + 1:] if prefix else item.name
                safe_path(path)
                if item.isdir(): continue
                require(item.isfile() or item.issym(), 'archive_link_forbidden')
                data = item.linkname.encode() if item.issym() else None
                with io.BytesIO(data) if data is not None else package.extractfile(item) as stream:
                    add(path, stream, len(data) if data is not None else item.size,
                        0o755 if item.issym() or item.mode & 0o111 else 0o644,
                        item.linkname if item.issym() else None)
    return sorted(files, key=lambda f: f['path']), total, metadata


def customize(component, archive, adapters, node):
    publisher, extension, helper = PROFILES[component['id']]
    if not helper: return
    require(component['artifact']['format'] == 'vsix', 'customization_invalid')
    adapter = plain(Path(adapters) / helper)
    source = """const fs=require('node:fs'),c=require('node:crypto'),m=require(process.argv[1]);
const r=m.releases?.find(x=>x.version===process.argv[2]);if(!r)throw Error('unknown version');
process.stdout.write(JSON.stringify({relative:r.relative,originalHash:r.originalHash}));"""
    mapped = subprocess.run([node, '-e', source, str(adapter), component['version']], capture_output=True, timeout=20)
    require(mapped.returncode == 0, 'adapter_failed')
    mapped = parse(mapped.stdout)
    prefix = 'extensions/' + publisher + '.' + extension + '-' + component['version'] + '/'
    require(mapped['relative'].startswith(prefix), 'customization_invalid')
    path = safe_path(mapped['relative'][len(prefix):])
    entries = [f for f in component['files'] if f['path'] == path]
    require(len(entries) == 1 and entries[0]['sha256'] == mapped['originalHash'], 'bundle_version_mismatch')
    with zipfile.ZipFile(archive) as package:
        bundle = package.read('extension/' + path)
    source = """const fs=require('node:fs'),c=require('node:crypto'),m=require(process.argv[1]);
const result=Buffer.from(m.patch(fs.readFileSync(0,'utf8')),'utf8');
process.stdout.write(JSON.stringify({sha256:c.createHash('sha256').update(result).digest('hex'),bytes:result.length}));"""
    patched = subprocess.run([node, '-e', source, str(adapter)], input=bundle, capture_output=True, timeout=30)
    require(patched.returncode == 0, 'adapter_failed'); result = parse(patched.stdout)
    require(digest(result.get('sha256')) and integer(result.get('bytes'), 1), 'adapter_failed')
    component['customization'] = {'bundlePath': path, 'originalBundleSha256': entries[0]['sha256'],
                                   'installedBundleSha256': result['sha256'], 'adapterSha256': sha(adapter)}
    entries[0].update(sha256=result['sha256'], bytes=result['bytes'])


def component_from_archive(item, *, inputs, adapters, node):
    fields(item, ['id', 'version', 'artifact', 'buildId'], ['id', 'version', 'artifact'])
    require(item['id'] in PROFILES and name(item['version']), 'component_unknown')
    a = item['artifact']
    fields(a, ['file', 'format', 'sha256', 'bytes', 'stripPrefix'], ['file', 'format', 'sha256', 'bytes'])
    safe_path(a['file'])
    require(a['format'] in {'vsix', 'tar'} and digest(a['sha256']) and integer(a['bytes'], 1), 'artifact_invalid')
    if 'stripPrefix' in a:
        require(a['format'] == 'tar', 'artifact_invalid'); safe_path(a['stripPrefix'])
    archive = plain(Path(inputs) / a['file'])
    require(archive.is_file() and archive.stat().st_size == a['bytes'] and sha(archive) == a['sha256'], 'artifact_hash_mismatch')
    files, total, metadata = inventory(archive, a)
    artifact = {k: v for k, v in a.items() if k != 'file'}; artifact['unpackedBytes'] = total
    if metadata: artifact['metadata'] = metadata
    component = {'id': item['id'], 'version': item['version'], 'artifact': artifact, 'files': files}
    if 'buildId' in item: component['buildId'] = item['buildId']
    customize(component, archive, adapters, node)
    return component, archive


def copy_candidate_helpers(adapters, destination, *, activity=False):
    helpers = {'cloud-codex-login.cjs', 'cloud-claude-login.cjs'}
    if activity:
        helpers.update(set().union(*ACTIVITY_HELPERS.values()))
    for helper in sorted(helpers):
        # The repository shim imports the canonical reader using a relative
        # source path. A standalone guest must receive that reader itself.
        source = (Path(__file__).resolve().parents[2] / 'src/gateway/cloudFundingReader.js'
                  if helper == 'cloud-funding-admission.cjs' else Path(adapters) / helper)
        shutil.copyfile(plain(source), Path(destination) / helper)


def build_candidate(specification, inputs, output, *, adapters, node, source_commit):
    required = ['schemaVersion', 'releaseId', 'sequence', 'base', 'components']
    fields(specification, required + ['failureRecovery', 'nativeActivity'], required)
    activity = specification.get('nativeActivity', False)
    require(type(activity) is bool, 'native_activity_invalid')
    require(type(specification['schemaVersion']) is int and specification['schemaVersion'] == 1,
            'candidate_invalid')
    require(isinstance(source_commit, str) and __import__('re').fullmatch('[a-f0-9]{40}', source_commit), 'candidate_source_invalid')
    require(isinstance(specification['components'], list) and 2 <= len(specification['components']) <= len(PROFILES), 'components_invalid')
    ids = [c.get('id') for c in specification['components']]
    require(len(set(ids)) == len(ids) and {'editorlm-core', 'office-viewer'} <= set(ids), 'candidate_core_required')
    if activity:
        require(set(NATIVE_ACTIVITY) <= set(ids), 'native_activity_components_missing')
    output = plain(Path(output)); require(not output.exists(), 'candidate_output_exists')
    output.parent.mkdir(parents=True, exist_ok=True)
    # The temporary directory contains only newly created candidate files. A failed
    # preparation cannot overwrite a prior candidate or leave a promotable folder.
    with tempfile.TemporaryDirectory(prefix='.cloud-candidate-', dir=output.parent) as temporary:
        stage = Path(temporary); payload = stage / 'candidate'; payload.mkdir()
        software = stage / 'validation'; (software / 'provision').mkdir(parents=True)
        copy_candidate_helpers(adapters, software / 'provision', activity=activity)
        components = []; archives = []
        for item in specification['components']:
            component, archive = component_from_archive(item, inputs=inputs, adapters=adapters, node=node)
            if component['id'] == 'editorlm-core':
                require(component.get('buildId') == source_commit, 'candidate_source_mismatch')
            if activity and component['id'] in NATIVE_ACTIVITY:
                from cloud_release_activity import apply_activity
                original = prepare(component, archive, software, node)
                prepared, receipt = apply_activity(component, original, software / 'provision', node)
                component['nativeActivity'] = receipt
                for row in component['files']:
                    if row['path'] in activity_targets(component):
                        data, _ = prepared[row['path']]
                        row.update(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
            components.append(component); archives.append(archive)
        manifest = {'schemaVersion': 1, 'releaseId': specification['releaseId'], 'sequence': specification['sequence'],
                    'channel': 'sandbox', 'platform': 'linux-x64', 'base': specification['base'],
                    'components': sorted(components, key=lambda c: c['id'])}
        if 'failureRecovery' in specification:
            manifest['failureRecovery'] = specification['failureRecovery']
        validate_manifest(manifest, channel='sandbox', base=specification['base'])
        raw = json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode()
        require(len(raw) <= MAX_MANIFEST, 'document_size_invalid')
        for component, archive in zip(components, archives):
            prepare(component, archive, software, node)
            destination = payload / (component['artifact']['sha256'] + '.artifact')
            shutil.copyfile(archive, destination)
            require(sha(destination) == component['artifact']['sha256'] and
                    destination.stat().st_size == component['artifact']['bytes'], 'artifact_hash_mismatch')
        (payload / 'manifest.json').write_bytes(raw)
        receipt = {'schemaVersion': 1, 'releaseId': manifest['releaseId'], 'sourceCommit': source_commit,
                   'manifestSha256': hashlib.sha256(raw).hexdigest(), 'validation': 'archive-preparation-only',
                   'signed': False, 'deployed': False,
                   'artifacts': {c['id']: c['artifact']['sha256'] for c in manifest['components']}}
        (payload / 'candidate.json').write_text(json.dumps(receipt, sort_keys=True, indent=2), encoding='utf-8')
        payload.rename(output)
        return receipt


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--specification', required=True)
    parser.add_argument('--inputs', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--source-commit', required=True)
    args = parser.parse_args()
    node = shutil.which('node'); require(node is not None, 'signature_verifier_unavailable')
    result = build_candidate(parse(Path(args.specification).read_bytes()), args.inputs, args.output,
                             adapters=Path(__file__).parent, node=node, source_commit=args.source_commit)
    print(json.dumps(result))


if __name__ == '__main__':
    main()
