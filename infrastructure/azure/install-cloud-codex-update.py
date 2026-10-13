"""Install one approved Codex release; retain accounts, settings and MCP registrations."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.request
import zipfile


def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as source:
        while data := source.read(1024 * 1024):
            digest.update(data)
    return digest.hexdigest()


def atomic(path, data, mode=0o644):
    previous = path.stat() if path.exists() else None
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix='.editorlm-codex-')
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, mode)
        if previous is not None and hasattr(os, 'chown'):
            os.chown(temporary, previous.st_uid, previous.st_gid)
        os.replace(temporary, path)
        if os.name != 'nt':
            descriptor = os.open(path.parent, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def protected(home):
    names = ['.codex/auth.json', '.codex/config.toml', '.claude.json', '.claude/settings.json',
             '.claude/.credentials.json', '.local/share/code-server/User/settings.json']
    paths = [home / name for name in names]
    paths += list((home / 'Documents').glob('*/.codex/config.toml'))
    paths += list((home / 'Documents').glob('*/.claude/settings.json'))
    return {str(path): sha(path) if path.is_file() else None for path in paths}


def pinned_registration(raw, extension_id):
    """Preserve unrelated metadata and exact bytes when no pin change is needed."""
    rows = json.loads(raw)
    assert isinstance(rows, list)
    changed = False
    for item in rows:
        if item.get('identifier', {}).get('id', '').lower() != extension_id:
            continue
        metadata = item.get('metadata', {})
        assert isinstance(metadata, dict)
        if metadata.get('pinned') is not True:
            item['metadata'] = dict(metadata, pinned=True)
            changed = True
    return json.dumps(rows).encode() if changed else raw


def install(root, home, archive, release, apply_patch=True, *,
            publisher="openai", extension_name="chatgpt", directory=None, prepared_files=None, pin_managed=False):
    root, home, archive = Path(root).resolve(), Path(home).resolve(), Path(archive).resolve()
    assert type(pin_managed) is bool and (not pin_managed or prepared_files is not None)
    version = release['version']
    assert (publisher, extension_name) in {('openai', 'chatgpt'), ('anthropic', 'claude-code'),
        ('editorlm', 'editorlm'), ('editorlm', 'office-open-xml-viewer')}
    assert release['targetPlatform'] == 'linux-x64' and not release['prerelease']
    extension_id = publisher + '.' + extension_name
    assert sha(archive) == release['sha256'] and archive.stat().st_size == release['bytes']
    registry = root / 'extensions-manifest.json'
    manifest = root / 'asset-manifest.json'
    original_registry, original_manifest = registry.read_bytes(), manifest.read_bytes()
    entries, assets = json.loads(original_registry), json.loads(original_manifest)
    matches = [item for item in entries if item['id'].lower() == extension_id]
    assert len(matches) == 1
    old = matches[0]
    directory = directory or (extension_id + '-' + version)
    assert '/' not in directory and '\\' not in directory and directory.startswith(extension_id + '-')
    destination = root / 'extensions' / directory
    assert destination.parent.resolve() == (root / 'extensions').resolve()
    before = protected(home)
    if old['version'] == version and old['directory'] == directory:
        assert old['directory'] == destination.name and destination.is_dir()
        for item in assets:
            if item['path'].startswith('extensions/' + destination.name + '/'):
                assert sha(root / item['path']) == item['sha256']
        if pin_managed:
            user_registry = home / '.local/share/code-server/extensions/extensions.json'
            if user_registry.exists():
                original = user_registry.read_bytes()
                pinned = pinned_registration(original, extension_id)
                if pinned != original:
                    atomic(user_registry, pinned, stat.S_IMODE(user_registry.stat().st_mode))
        return {'changed': False, 'version': version, 'protectedStateUnchanged': before == protected(home)}
    assert not destination.exists()
    user_extensions = home / '.local/share/code-server/extensions'
    user_registry = user_extensions / 'extensions.json'
    previous_user = user_registry.read_bytes() if user_registry.exists() else None
    registrations = json.loads(previous_user) if previous_user is not None else []
    old_link, new_link = user_extensions / old['directory'], user_extensions / destination.name
    if old_link.exists() or old_link.is_symlink():
        assert old_link.is_symlink() and old_link.resolve() == (root / 'extensions' / old['directory']).resolve()
    # A replaced OS leaves the personal disk's managed symlink dangling. Only
    # the signed installer may retain that exact link to this destination.
    retained_new = os.readlink(new_link) if new_link.is_symlink() else None
    if retained_new is not None:
        assert prepared_files is not None and new_link.resolve() == destination
    else:
        assert not new_link.exists()
    staging = Path(tempfile.mkdtemp(dir=destination.parent, prefix='.editorlm-codex-stage-'))
    committed = False
    old_target = os.readlink(old_link) if old_link.is_symlink() else None
    try:
        if prepared_files is None:
            with zipfile.ZipFile(archive) as package:
                total = 0
                for item in package.infolist():
                    name = PurePosixPath(item.filename)
                    assert not name.is_absolute() and '..' not in name.parts and '\\' not in item.filename
                    assert not stat.S_ISLNK(item.external_attr >> 16)
                    if not item.filename.startswith('extension/') or item.is_dir():
                        continue
                    target = staging.joinpath(*name.parts[1:])
                    assert target.resolve().is_relative_to(staging)
                    total += item.file_size
                    assert total < 2_000_000_000
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with package.open(item) as source, target.open('wb') as output:
                        shutil.copyfileobj(source, output)
                    target.chmod(0o755 if (item.external_attr >> 16) & 0o111 else 0o644)
        else:
            for relative, (data, mode) in prepared_files.items():
                parts = PurePosixPath(relative)
                assert not parts.is_absolute() and '..' not in parts.parts and '\\' not in relative
                assert mode in (0o644, 0o755)
                target = staging.joinpath(*parts.parts)
                assert target.resolve().is_relative_to(staging)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                target.chmod(mode)
        identity = json.loads((staging / 'package.json').read_text())
        assert identity['publisher'].lower() == publisher and identity['name'] == extension_name and identity['version'] == version
        for folder in [staging, *[path for path in staging.rglob('*') if path.is_dir()]]:
            folder.chmod(0o755)
        os.replace(staging, destination)
        replacement = dict(old, version=version, directory=destination.name)
        new_entries = [replacement if item is old else item for item in entries]
        new_assets = list(assets)
        for path in sorted(destination.rglob('*')):
            if path.is_file():
                new_assets.append({'path': path.relative_to(root).as_posix(), 'sha256': sha(path), 'bytes': path.stat().st_size})
        changed_registrations = []
        for item in registrations:
            if item.get('identifier', {}).get('id', '').lower() == extension_id:
                item = dict(item, version=version, relativeLocation=destination.name,
                            location=dict(item['location'], path=str(new_link)))
            changed_registrations.append(item)
        user_extensions.mkdir(parents=True, exist_ok=True)
        if retained_new is None:
            new_link.symlink_to(destination, target_is_directory=True)
        if old_target is not None and old_link != new_link:
            old_link.unlink()  # Only the validated managed symlink; retain all old root assets.
        atomic(registry, json.dumps(new_entries).encode())
        atomic(manifest, json.dumps(new_assets).encode())
        if previous_user is not None:
            changed_raw = json.dumps(changed_registrations).encode()
            if pin_managed:
                changed_raw = pinned_registration(changed_raw, extension_id)
            atomic(user_registry, changed_raw, stat.S_IMODE(user_registry.stat().st_mode))
        if apply_patch:
            assert extension_id == 'openai.chatgpt'
            subprocess.run([str(root / 'code-server/lib/node'), str(root / 'provision/cloud-codex-login.cjs'), str(root)], check=True)
        assert before == protected(home), 'Protected agent state changed during installation'
        committed = True
        return {'changed': True, 'version': version, 'protectedStateUnchanged': True}
    finally:
        if not committed:
            atomic(registry, original_registry)
            atomic(manifest, original_manifest)
            if previous_user is not None:
                atomic(user_registry, previous_user, stat.S_IMODE(user_registry.stat().st_mode))
            if retained_new is None and new_link.is_symlink():
                new_link.unlink()
            if old_target is not None and not old_link.is_symlink():
                old_link.symlink_to(old_target, target_is_directory=True)
            if destination.exists():
                assert destination.parent.resolve() == (root / 'extensions').resolve()
                shutil.rmtree(destination)
        if staging.exists():
            shutil.rmtree(staging)


def main():
    assert os.getuid() == 0
    root, home = Path('/opt/editorlm'), Path('/srv/editorlm/user')
    release = json.loads((Path(__file__).parent / 'codex-cloud-release.json').read_text())
    assert release['source'].startswith('https://openai.gallerycdn.vsassets.io/extensions/openai/chatgpt/' + release['version'] + '/')
    cache = root / 'downloads'
    cache.mkdir(mode=0o755, exist_ok=True)
    archive = cache / ('codex-' + release['version'] + '-linux-x64.vsix')
    current = next(item for item in json.loads((root / 'extensions-manifest.json').read_text()) if item['id'].lower() == 'openai.chatgpt')
    if current['version'] == release['version'] and not archive.exists():
        print(json.dumps({'changed': False, 'version': release['version']}))
        return
    if not archive.exists():
        temporary = archive.with_suffix('.download')
        with urllib.request.urlopen(release['source'], timeout=180) as response, temporary.open('wb') as output:
            shutil.copyfileobj(response, output)
        assert sha(temporary) == release['sha256']
        temporary.chmod(0o644)
        os.replace(temporary, archive)
    print(json.dumps(install(root, home, archive, release)))


if __name__ == '__main__':
    main()
