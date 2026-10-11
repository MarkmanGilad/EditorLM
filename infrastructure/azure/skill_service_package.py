"""Reproducible skill-service Docker build context; never build or deploy an image."""
import argparse
import ast
import gzip
import hashlib
import io
import json
from pathlib import Path
import shlex
import sys
import tarfile

FILES=('Dockerfile','requirements.txt','app.py','agent_hosts.py','skill_store.py','schedule_store.py','managed_usage.py',
       'manifest.json','PROTECTION.md','capability_store.py','capability_routes.py','capability_resolution.py','capability_assets.py')
DIRECTORIES=('workflow','shared-references','skills','law','capability-releases')
EXTERNAL={'fastapi','httpx','uvicorn','tiktoken','pydantic','starlette'}
MAX_BYTES=128*1024*1024


def sources(root):
    folder=Path(root)/'gateway/skill-service'
    if folder.is_symlink() or not folder.resolve().is_relative_to(Path(root).resolve()):raise ValueError('skill_package_source_linked')
    files={};total=0
    for name in (*FILES,*DIRECTORIES):
        path=folder/name
        if path.is_symlink() or not path.exists():raise ValueError('skill_package_source_missing_or_linked')
        paths=sorted(path.rglob('*')) if name in DIRECTORIES else [path]
        for item in paths:
            relative=item.relative_to(folder)
            if item.is_symlink():raise ValueError('skill_package_source_linked')
            if item.is_dir():continue
            if not item.is_file() or any(p.startswith('.') or p=='__pycache__' or p.startswith('test_') for p in relative.parts):
                raise ValueError('skill_package_unexpected_asset')
            total+=item.stat().st_size
            if total>MAX_BYTES:raise ValueError('skill_package_too_large')
            # Release signatures cover exact bytes. Do not normalize signed
            # manifests, bundles or managed source documents during delivery.
            files[relative.as_posix()]=item.read_bytes()
    copies=[]
    for line in files['Dockerfile'].decode('utf8').splitlines():
        if line.upper().startswith('COPY '):
            parts=shlex.split(line)
            if len(parts)<3 or any(p.startswith('--') for p in parts):raise ValueError('skill_package_copy_invalid')
            copies.extend(parts[1:-1])
    if set(copies)!=(set(FILES)-{'Dockerfile'}|set(DIRECTORIES)) or len(copies)!=len(set(copies)):
        raise ValueError('skill_package_docker_sources_mismatch')
    for name in FILES:
        if not name.endswith('.py'):continue
        for node in ast.walk(ast.parse(files[name],filename=name)):
            modules=[a.name for a in node.names] if isinstance(node,ast.Import) else (
                [node.module] if isinstance(node,ast.ImportFrom) and node.module else [])
            for module in modules:
                base=module.split('.')[0]
                if base+'.py' not in files and base not in sys.stdlib_module_names and base not in EXTERNAL:
                    raise ValueError('skill_package_dependency_missing:'+base)
    receipt=dict(schemaVersion=1,kind='editorlm-skill-service-source',deployment='credits-new-azure',imageBuilt=False,
        files={name:dict(bytes=len(data),sha256=hashlib.sha256(data).hexdigest()) for name,data in sorted(files.items())})
    files['source-receipt.json']=json.dumps(receipt,sort_keys=True,separators=(',',':')).encode()
    return files


def build(root,output):
    files=sources(root);output=Path(output)
    with output.open('xb') as stream:
        with gzip.GzipFile(filename='',mode='wb',fileobj=stream,mtime=0) as zipped:
            with tarfile.open(fileobj=zipped,mode='w') as archive:
                for name,data in sorted(files.items()):
                    item=tarfile.TarInfo(name);item.size=len(data);item.mode=0o644
                    archive.addfile(item,io.BytesIO(data))
    return check(root,output)


def check(root,output):
    output=Path(output)
    if output.is_symlink() or not output.is_file() or output.stat().st_size>MAX_BYTES:raise ValueError('skill_package_archive_invalid')
    expected=sources(root)
    with tarfile.open(output,'r:gz') as archive:
        members=archive.getmembers()
        if len(members)!=len(expected) or {m.name for m in members}!=set(expected):raise ValueError('skill_package_contents_mismatch')
        for member in members:
            if not member.isfile() or member.mode!=0o644 or member.size!=len(expected[member.name]):raise ValueError('skill_package_member_invalid')
            if archive.extractfile(member).read()!=expected[member.name]:raise ValueError('skill_package_source_mismatch')
    return dict(file=str(output),bytes=output.stat().st_size,sha256=hashlib.sha256(output.read_bytes()).hexdigest(),files=len(expected),imageBuilt=False)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--check',action='store_true')
    args=parser.parse_args();root=Path(__file__).resolve().parents[2]
    print(json.dumps((check if args.check else build)(root,args.output)))


if __name__=='__main__':main()
