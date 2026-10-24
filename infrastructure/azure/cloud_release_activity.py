"""Prepare reviewed native activity adapters before signing, then replay exactly.

Input archives remain immutable. Only listed software files are transformed;
no user profiles, conversations, provider calls or running processes are used.
"""
import hashlib
from pathlib import Path
import subprocess

from cloud_release_contract import ACTIVITY_HELPERS, NATIVE_ACTIVITY, ReleaseError, require


def sha(data):
    return hashlib.sha256(data).hexdigest()


def apply_activity(component, files, adapters, node, *, expected=None):
    identity = component['id']
    require(identity in NATIVE_ACTIVITY, 'native_activity_invalid')
    version, targets = NATIVE_ACTIVITY[identity]
    require(component['version'] == version, 'native_activity_version')
    folder = Path(adapters)
    helpers = {}
    for name in sorted(ACTIVITY_HELPERS[identity]):
        file = folder / name
        require(file.is_file() and not file.is_symlink() and file.stat().st_size <= 512 * 1024,
                'native_activity_helper_missing')
        helpers[name] = sha(file.read_bytes())
    if expected is not None:
        require(helpers == expected['helpers'], 'native_activity_helper_mismatch')
    result = dict(files)
    rows = []
    runner = "const fs=require('node:fs');process.stdout.write(require(process.argv[1]).patch(fs.readFileSync(0,'utf8')));"
    for path, helper in sorted(targets.items()):
        require(path in files, 'native_activity_file_missing')
        data, mode = files[path]
        require(isinstance(data, bytes) and 0 < len(data) <= 12 * 1024 * 1024, 'native_activity_file_invalid')
        try:
            output = subprocess.run([str(node), '-e', runner, str((folder / helper).resolve())],
                                    input=data, capture_output=True, timeout=30)
            require(output.returncode == 0 and 0 < len(output.stdout) <= 16 * 1024 * 1024,
                    'native_activity_patch_failed')
            syntax = subprocess.run([str(node), '--check', '--input-type=module'],
                                    input=output.stdout, capture_output=True, timeout=30)
            require(syntax.returncode == 0, 'native_activity_syntax')
        except (OSError, subprocess.TimeoutExpired):
            raise ReleaseError('native_activity_patch_failed') from None
        rows.append({'path': path, 'inputSha256': sha(data), 'installedSha256': sha(output.stdout)})
        result[path] = (output.stdout, mode)
    receipt = {'schemaVersion': 1, 'helpers': helpers, 'files': rows}
    require(expected is None or receipt == expected, 'native_activity_receipt_mismatch')
    return result, receipt
