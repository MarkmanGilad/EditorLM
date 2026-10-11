"""Offline Supabase embedding function source package; never deploy a function."""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile

FUNCTION = 'supabase/functions/embedding-gateway/'
FILES = ('index.ts', 'handler.ts', 'incidentMail.ts', 'generated/embeddingInput.js',
         'generated/tokenizer.js', 'generated/tiktoken_bg.js', 'generated/LICENSE',
         'generated/manifest.json', 'generated/package.json')
MAX_BYTES = 8 * 1024 * 1024


def sources(root):
    root = Path(root).resolve()
    folder = root / 'gateway'
    files = {}
    for name in ('supabase/config.toml', *(FUNCTION + name for name in FILES)):
        path = folder / name
        if (not path.is_file() or any(p.is_symlink() for p in (path, *path.parents) if p != root)
                or not path.resolve().is_relative_to(folder.resolve())):
            raise ValueError('embedding_package_source_missing_or_linked')
        data = path.read_bytes()
        if not 0 < len(data) <= MAX_BYTES:
            raise ValueError('embedding_package_source_size')
        files[name] = data
    # This is local CLI configuration, not a linked cloud project. A future
    # upload must supply the independently reviewed new project ref explicitly.
    import tomllib
    config = tomllib.loads(files['supabase/config.toml'].decode('utf8'))
    if config != {'project_id': 'editorlm', 'functions': {'embedding-gateway': {'verify_jwt': True}}}:
        raise ValueError('embedding_package_configuration_changed')
    manifest = json.loads(files[FUNCTION + 'generated/manifest.json'])
    canonical = (root / 'src/gateway/embeddingInput.ts').read_bytes().replace(b'\r\n', b'\n')
    if (manifest.get('contractSha256') != hashlib.sha256(canonical).hexdigest()
            or manifest.get('tokenizer') != '@dqbd/tiktoken@1.0.22'
            or manifest.get('encoding') != 'cl100k_base'):
        raise ValueError('embedding_package_generated_contract_stale')
    for name, data in files.items():
        if not name.endswith(('.ts', '.js')):
            continue
        code = data.decode('utf8')
        if re.search(r'\bimport\s*\(', code):
            raise ValueError('embedding_package_dynamic_import')
        for imported in re.findall(r'''\b(?:import|export)\s+(?:[^;\n]*?\s+from\s+)?["']([^"']+)["']''', code):
            if not imported.startswith('./') or str(PurePosixPath(name).parent / imported) not in files:
                raise ValueError('embedding_package_dependency_missing_or_remote')
    receipt = dict(schemaVersion=1, kind='editorlm-embedding-gateway-source', deployed=False,
        projectRef='yjpsfrrhmjhaxqwjakgr',
        files={name: dict(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
               for name, data in sorted(files.items())})
    files['source-receipt.json'] = json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()
    return files


def check(root, output):
    output = Path(output)
    if output.is_symlink() or not output.is_file() or not 0 < output.stat().st_size <= MAX_BYTES:
        raise ValueError('embedding_package_archive_invalid')
    expected = sources(root)
    with tarfile.open(output, 'r:gz') as archive:
        members = archive.getmembers()
        if len(members) != len(expected) or {m.name for m in members} != set(expected):
            raise ValueError('embedding_package_contents_mismatch')
        for member in members:
            if (not member.isfile() or member.mode != 0o644 or member.size != len(expected[member.name])
                    or archive.extractfile(member).read() != expected[member.name]):
                raise ValueError('embedding_package_source_mismatch')
    return dict(file=str(output), bytes=output.stat().st_size,
                sha256=hashlib.sha256(output.read_bytes()).hexdigest(), files=len(expected), deployed=False)


def build(root, output):
    files = sources(root)
    with Path(output).open('xb') as stream:
        with gzip.GzipFile(filename='', mode='wb', fileobj=stream, mtime=0) as zipped:
            with tarfile.open(fileobj=zipped, mode='w') as archive:
                for name, data in sorted(files.items()):
                    entry = tarfile.TarInfo(name)
                    entry.size, entry.mode = len(data), 0o644
                    archive.addfile(entry, io.BytesIO(data))
    return check(root, output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    print(json.dumps((check if args.check else build)(Path(__file__).resolve().parents[2], args.output)))
