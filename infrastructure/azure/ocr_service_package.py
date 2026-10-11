"""Exact credit OCR source/runtime package; no installation or provider calls."""
import argparse
import ast
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

FILES = ('app.py','azure.py','billing.py','service.py','journal_lock.py','operator_actions.py',
    'operator_http.py','provider_accounting.py','reconciliation.py','runtime.py',
    'requirements.txt','gunicorn.conf.py','editorlm-ocr-credits.service','runtime.json.example','nginx.conf.example','README.md')
MAX_BYTES = 4*1024*1024


def sources(root):
    root = Path(root).resolve(); folder = root/'gateway/ocr-service'
    files = {}
    for name in FILES:
        path = folder/name
        if (not path.is_file() or any(p.is_symlink() for p in (path,*path.parents) if p!=root)
                or not path.resolve().is_relative_to(folder.resolve())): raise ValueError('ocr_package_source_invalid')
        raw = path.read_bytes().replace(b'\r\n',b'\n')
        if not 0<len(raw)<=MAX_BYTES: raise ValueError('ocr_package_source_size')
        files[name] = raw
    for name,data in files.items():
        if not name.endswith('.py'): continue
        for node in ast.walk(ast.parse(data,filename=name)):
            if isinstance(node,ast.ImportFrom) and node.level: raise ValueError('ocr_package_relative_import')
            modules = [v.name for v in node.names] if isinstance(node,ast.Import) else (
                [node.module] if isinstance(node,ast.ImportFrom) and node.module else [])
            for module in modules:
                base = module.split('.')[0]
                if base+'.py' not in files and base not in sys.stdlib_module_names and base not in {'PIL','pypdf'}:
                    raise ValueError('ocr_package_dependency_missing:'+base)
    receipt = dict(schemaVersion=1,kind='editorlm-credit-ocr-source',deployed=False,entrypoint='runtime:configured_application()',
        files={name:dict(bytes=len(data),sha256=hashlib.sha256(data).hexdigest()) for name,data in sorted(files.items())})
    files['source-receipt.json'] = json.dumps(receipt,sort_keys=True,separators=(',',':')).encode()
    return files


def check(root,output):
    output = Path(output)
    if output.is_symlink() or not output.is_file() or not 0<output.stat().st_size<=MAX_BYTES: raise ValueError('ocr_package_archive_invalid')
    expected = sources(root)
    with tarfile.open(output,'r:gz') as archive:
        members = archive.getmembers()
        if len(members)!=len(expected) or {m.name for m in members}!=set(expected): raise ValueError('ocr_package_contents_invalid')
        for member in members:
            if (not member.isfile() or member.mode!=0o644 or member.size!=len(expected[member.name])
                    or archive.extractfile(member).read()!=expected[member.name]): raise ValueError('ocr_package_source_mismatch')
    return dict(file=str(output),bytes=output.stat().st_size,sha256=hashlib.sha256(output.read_bytes()).hexdigest(),files=len(expected),deployed=False)


def build(root,output):
    files = sources(root)
    with Path(output).open('xb') as stream:
        with gzip.GzipFile(filename='',mode='wb',fileobj=stream,mtime=0) as zipped:
            with tarfile.open(fileobj=zipped,mode='w') as archive:
                for name,data in sorted(files.items()):
                    entry = tarfile.TarInfo(name); entry.size,entry.mode = len(data),0o644
                    archive.addfile(entry,io.BytesIO(data))
    return check(root,output)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',required=True,type=Path); parser.add_argument('--check',action='store_true')
    args=parser.parse_args()
    print(json.dumps((check if args.check else build)(Path(__file__).resolve().parents[2],args.output)))
