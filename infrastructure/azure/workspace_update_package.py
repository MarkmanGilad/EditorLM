"""Reproducible background-preparation worker; never enroll, upload or activate."""
import argparse
import base64
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
import zlib

from workspace_installer_delivery import bundle


def sources(folder):
    folder = Path(folder)
    package, hashes = bundle(folder, ['cloud_release_scheduler.py', 'cloud-release-signature.cjs', 'profile.py', 'install-cloud-codex-update.py'])
    values = json.loads(zlib.decompress(base64.b64decode(package['data'])))
    files = {name: value.encode() for name, value in values.items()}
    for name, data in files.items():
        if hashlib.sha256(data).hexdigest() != hashes[name]:
            raise ValueError('preparation_package_hash_invalid')
    for name in ('editorlm-release-prepare.service', 'editorlm-release-prepare.timer'):
        path = folder / 'updates' / name
        if not path.is_file() or path.is_symlink():
            raise ValueError('preparation_unit_invalid')
        files['units/' + name] = path.read_bytes().replace(b'\r\n', b'\n')
    return files


def build(folder, output):
    files = sources(folder)
    receipt = {'schemaVersion': 1, 'target': 'dedicated-test', 'purpose': 'signed-release-preparation',
               'files': {name: {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
                         for name, data in sorted(files.items())}}
    files['source-receipt.json'] = (json.dumps(receipt, sort_keys=True, indent=2) + '\n').encode()
    output = Path(output)
    with output.open('xb') as stream:
        try:
            with gzip.GzipFile(filename='', mode='wb', fileobj=stream, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w') as archive:
                    for name, data in sorted(files.items()):
                        item = tarfile.TarInfo(name)
                        item.size, item.mode = len(data), 0o644
                        archive.addfile(item, io.BytesIO(data))
        except BaseException:
            stream.close()
            output.unlink()
            raise
    return {'file': str(output), 'sha256': hashlib.sha256(output.read_bytes()).hexdigest(),
            'bytes': output.stat().st_size, 'files': len(files)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(build(Path(__file__).parent, args.output)))


if __name__ == '__main__':
    main()
