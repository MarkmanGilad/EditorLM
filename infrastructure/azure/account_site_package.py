"""Reproducible account-site source archive; no secrets, install or deployment."""
import argparse
import ast
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

from payment_jobs_package import EXTERNAL as PAYMENT_EXTERNAL, source_bytes

# The account middleware uses MutableHeaders from FastAPI's Starlette dependency.
EXTERNAL = PAYMENT_EXTERNAL | {'pydantic', 'msal', 'requests', 'starlette'}

ASSETS = ('account.css', 'browser-handoff.js', 'desktop-handoff.js', 'email-code.js', 'paddle-checkout.js', 'closure-progress.js',
          'landing/index.html', 'landing/landing.css', 'landing/app-screenshot.webp', 'landing/app-screenshot-small.webp')
MAX_ARCHIVE = 8 * 1024 * 1024
DEPLOYMENT_ASSETS = ('editorlm-account-site.service', 'site.env.example', 'nginx-site.conf.example')


def sources(root):
    folder = Path(root) / 'gateway/account-service'
    pending, included, files = ['main.py'], set(), {}
    while pending:
        name = pending.pop()
        if name in included: continue
        included.add(name)
        source = folder / name
        if not source.is_file() and name in {"workspace_http.py", "blob_delegation.py"}:
            source = Path(root) / "infrastructure/azure" / name
        data = source_bytes(source)
        files['site/' + name] = data
        for node in ast.walk(ast.parse(data, filename=name)):
            if isinstance(node, ast.ImportFrom) and node.level:
                raise ValueError('account_package_relative_import')
            modules = [v.name for v in node.names] if isinstance(node, ast.Import) else (
                [node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
            for module in modules:
                base = module.split('.')[0]
                candidate = folder / (base + '.py')
                if candidate.is_file() or base in {'workspace_http', 'blob_delegation'}:
                    if base.startswith('test_'): raise ValueError('account_package_test_dependency')
                    pending.append(candidate.name)
                elif base not in sys.stdlib_module_names and base not in EXTERNAL:
                    raise ValueError('account_package_dependency_missing:' + base)
    # Public legal assets are exactly the application's reviewed route map;
    # repository candidates and arbitrary files do not become published assets.
    legal = ast.parse(files['site/legal_routes.py'])
    mappings = [ast.literal_eval(node.value) for node in legal.body if isinstance(node, ast.Assign)
                and any(isinstance(target, ast.Name) and target.id in {'LEGAL_FILES', 'SANDBOX_LEGAL_FILES'} for target in node.targets)]
    if len(mappings) != 2 or not all(isinstance(mapping, dict) for mapping in mappings): raise ValueError('account_package_legal_map_invalid')
    assets = list(ASSETS)
    school = ast.parse(files['site/school_package.py'])
    members, = [ast.literal_eval(node.value) for node in school.body if isinstance(node, ast.Assign)
                and any(isinstance(t, ast.Name) and t.id == 'FILES' for t in node.targets)]
    for member in members:
        if Path(member).name != member or '/' in member or '\\' in member:
            raise ValueError('account_package_school_asset_invalid')
        assets.append('school-mcp/' + member)
    for name, kind in (entry for mapping in mappings for entry in mapping.values()):
        if (not isinstance(name, str) or Path(name).name != name or '/' in name or '\\' in name
                or kind not in {'text/html', 'text/css'}):
            raise ValueError('account_package_legal_asset_invalid')
        assets.append('legal/' + name)
    for name in assets:
        path = folder / name
        if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(folder.resolve()):
            raise ValueError('account_package_asset_invalid')
        data = path.read_bytes()
        if not 0 < len(data) <= 2 * 1024 * 1024: raise ValueError('account_package_asset_size')
        files['site/' + name] = data if name.endswith('.webp') else data.replace(b'\r\n', b'\n')
    # Use the identical public keys embedded by desktop/package_pilot.py.
    files['site/capability-trust.json'] = source_bytes(Path(root) / 'resources' / 'capability-trust.json')
    files['requirements.txt'] = source_bytes(folder / 'requirements.txt')
    for name in DEPLOYMENT_ASSETS:
        files['deployment/' + name] = source_bytes(Path(root) / 'infrastructure/azure/accounts' / name)
    receipt = dict(schemaVersion=1, kind='editorlm-account-site', deployment='credits-new-azure',
        python='3.12', entrypoint='main:app', files={name: dict(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
            for name, data in sorted(files.items())})
    files['source-receipt.json'] = json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()
    return files


def check(root, archive):
    archive = Path(archive)
    if archive.is_symlink() or not archive.is_file() or not 0 < archive.stat().st_size <= MAX_ARCHIVE:
        raise ValueError('account_package_invalid')
    expected = sources(root)
    with tarfile.open(archive, 'r:gz') as stream:
        seen = set()
        for item in stream:
            if (not item.isfile() or item.name in seen or item.name not in expected or item.mode != 0o644
                    or item.size != len(expected[item.name])
                    or stream.extractfile(item).read(item.size + 1) != expected[item.name]):
                raise ValueError('account_package_content_mismatch')
            seen.add(item.name)
        if seen != set(expected): raise ValueError('account_package_content_missing')
    return dict(file=str(archive), sha256=hashlib.sha256(archive.read_bytes()).hexdigest(),
                bytes=archive.stat().st_size, files=len(expected))


def build(root, archive):
    files = sources(root); archive = Path(archive)
    with archive.open('xb') as output:
        try:
            with gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w') as stream:
                    for name, data in sorted(files.items()):
                        item = tarfile.TarInfo(name); item.size = len(data); item.mode = 0o644
                        stream.addfile(item, io.BytesIO(data))
        except BaseException:
            output.close(); archive.unlink(); raise
    return check(root, archive)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    print(json.dumps((check if args.check else build)(Path(__file__).resolve().parents[2], args.output)))


if __name__ == '__main__': main()
