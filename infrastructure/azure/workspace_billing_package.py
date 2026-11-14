"""Build a local controller archive from explicit sources; never upload/install it."""
import argparse
import ast
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

from workspace_bootstrap import MAX_OVERLAY_BYTES
from cloud_release_contract import ACTIVITY_HELPERS
from workspace_installer_delivery import source_file


# These files are loaded as guest scripts/assets rather than Python imports.
ROOTS = ('workspace_billing_service.py', 'workspace_billing_package.py', 'idle_guard.py',
         'workspace_warm_pool_cache_guest.py',
         'workspace_billing_install.py', 'workspace_billing_activation_guest.py', 'workspace_billing_cleanup.py',
         'install-cloud-codex-update.py', 'workspace-profile.py','workspace_closure_inspect.py',
         'workspace_filesystem_growth_control.py','workspace_nginx.py')
ASSETS = ('cloud-release-signature.cjs', 'idle-agent-status.cjs', 'cloud-codex-login.cjs',
          'cloud-idle-activity.cjs', 'install-cloud-idle-browser.cjs', 'cloud_markdown_preview.py',
          'cloud-folder-picker.cjs', 'cloud-documents-trust.cjs', 'cloud-project-titlebar.cjs',
          'cloud-source-hover.cjs', 'cloud-source-spinner.cjs',
          'codex-cloud-release.json', 'workspace-billing.service', 'coder-credit.service')


def source_bytes(path):
    if not path.is_file() or path.is_symlink(): raise ValueError('controller_source_missing_or_linked')
    data = path.read_bytes()
    if len(data) > 2 * 1024 * 1024: raise ValueError('controller_source_too_large')
    return data.replace(b'\r\n', b'\n')


def sources(folder):
    folder = Path(folder)
    result = {}; pending = list(ROOTS)
    while pending:
        name = pending.pop()
        if name in result: continue
        data = source_bytes(folder / name); result[name] = data
        tree = ast.parse(data, filename=name)
        for node in ast.walk(tree):
            modules = [item.name for item in node.names] if isinstance(node, ast.Import) else (
                [node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
            for module in modules:
                root = module.split('.')[0]
                candidate = folder / (root + '.py')
                if candidate.is_file():
                    if root.startswith('test_'): raise ValueError('controller_test_dependency')
                    pending.append(candidate.name)
                elif root not in sys.stdlib_module_names and root != 'requests':
                    raise ValueError('controller_dependency_missing: ' + root)
    for name in ASSETS: result[name] = source_bytes(folder / name)
    for name in set().union(*ACTIVITY_HELPERS.values()):
        result[name] = source_bytes(source_file(folder, name))
    result['assets/install-workspace-overlay.sh'] = source_bytes(folder / 'install-workspace-overlay.sh')
    return result


def build(folder, overlay, output):
    files = sources(folder)
    overlay = Path(overlay); output = Path(output)
    if not overlay.is_file() or overlay.is_symlink() or not 0 < overlay.stat().st_size <= MAX_OVERLAY_BYTES:
        raise ValueError('controller_overlay_invalid')
    files['assets/workspace-overlay.tar.gz'] = overlay.read_bytes()
    receipt = {'schemaVersion': 1, 'kind': 'editorlm-credit-controller', 'target': 'dedicated-test',
               'entrypoint': 'workspace_billing_service.py', 'python': '3.12', 'dependencies': ['requests'],
               'files': {name: {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
                         for name, data in sorted(files.items())}}
    files['source-receipt.json'] = json.dumps(receipt, sort_keys=True, separators=(',', ':')).encode()
    # Exclusive creation prevents replacing a previously verified artifact.
    with output.open('xb') as stream:
        try:
            with gzip.GzipFile(filename='', mode='wb', fileobj=stream, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w') as archive:
                    for name, data in sorted(files.items()):
                        item = tarfile.TarInfo(name); item.size = len(data); item.mode = 0o644
                        archive.addfile(item, io.BytesIO(data))
        except BaseException:
            stream.close(); output.unlink()
            raise
    return {'file': str(output), 'sha256': hashlib.sha256(output.read_bytes()).hexdigest(),
            'bytes': output.stat().st_size, 'files': len(files),
            'overlaySha256': receipt['files']['assets/workspace-overlay.tar.gz']['sha256']}


def main(argv=None):
    parser = argparse.ArgumentParser(description='Build a local credit controller archive; no deployment')
    parser.add_argument('--overlay', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args(argv)
    print(json.dumps(build(Path(__file__).parent, args.overlay, args.output)))


if __name__ == '__main__': main()
