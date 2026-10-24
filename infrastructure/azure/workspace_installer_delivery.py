"""Authenticated temporary installer delivery through the existing controller ARM command.

Pinned bootstrap assets and user files are unchanged. The normal installer and
signed software manifest retain all installation and admission checks.
"""
import ast
import base64
import hashlib
import json
from pathlib import Path
import re
import zlib
from cloud_release_contract import require

LIMIT = 2 * 1024 * 1024
NAME = re.compile(r'[A-Za-z0-9_-]+\.(?:py|cjs)')


def source_file(folder, name):
    path = Path(folder) / ('workspace-profile.py' if name == 'profile.py' else name)
    # Resolve the repository's build-time shim before transport. Packaged
    # controllers already contain the complete reader in their flat directory.
    if name == 'cloud-funding-admission.cjs':
        require(path.is_file() and not path.is_symlink(), 'installer_source_invalid')
        if "require('../../src/gateway/cloudFundingReader.js')" in path.read_text(encoding='utf-8'):
            path = Path(folder).resolve().parent.parent / 'src/gateway/cloudFundingReader.js'
    require(path.is_file() and not path.is_symlink(), 'installer_source_invalid')
    return path


def bundle(folder, names):
    folder = Path(folder)
    pending = list(names)
    sources = {}
    while pending:
        name = pending.pop()
        if name in sources: continue
        require(isinstance(name, str) and NAME.fullmatch(name) and not name.startswith('test_'),
                'installer_source_invalid')
        path = source_file(folder, name)
        require(path.is_file() and not path.is_symlink(), 'installer_source_invalid')
        value = path.read_text(encoding='utf-8')
        require(len(value.encode()) <= LIMIT, 'installer_source_invalid')
        sources[name] = value
        if name.endswith('.py'):
            # Optional operation helpers are explicitly named by the dispatcher.
            # Do not pull controller-only imports from unused recovery functions.
            for node in ast.parse(value, filename=name).body:
                modules = [item.name for item in node.names] if isinstance(node, ast.Import) else (
                    [node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
                for module in modules:
                    candidate = module.split('.')[0] + '.py'
                    if (folder / candidate).is_file(): pending.append(candidate)
    raw = json.dumps(sources, sort_keys=True, separators=(',', ':')).encode()
    require(len(raw) <= LIMIT, 'installer_bundle_too_large')
    return ({'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw),
             'data': base64.b64encode(zlib.compress(raw, 9)).decode()},
            {name: hashlib.sha256(value.encode()).hexdigest() for name, value in sources.items()})


# Both the bundle and its expected hashes are authored by the protected
# controller. No public request can supply installer source or module names.
GUEST = r"""
import re,tempfile,zlib
assert os.geteuid()==0
package=payload['installer']
assert set(package)=={'sha256','bytes','data'} and type(package['bytes']) is int and 0<package['bytes']<=2097152
compressed=base64.b64decode(package['data'],validate=True)
assert len(compressed)<=131072
inflater=zlib.decompressobj()
raw=inflater.decompress(compressed,2097153)
assert inflater.eof and not inflater.unused_data and not inflater.unconsumed_tail
assert len(raw)==package['bytes'] and hashlib.sha256(raw).hexdigest()==package['sha256']
sources=json.loads(raw)
assert isinstance(sources,dict) and sources and set(sources)==set(payload['hashes'])
for name,source in sources.items():
 assert isinstance(name,str) and re.fullmatch(r'[A-Za-z0-9_-]+\.(?:py|cjs)',name) and not name.startswith('test_')
 assert isinstance(source,str) and hashlib.sha256(source.encode()).hexdigest()==payload['hashes'][name]
for parent in (pathlib.Path('/run'),pathlib.Path('/')):
 assert not parent.is_symlink() and parent.stat().st_uid==0 and parent.stat().st_mode&0o022==0
with tempfile.TemporaryDirectory(prefix='editorlm-installer-',dir='/run') as temporary:
 root=pathlib.Path(temporary)
 assert root.stat().st_uid==0 and root.stat().st_mode&0o077==0
 for name,source in sources.items():
  p=root/name
  with p.open('xb') as stream:
   os.fchmod(stream.fileno(),0o600);stream.write(source.encode())
  assert hashlib.sha256(p.read_bytes()).hexdigest()==payload['hashes'][name]
 sys.path.insert(0,str(root))
 __EXECUTE__
"""


def diagnostic(error, sources):
    """Only literal source-defined codes and known source basenames may leave."""
    import ast
    from pathlib import Path
    import re
    import traceback
    codes=set()
    for source in sources.values():
        try:tree=ast.parse(source)
        except (SyntaxError,ValueError,TypeError):continue
        for node in ast.walk(tree):
            if (isinstance(node,ast.Call) and isinstance(node.func,ast.Name)
                    and node.func.id=='require' and len(node.args)>1
                    and isinstance(node.args[1],ast.Constant)):
                value=node.args[1].value
                if isinstance(value,str) and re.fullmatch('[a-z][a-z0-9_]{2,100}',value):codes.add(value)
    types={'ReleaseError','ValueError','AssertionError','Fault','BillingStateError','OSError',
           'FileNotFoundError','PermissionError','ModuleNotFoundError','TimeoutExpired','CalledProcessError'}
    frames=[{'file':Path(frame.filename).name,'line':frame.lineno}
            for frame in traceback.extract_tb(error.__traceback__) if Path(frame.filename).name in sources]
    return {'type':type(error).__name__ if type(error).__name__ in types else 'Error',
            'code':str(error) if str(error) in codes else None,'frames':frames[-8:]}


def failure_report():
    import inspect
    return inspect.getsource(diagnostic)+"\nprint('EDITORLM_INSTALLER_DIAGNOSTIC='+json.dumps(diagnostic(error,locals().get('sources',{})),sort_keys=True))"
