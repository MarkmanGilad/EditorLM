"""Extract the same explicitly verified extension input on both desktop hosts."""
import hashlib
import json
from pathlib import Path,PurePosixPath
import re
import stat
import zipfile


NATIVE_TEST_FILES = frozenset({"mac-hidden-test.request", "native-update-probe.cjs"})


def is_test_only_member(name):
    """Match native-only filenames anywhere, but test trees only at the package root."""
    path = PurePosixPath(name.replace("\\", "/").casefold())
    relative = path.as_posix().removeprefix("extension/")
    return path.name in NATIVE_TEST_FILES or relative.startswith(
        ("desktop/test/", "test/", "out/test/", "test-reports/"))


def extract(file,sha256,destination,version):
    file,destination=Path(file),Path(destination)
    if (not re.fullmatch('[a-f0-9]{64}',sha256 or '') or file.is_symlink() or not file.is_file()
            or destination.exists() or destination.is_symlink()):
        raise ValueError('shared_vsix_input_invalid')
    with file.open('rb') as stream:
        if hashlib.file_digest(stream,'sha256').hexdigest()!=sha256:
            raise ValueError('shared_vsix_hash_mismatch')
    with zipfile.ZipFile(file) as archive:
        if any(is_test_only_member(name) for name in archive.namelist()):
            raise ValueError("shared_vsix_test_members")
        rows=[row for row in archive.infolist() if not row.is_dir() and row.filename.startswith('extension/')]
        names=[row.filename for row in rows]
        if (len(set(names))!=len(names) or not rows or sum(row.file_size for row in rows)>512*1024*1024
                or any('\\' in name or '..' in PurePosixPath(name).parts or PurePosixPath(name).is_absolute() for name in names)
                or any(stat.S_ISLNK(row.external_attr>>16) for row in rows)):
            raise ValueError('shared_vsix_members_invalid')
        manifest=json.loads(archive.read('extension/package.json'))
        if manifest.get('publisher')!='editorlm' or manifest.get('name')!='editorlm' or manifest.get('version')!=version:
            raise ValueError('shared_vsix_version_mismatch')
        destination.mkdir()
        for row in rows:
            path=destination/row.filename[len('extension/'):]
            if not path.resolve().is_relative_to(destination.resolve()):raise ValueError('shared_vsix_members_invalid')
            path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(archive.read(row))
    return dict(schemaVersion=1,version=version,vsixSha256=sha256,vsixBytes=file.stat().st_size,files=len(rows))
