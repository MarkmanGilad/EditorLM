"""Offline source-only worker/monitor archive. Never install, upload or start it."""
import argparse
import ast
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

ENTRYPOINTS = {'worker': 'payment_worker_main.py', 'monitor': 'payment_monitor_main.py',
               'trial-notifier': 'trial_retention_main.py'}
EXTERNAL = {'fastapi', 'httpx', 'psycopg', 'cryptography', 'jinja2', 'uvicorn'}
ASSETS = tuple('editorlm-payment-' + role + suffix for role in ENTRYPOINTS for suffix in ('.service', '.timer'))
MAX_ARCHIVE = 4 * 1024 * 1024


def source_bytes(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError('payment_package_source_missing_or_linked')
    data = path.read_bytes()
    if len(data) > 1024 * 1024:
        raise ValueError('payment_package_source_too_large')
    return data.replace(b'\r\n', b'\n')


def sources(root):
    root = Path(root)
    folder = root / 'gateway' / 'account-service'
    files = {}
    for role, entry in ENTRYPOINTS.items():
        pending, included = [entry], set()
        while pending:
            name = pending.pop()
            if name in included:
                continue
            included.add(name)
            data = source_bytes(folder / name)
            files[role + '/' + name] = data
            for node in ast.walk(ast.parse(data, filename=name)):
                if isinstance(node, ast.ImportFrom) and node.level:
                    raise ValueError('payment_package_relative_import')
                modules = [alias.name for alias in node.names] if isinstance(node, ast.Import) else (
                    [node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
                for module in modules:
                    base = module.split('.')[0]
                    candidate = folder / (base + '.py')
                    if candidate.is_file():
                        if base.startswith('test_'):
                            raise ValueError('payment_package_test_dependency')
                        pending.append(candidate.name)
                    elif base not in sys.stdlib_module_names and base not in EXTERNAL:
                        raise ValueError('payment_package_dependency_missing: ' + base)
    files['requirements.txt'] = source_bytes(folder / 'requirements.txt')
    assets = root / 'infrastructure' / 'azure' / 'payments'
    for name in ASSETS:
        files['systemd/' + name] = source_bytes(assets / name)
    for role in ENTRYPOINTS:
        files['configuration/' + role + '.example.json'] = source_bytes(assets / (role + '.example.json'))
    files['DELIVERY_HE.md'] = source_bytes(root / 'Docs' / 'Billing' / '14_Payment_Jobs_Delivery_HE.md')
    files['OPERATIONS.md'] = source_bytes(root / 'Docs' / 'Billing' / '13_Operations_and_Retention.md')
    receipt = dict(schemaVersion=1, kind='editorlm-payment-jobs', deployment='credits-new-azure',
        python='3.12', entrypoints=ENTRYPOINTS, files={name: dict(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
                                                   for name, data in sorted(files.items())})
    files['source-receipt.json'] = json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()
    return files


def check(root, archive):
    archive = Path(archive)
    if archive.is_symlink() or not archive.is_file() or not 0 < archive.stat().st_size <= MAX_ARCHIVE:
        raise ValueError('payment_package_invalid')
    expected = sources(root)
    with tarfile.open(archive, 'r:gz') as stream:
        seen = set()
        for item in stream:
            if (not item.isfile() or item.name in seen or item.name not in expected
                    or item.mode != 0o644 or item.size != len(expected[item.name])
                    or stream.extractfile(item).read(item.size + 1) != expected[item.name]):
                raise ValueError('payment_package_content_mismatch')
            seen.add(item.name)
        if seen != set(expected):
            raise ValueError('payment_package_content_missing')
    return dict(file=str(archive), sha256=hashlib.sha256(archive.read_bytes()).hexdigest(),
                bytes=archive.stat().st_size, files=len(expected))


def build(root, archive):
    files = sources(root)
    archive = Path(archive)
    with archive.open('xb') as output:
        try:
            with gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w') as stream:
                    for name, data in sorted(files.items()):
                        item = tarfile.TarInfo(name)
                        item.size, item.mode = len(data), 0o644
                        stream.addfile(item, io.BytesIO(data))
        except BaseException:
            output.close()
            archive.unlink()
            raise
    return check(root, archive)


def main():
    parser = argparse.ArgumentParser(description='Build/check local payment workers; no deployment')
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    print(json.dumps((check if args.check else build)(root, args.output)))


if __name__ == '__main__':
    main()
