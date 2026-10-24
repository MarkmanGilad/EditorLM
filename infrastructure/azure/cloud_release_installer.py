"""Local signed component installer. Network delivery/lifecycle scheduling are separate."""
import base64
from contextlib import contextmanager
import hashlib
import importlib.util
import io
import json
import os
import posixpath
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import tarfile
import tempfile
import uuid
import zipfile
from cloud_release_activity import apply_activity

from cloud_release_contract import PROFILES, ReleaseError, require, safe_path, verify_release

_spec = importlib.util.spec_from_file_location('editorlm_codex_installer', Path(__file__).with_name('install-cloud-codex-update.py'))
codex = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(codex)


def hash_bytes(data):
    return hashlib.sha256(data).hexdigest()


def plain(path):
    path = Path(path)
    require(not any(p.is_symlink() for p in [path, *path.parents]), 'linked_control_path')
    return path


def save_json(path, value):
    plain(path)
    data = json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()
    codex.atomic(path, data, 0o600)


@contextmanager
def locked(folder):
    plain(folder);folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    plain(folder/'install.lock')
    with (folder / 'install.lock').open('a+b') as stream:
        try:
            if os.name == 'nt':
                import msvcrt
                stream.seek(0);stream.write(b'0');stream.flush();stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise ReleaseError('update_locked') from None
        try:
            yield
        finally:
            if os.name == 'nt':
                stream.seek(0);msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def assert_cleanup_settled(folder):
    path=plain(Path(folder)/'cleanup-current.json')
    if not path.exists():return
    value=json.loads(path.read_bytes())
    require(isinstance(value,dict) and value.get('kind')=='signed-software-cleanup'
        and type(value.get('schemaVersion')) is int and value['schemaVersion']==1
        and value.get('phase') in ('complete','rolled_back'), 'cleanup_recovery_required')


def idle(activity):
    try:
        free = activity() is False
    except Exception:
        free = False
    require(free, 'activity_unknown_or_busy')


def software_space(manifest):
    """Reserve extraction/staging plus the existing installer safety margin."""
    return sum(c['artifact']['unpackedBytes'] for c in manifest['components']) * 2 + 16 * 1024 * 1024


def archive_files(component, path):
    """Read only signed, bounded members; never extract an untrusted archive to the root."""
    a = component['artifact'];path = plain(path)
    require(path.is_file() and path.stat().st_size == a['bytes'] and codex.sha(path) == a['sha256'], 'artifact_corrupt')
    contents = {};total = 0;link_members=set();metadata_seen=set()
    metadata={x['path']:x for x in a.get('metadata',[])}
    def add(name, data, mode):
        nonlocal total
        safe_path(name);require(name not in contents, 'archive_duplicate')
        total += len(data);require(total <= a['unpackedBytes'], 'archive_expansion_limit')
        contents[name] = (data, mode)
    if a['format'] == 'vsix':
        with zipfile.ZipFile(path) as z:
            require(len(z.infolist()) <= 50000, 'archive_entry_limit')
            for item in z.infolist():
                safe_path(item.filename.rstrip('/'))
                require(not stat.S_ISLNK(item.external_attr >> 16), 'archive_link_forbidden')
                if item.is_dir() or not item.filename.startswith('extension/'):
                    continue
                require(item.file_size <= a['unpackedBytes'] - total, 'archive_expansion_limit')
                add(item.filename[len('extension/'):], z.read(item), 0o755 if (item.external_attr >> 16) & 0o111 else 0o644)
    else:
        with tarfile.open(path, 'r:*') as t:
            for count, item in enumerate(t):
                require(count < 50000, 'archive_entry_limit');safe_path(item.name)
                if item.name in metadata:
                    entry=metadata[item.name]
                    require(item.isfile() and item.size==entry['bytes'] and item.size<=2*1024*1024,'artifact_metadata_invalid')
                    require(hash_bytes(t.extractfile(item).read())==entry['sha256'] and item.name not in metadata_seen,'artifact_metadata_invalid')
                    metadata_seen.add(item.name);continue
                prefix=a.get('stripPrefix')
                if prefix and item.name==prefix and item.isdir():continue
                if prefix:require(item.name.startswith(prefix+'/'),'archive_prefix_mismatch')
                name=item.name[len(prefix)+1:] if prefix else item.name
                safe_path(name)
                if item.isdir():continue
                require(item.isfile() or item.issym(), 'archive_link_forbidden')
                if item.issym():
                    expected=next((f for f in component['files'] if f['path']==name),{})
                    require(expected.get('linkTarget')==item.linkname,'link_invalid')
                    add(name,item.linkname.encode(),0o755);link_members.add(name)
                else:
                    require(item.size <= a['unpackedBytes'] - total, 'archive_expansion_limit')
                    add(name, t.extractfile(item).read(), 0o755 if item.mode & 0o111 else 0o644)
    require(set(contents) == {f['path'] for f in component['files']}, 'archive_file_set_mismatch')
    require(metadata_seen==set(metadata),'artifact_metadata_invalid')
    require(link_members=={f['path'] for f in component['files'] if 'linkTarget' in f},'archive_link_type_mismatch')
    return contents


def prepare(component, archive, root, node, *, native_adapters=None):
    files = archive_files(component, archive)
    publisher, extension, helper = PROFILES[component['id']]
    if helper:
        custom = component['customization'];adapter = plain(root / 'provision' / helper)
        require(adapter.is_file() and codex.sha(adapter) == custom['adapterSha256'], 'adapter_mismatch')
        bundle, mode = files[custom['bundlePath']]
        require(hash_bytes(bundle) == custom['originalBundleSha256'], 'bundle_version_mismatch')
        runner = "const fs=require('node:fs'),c=require('node:crypto'),m=require(process.argv[1]),s=fs.readFileSync(0,'utf8');const r=m.releases?.find(x=>x.version===process.argv[2]);if(!r||r.originalHash!==c.createHash('sha256').update(s).digest('hex'))throw Error('unknown mapped bundle');process.stdout.write(m.patch(s));"
        try:
            patched = subprocess.run([str(node), '-e', runner, str(adapter), component['version']], input=bundle,
                                     capture_output=True, timeout=15)
        except (OSError, subprocess.TimeoutExpired):
            raise ReleaseError('adapter_failed') from None
        require(patched.returncode == 0 and hash_bytes(patched.stdout) == custom['installedBundleSha256'], 'adapter_failed')
        files[custom['bundlePath']] = (patched.stdout, mode)
    if 'nativeActivity' in component:
        adapters = root / 'provision' if native_adapters is None else plain(Path(native_adapters))
        files, _ = apply_activity(component, files, adapters, node, expected=component['nativeActivity'])
    for f in component['files']:
        data, mode = files[f['path']]
        require(len(data) == f['bytes'] and hash_bytes(data) == f['sha256'] and mode == f['mode'], 'installed_file_mismatch')
    if publisher:
        try:identity = json.loads(files['package.json'][0])
        except (KeyError, ValueError):raise ReleaseError('extension_identity_invalid') from None
        require(isinstance(identity.get('publisher'),str) and isinstance(identity.get('name'),str) and
                identity['publisher'].lower() == publisher and identity['name'].lower() == extension and
                identity.get('version') == component['version'], 'extension_identity_invalid')
    else:
        require(('bin/python3' if component['id'] == 'python-runtime' else 'bin/pandoc') in files, 'runtime_entry_missing')
    return files


def verify_tree(component, destination):
    expected={f['path']:f for f in component['files']};found=set()
    if not destination.is_dir() or destination.is_symlink():return False
    for base,dirs,files in os.walk(destination,followlinks=False):
        for name in files+[d for d in dirs if (Path(base)/d).is_symlink()]:
            p=Path(base)/name;rel=p.relative_to(destination).as_posix();found.add(rel);f=expected.get(rel)
            if not f:return False
            if 'linkTarget' in f:
                if not p.is_symlink() or os.readlink(p)!=f['linkTarget'] or not p.resolve().is_relative_to(destination):return False
            elif p.is_symlink() or not p.is_file() or codex.sha(p)!=f['sha256']:return False
            elif os.name!='nt' and stat.S_IMODE(p.stat().st_mode)!=f['mode']:return False
    return found==set(expected)


def directory(component):
    publisher, name, _ = PROFILES[component['id']]
    folder = (publisher + '.' + name if publisher else name) + '-' + component['version']
    if component['id'] in ('editorlm-core', 'office-viewer'):
        folder += '-' + component['artifact']['sha256'][:16]
    elif 'nativeActivity' in component:
        # Vendor version/archive identity does not identify our installed
        # adaptations. Keep the baseline and each signed byte inventory in
        # separate immutable trees; never overwrite a same-version directory.
        from cloud_release_inspection import inventory_fingerprint
        folder += '-' + inventory_fingerprint(component['files'])['sha256'][:16]
    return ('extensions' if publisher else 'runtime'), folder


def pointer(component, root):
    if component['id'] == 'python-runtime':return root / 'runtime/python-3.12.10'
    if component['id'] == 'pandoc':return root / 'bin/pandoc'
    return None


def fingerprints(home):
    result = codex.protected(home)
    for pattern in ['*/.mcp.json', '*/.vscode/settings.json']:
        for p in (home / 'Documents').glob(pattern):
            if p.is_file():result[str(p)] = codex.sha(p)
    return result


def snapshot_file(path):
    plain(path)
    return {'data': base64.b64encode(path.read_bytes()).decode(), 'mode': stat.S_IMODE(path.stat().st_mode)} if path.exists() else None


def snapshot_link(path, root):
    if path.is_symlink():
        require(path.resolve().is_relative_to(root), 'unmanaged_extension_link')
        return os.readlink(path)
    require(not path.exists(), 'unmanaged_extension_link')
    return None


def predicted_metadata(component, prepared, root, home):
    """Record all legal metadata prefixes before entering the existing atomic installer."""
    paths=[root/'asset-manifest.json',root/'extensions-manifest.json',home/'.local/share/code-server/extensions/extensions.json']
    values={str(p):p.read_bytes() if p.exists() else None for p in paths}
    publisher,ext,_=PROFILES[component['id']];area,name=directory(component);dest=root/area/name
    rows=json.loads(values[str(paths[0])]);registry=json.loads(values[str(paths[1])])
    if publisher:
        old=next(e for e in registry if e['id'].lower()==publisher+'.'+ext)
        if values[str(paths[2])] is not None:
            values[str(paths[2])]=codex.pinned_registration(values[str(paths[2])],publisher+'.'+ext)
        if old['version']==component['version'] and old['directory']==name:return values
        registry=[dict(e,version=component['version'],directory=name) if e is old else e for e in registry]
        for path in sorted(dest/rel for rel in prepared):
            data,_=prepared[path.relative_to(dest).as_posix()]
            rows.append({'path':path.relative_to(root).as_posix(),'sha256':hash_bytes(data),'bytes':len(data)})
        values[str(paths[1])]=json.dumps(registry).encode()
        if values[str(paths[2])] is not None:
            registrations=json.loads(values[str(paths[2])]);changed=[]
            for e in registrations:
                if e.get('identifier',{}).get('id','').lower()==publisher+'.'+ext:
                    e=dict(e,version=component['version'],relativeLocation=name,location=dict(e['location'],path=str(paths[2].parent/name)))
                changed.append(e)
            values[str(paths[2])]=json.dumps(changed).encode()
    else:
        rows=[e for e in rows if not e['path'].startswith(dest.relative_to(root).as_posix()+'/')]
        descriptors={f['path']:f for f in component['files']}
        def contents(path,visited=None):
            visited=set() if visited is None else visited
            require(path not in visited,'runtime_link_cycle');visited.add(path)
            if path not in descriptors:return None
            f=descriptors[path]
            if 'linkTarget' in f:return contents(posixpath.normpath(str(PurePosixPath(path).parent/f['linkTarget'])),visited)
            return prepared[path][0]
        for f in component['files']:
            data=contents(f['path'])
            if data is not None:rows.append({'path':(dest/f['path']).relative_to(root).as_posix(),'sha256':hash_bytes(data),'bytes':len(data)})
    values[str(paths[0])]=json.dumps(rows).encode()
    return values


def restore(root, home, folder, journal):
    require(journal['root'] == str(root) and journal['home'] == str(home), 'recovery_scope_mismatch')
    expected = journal['allowedMetadata']
    paths = [root/'asset-manifest.json', root/'extensions-manifest.json', home/'.local/share/code-server/extensions/extensions.json']
    require(set(journal['beforeMetadata']) == {str(p) for p in paths}, 'recovery_scope_mismatch')
    for p in paths:
        plain(p);now = hash_bytes(p.read_bytes()) if p.exists() else None
        old = journal['beforeMetadata'][str(p)]
        before = hash_bytes(base64.b64decode(old['data'])) if old else None
        require(now == before or now in expected.get(str(p), []), 'concurrent_metadata_change')
    for text, target in journal['links'].items():
        p = Path(text)
        require(p.parent == home/'.local/share/code-server/extensions' or p in [root/'runtime/python-3.12.10', root/'bin/pandoc'], 'recovery_scope_mismatch')
        if p.is_symlink():require(p.resolve().is_relative_to(root), 'unmanaged_extension_link');p.unlink()
        if p.is_dir() and p == root/'runtime/python-3.12.10' and not Path(journal['retainedDirectories'].get(str(p), str(p)+'.missing')).exists():
            continue
        require(not p.exists(), 'recovery_pointer_busy')
        if target is not None:p.symlink_to(target, target_is_directory=p.parent != root/'bin')
    for old, retained in journal['retainedDirectories'].items():
        p, kept = Path(old), Path(retained)
        require(p == root/'runtime/python-3.12.10' and kept.parent == p.parent and kept.name.startswith(p.name+'.retained-'), 'recovery_scope_mismatch')
        if p.is_dir() and not p.is_symlink() and not kept.exists():continue
        require(not p.exists() and not p.is_symlink() and kept.is_dir() and not kept.is_symlink(), 'recovery_directory_changed')
        kept.rename(p)
    for p in paths:
        value = journal['beforeMetadata'][str(p)]
        if value is None:
            if p.exists():p.unlink()
        else:codex.atomic(p, base64.b64decode(value['data']), value['mode'])
    for text in journal['createdDirectories']:
        p = Path(text)
        require(p.parent in [root/'extensions', root/'runtime'] and not p.is_symlink() and p.resolve().is_relative_to(root), 'recovery_scope_mismatch')
        if p.exists():shutil.rmtree(p)
    journal['phase'] = 'rolled_back';save_json(folder/'transaction.json', journal)
    state_path = folder/'release-state.json'
    if state_path.exists():
        state = json.loads(state_path.read_bytes());state['phase'] = 'rolled_back';save_json(state_path,state)


def recover(root, home, state_dir, activity):
    root, home, folder = plain(root).resolve(), plain(home).resolve(), plain(state_dir).resolve()
    with locked(folder):
        assert_cleanup_settled(folder)
        idle(activity);path = folder/'transaction.json'
        if not path.exists():return {'recovered': False}
        journal = json.loads(path.read_bytes())
        if journal['phase'] not in ('applying', 'needs_recovery'):return {'recovered': False}
        restore(root, home, folder, journal)
        return {'recovered': True, 'userDataRestored': False}


def retain_verification(raw, keyring_raw, manifest, accepted, root, folder):
    """Immutable software history, never current-health or cleanup authority.

    Called under the installation lock after successful health and metadata
    checks. A later failure/rollback leaves this historical evidence intact.
    """
    root, folder = plain(Path(root)).resolve(), plain(Path(folder)).resolve()
    history = plain(folder / 'verified-releases')
    history.mkdir(mode=0o700, exist_ok=True)
    require(history.is_dir() and history.stat().st_dev == folder.stat().st_dev,
            'verification_history_scope_invalid')
    if os.name != 'nt':
        require(history.stat().st_uid == os.geteuid() and history.stat().st_mode & 0o077 == 0,
                'verification_history_permissions')
    value = {'schemaVersion': 1, 'kind': 'software-verification-history',
        'softwareRoot': str(root), 'transactionDirectory': str(folder),
        'releaseId': manifest['releaseId'], 'trust': accepted,
        'manifest': base64.b64encode(raw).decode('ascii'),
        'keyring': base64.b64encode(keyring_raw).decode('ascii'),
        'directories': {c['id']: '/'.join(directory(c)) for c in manifest['components']}}
    data = json.dumps(value, sort_keys=True, separators=(',', ':')).encode('utf-8')
    path = plain(history / (hash_bytes(data) + '.json'))
    if path.exists():
        require(path.is_file() and path.stat().st_nlink == 1 and path.stat().st_size == len(data) and path.read_bytes() == data,
                'verification_history_conflict')
        return path
    require(shutil.disk_usage(folder).free >= len(data) + 16 * 1024 * 1024,
            'verification_history_space_insufficient')
    temporary = history / ('.verification-' + uuid.uuid4().hex)
    try:
        codex.atomic(temporary, data, 0o600)
        try:
            # Exclusive publication: a prior receipt is never replaced.
            os.link(temporary, path)
        except FileExistsError:
            plain(path)
            require(path.is_file() and path.stat().st_nlink == 1 and path.stat().st_size == len(data)
                    and path.read_bytes() == data, 'verification_history_conflict')
    finally:
        if temporary.exists():temporary.unlink()
    if os.name != 'nt':
        descriptor = os.open(history, os.O_RDONLY | os.O_DIRECTORY)
        try:os.fsync(descriptor)
        finally:os.close(descriptor)
    return path


def previous_installation(state, journal, root, home, metadata):
    """Record a committed predecessor, not the latest historical verification.

    Absence is explicit for first installs, recovered/unfinished transactions,
    and installations without matching current metadata. Retention must defer
    rather than guess a previous release from its sequence or directory name.
    Signatures and installed bytes still require independent retention checks.
    """
    keys = ('highestSequence', 'manifestSha256', 'keyringVersion', 'keyringSha256')
    if (state.get('phase') != 'complete' or not isinstance(journal, dict)
            or journal.get('phase') != 'complete' or journal.get('root') != str(root)
            or journal.get('home') != str(home) or not state.get('releaseId')
            or journal.get('releaseId') != state['releaseId']
            or any(key not in state for key in keys)):
        return None
    actual = {str(p): hash_bytes(p.read_bytes()) if p.exists() else None for p in metadata}
    if journal.get('afterMetadata') != actual:
        return None
    return {'releaseId': state['releaseId'], 'trust': {key: state[key] for key in keys}}


def install_release(raw, keyring_raw, trust_anchor, artifacts, *, root, home, state_dir,
                    node, channel, base, activity, health=None, free_space=shutil.disk_usage, native_adapters=None):
    """Trusted embedding API. No unsigned mode and no unattended CLI apply path."""
    root, home, folder = plain(root).resolve(), plain(home).resolve(), plain(state_dir).resolve()
    require(root != home and not folder.is_relative_to(home) and not root.is_relative_to(home), 'installation_scope_invalid')
    with locked(folder):
        assert_cleanup_settled(folder)
        idle(activity)
        journal_path = folder/'transaction.json'
        prior_journal = json.loads(plain(journal_path).read_bytes()) if journal_path.exists() else None
        if prior_journal is not None:
            require(prior_journal['phase'] not in ('applying', 'needs_recovery'), 'recovery_required')
        state_path = plain(folder/'release-state.json')
        plain(journal_path)
        state = json.loads(state_path.read_bytes()) if state_path.exists() else {}
        manifest, accepted = verify_release(raw, keyring_raw, trust_anchor, node, channel=channel, base=base, state=state)
        required = software_space(manifest)
        require(free_space(root).free >= required, 'disk_space_insufficient')
        prepared = {}
        for c in manifest['components']:
            if os.name=='nt':
                seen={}
                for f in c['files']:
                    parts=f['path'].split('/')
                    for count in range(1,len(parts)+1):
                        path='/'.join(parts[:count]);fold=path.casefold()
                        require(fold not in seen or seen[fold]==path,'filesystem_case_conflict')
                        seen[fold]=path
            require(c['id'] in artifacts, 'artifact_missing')
            prepared[c['id']] = prepare(c, Path(artifacts[c['id']]), root, node, native_adapters=native_adapters)
        before_protected = fingerprints(home)
        metadata = [root/'asset-manifest.json', root/'extensions-manifest.json', home/'.local/share/code-server/extensions/extensions.json']
        require(metadata[0].is_file() and metadata[1].is_file(), 'base_installation_missing')
        registry = json.loads(metadata[1].read_bytes());links = {};retained = {};created = []
        for c in manifest['components']:
            area, name = directory(c);dest = root/area/name;plain(dest)
            publisher, ext, _ = PROFILES[c['id']]
            if publisher:
                entries = [e for e in registry if e['id'].lower() == publisher+'.'+ext]
                require(len(entries) == 1, 'base_component_missing')
                for name in [entries[0]['directory'], dest.name]:
                    safe_path(name);require('/' not in name, 'extension_directory_invalid')
                    p = home/'.local/share/code-server/extensions'/name
                    links[str(p)] = snapshot_link(p, root)
            else:
                alias = pointer(c, root);plain(alias.parent)
                if alias.exists() and not alias.is_symlink():
                    require(c['id'] == 'python-runtime' and alias.is_dir() and alias != dest, 'runtime_pointer_unmanaged')
                    retained[str(alias)] = str(alias.with_name(alias.name+'.retained-'+uuid.uuid4().hex))
                    links[str(alias)] = None
                else:links[str(alias)] = snapshot_link(alias, root)
            if dest.exists():
                require(verify_tree(c,dest), 'version_directory_conflict')
            else:created.append(str(dest))
        if state.get('phase') == 'complete' and state.get('manifestSha256') == accepted['manifestSha256']:
            for c in manifest['components']:
                publisher, ext, _ = PROFILES[c['id']];area,name=directory(c);dest=root/area/name
                require(verify_tree(c, dest), 'active_tree_mismatch')
                if publisher:
                    require(next(e['directory'] for e in registry if e['id'].lower()==publisher+'.'+ext)==name,'active_registration_mismatch')
                    if metadata[2].exists():
                        for row in json.loads(metadata[2].read_bytes()):
                            if row.get('identifier',{}).get('id','').lower()==publisher+'.'+ext:
                                require(row.get('relativeLocation')==name and row.get('version')==c['version'],'active_registration_mismatch')
                else:
                    alias=pointer(c,root);target=dest/('bin/pandoc' if c['id']=='pandoc' else '')
                    require(alias.is_symlink() and alias.resolve()==target.resolve(),'active_pointer_mismatch')
            return {'changed': False, 'releaseId': manifest['releaseId'], 'phase': 'complete'}
        idle(activity);require(free_space(root).free >= required, 'disk_space_insufficient')
        journal = {'phase': 'applying', 'root': str(root), 'home': str(home), 'releaseId': manifest['releaseId'],
                   'previousInstallation': previous_installation(state, prior_journal, root, home, metadata),
                   'beforeMetadata': {str(p): snapshot_file(p) for p in metadata}, 'afterMetadata': {},
                   'links': links, 'retainedDirectories': retained, 'createdDirectories': created,
                   'allowedMetadata':{str(p):[] for p in metadata}}
        # The high water mark survives failed activation/software rollback.
        save_json(state_path, dict(accepted, phase='accepted'));save_json(journal_path, journal)
        try:
            for c in manifest['components']:
                idle(activity)
                publisher, ext, _ = PROFILES[c['id']];area, name = directory(c);dest = root/area/name
                prediction=predicted_metadata(c,prepared[c['id']],root,home)
                for text,value in prediction.items():
                    digest=hash_bytes(value) if value is not None else None
                    if digest not in journal['allowedMetadata'][text]:journal['allowedMetadata'][text].append(digest)
                save_json(journal_path,journal)
                if publisher:
                    release = {'version': c['version'], 'targetPlatform': 'linux-x64', 'prerelease': False,
                               'sha256': c['artifact']['sha256'], 'bytes': c['artifact']['bytes']}
                    codex.install(root, home, artifacts[c['id']], release, apply_patch=False, publisher=publisher,
                                  extension_name=ext, directory=name, prepared_files=prepared[c['id']], pin_managed=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    if not dest.exists():
                        stage = Path(tempfile.mkdtemp(dir=dest.parent, prefix='.release-stage-'))
                        try:
                            for rel, (data, mode) in prepared[c['id']].items():
                                p=stage/rel;plain(p.parent);p.parent.mkdir(parents=True,exist_ok=True)
                                descriptor=next(f for f in c['files'] if f['path']==rel)
                                if 'linkTarget' in descriptor:
                                    target=descriptor['linkTarget'];require((p.parent/target).resolve().is_relative_to(stage),'link_invalid')
                                    normalized=posixpath.normpath(str(PurePosixPath(rel).parent/target))
                                    is_dir=any(f['path'].startswith(normalized+'/') for f in c['files'])
                                    p.symlink_to(target,target_is_directory=is_dir)
                                else:p.write_bytes(data);p.chmod(mode)
                            for folder_path in [stage]+[p for p in stage.rglob('*') if p.is_dir() and not p.is_symlink()]:folder_path.chmod(0o755)
                            stage.rename(dest)
                        finally:
                            if stage.exists():require(stage.parent==dest.parent and not stage.is_symlink(), 'stage_scope');shutil.rmtree(stage)
                    alias=pointer(c,root);alias.parent.mkdir(parents=True,exist_ok=True)
                    if str(alias) in retained:
                        alias.rename(Path(retained[str(alias)]));journal['retainedDirectories'][str(alias)] = retained[str(alias)]
                        save_json(journal_path,journal)
                    target=dest/('bin/pandoc' if c['id']=='pandoc' else '')
                    if not (alias.is_symlink() and alias.resolve()==target.resolve()):
                        temporary_alias=alias.with_name('.release-pointer-'+uuid.uuid4().hex)
                        made=False
                        try:
                            temporary_alias.symlink_to(target,target_is_directory=c['id']=='python-runtime');made=True
                            os.replace(temporary_alias,alias)
                        finally:
                            if made and temporary_alias.is_symlink():temporary_alias.unlink()
                    rows=json.loads((root/'asset-manifest.json').read_bytes())
                    rows=[x for x in rows if not x['path'].startswith(dest.relative_to(root).as_posix()+'/')]
                    rows += [{'path':(dest/f['path']).relative_to(root).as_posix(),'sha256':codex.sha(dest/f['path']),'bytes':(dest/f['path']).stat().st_size} for f in c['files'] if (dest/f['path']).is_file()]
                    codex.atomic(root/'asset-manifest.json',json.dumps(rows).encode())
                require(all((p.read_bytes() if p.exists() else None)==prediction[str(p)] for p in metadata),'concurrent_metadata_change')
                require(verify_tree(c,dest),'installed_tree_mismatch')
                journal['afterMetadata']={str(p):hash_bytes(p.read_bytes()) if p.exists() else None for p in metadata}
                save_json(journal_path,journal)
            require(fingerprints(home)==before_protected,'protected_settings_changed')
            require(health is not None and health(manifest) is True,'health_unknown_or_failed')
            require(fingerprints(home)==before_protected,'protected_settings_changed')
            require(all((p.read_bytes() if p.exists() else None)==prediction[str(p)] for p in metadata),'concurrent_metadata_change')
            retain_verification(raw,keyring_raw,manifest,accepted,root,folder)
            save_json(state_path,dict(accepted,phase='complete',releaseId=manifest['releaseId']))
            journal['phase']='complete';save_json(journal_path,journal)
            return {'changed':True,'phase':'complete','releaseId':manifest['releaseId'],
                    'componentsVerified':len(manifest['components']),'protectedStateUnchanged':True}
        except Exception:
            journal['phase']='needs_recovery';save_json(journal_path,journal)
            idle(activity);restore(root,home,folder,journal)
            raise
