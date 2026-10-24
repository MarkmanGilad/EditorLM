"""Bounded installer transport and real Linux root-private extraction checks."""
import base64
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zlib
from workspace_installer_delivery import bundle, GUEST


class BundleTests(unittest.TestCase):
    def test_diagnostics_never_emit_exception_messages_or_unknown_codes(self):
        from workspace_installer_delivery import diagnostic
        sources={'entry.py':"require(False, 'known_failure')"}
        result=diagnostic(ValueError('private-token-DO-NOT-PRINT'),sources)
        self.assertIsNone(result['code']);self.assertNotIn('private-token',json.dumps(result))
        self.assertEqual(diagnostic(ValueError('known_failure'),sources)['code'],'known_failure')

    def test_dependencies_and_profile_are_normalized_and_bound(self):
        with tempfile.TemporaryDirectory() as temporary:
            p=Path(temporary)
            (p/'entry.py').write_bytes(b'import dependency\r\nVALUE=dependency.VALUE\r\n')
            (p/'dependency.py').write_text('VALUE=42\n')
            (p/'workspace-profile.py').write_text('PASS=True\n')
            value,hashes=bundle(p,['entry.py','profile.py'])
            raw=zlib.decompress(base64.b64decode(value['data']))
            self.assertEqual(value['sha256'],hashlib.sha256(raw).hexdigest())
            self.assertEqual(value['bytes'],len(raw))
            sources=json.loads(raw)
            self.assertEqual(set(sources),{'entry.py','dependency.py','profile.py'})
            for name,source in sources.items():
                self.assertNotIn('\r',source)
                self.assertEqual(hashes[name],hashlib.sha256(source.encode()).hexdigest())

    def test_paths_and_test_modules_are_rejected_before_reading(self):
        for name in ('../escape.py','/root/private.py','test_secret.py','entry.txt'):
            with self.subTest(name=name),self.assertRaises(ValueError):bundle(Path('.'),[name])

    def test_native_helpers_survive_flat_controller_packaging_and_private_transport(self):
        from cloud_release_contract import ACTIVITY_HELPERS
        from workspace_billing_package import sources
        names = sorted(set().union(*ACTIVITY_HELPERS.values()))
        original = Path(__file__).parent
        first, hashes = bundle(original, names)
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            packaged = sources(original)
            for name in names: (folder / name).write_bytes(packaged[name])
            transported, actual = bundle(folder, names)
            self.assertEqual((transported, actual), (first, hashes))
            decoded = json.loads(zlib.decompress(base64.b64decode(transported['data'])))
            self.assertNotIn("require('../../src/", decoded['cloud-funding-admission.cjs'])
            self.assertIn('function', decoded['cloud-funding-admission.cjs'])


@unittest.skipUnless(os.name=='posix' and hasattr(os,'geteuid') and os.geteuid()==0,'real Linux root extraction')
class NativeDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.fixture=tempfile.TemporaryDirectory()
        self.addCleanup(self.fixture.cleanup)
        p=Path(self.fixture.name)
        (p/'entry.py').write_text('from dependency import VALUE\nprint("INSTALLER_MODULE_LOADED")\n')
        (p/'dependency.py').write_text('VALUE=42\n')
        value,hashes=bundle(p,['entry.py'])
        self.payload={'installer':value,'hashes':hashes}

    def invoke(self,payload):
        source='import base64,hashlib,json,os,pathlib,sys\npayload='+repr(payload)+'\n'+GUEST.replace('__EXECUTE__',
            'from entry import VALUE\n print("INSTALLER_PROOF="+json.dumps({"value":VALUE,"root":str(root),"mode":root.stat().st_mode&0o777,"files":[p.stat().st_mode&0o777 for p in root.glob("*.py")]}))')
        return subprocess.run([sys.executable,'-I','-B','-c',source],capture_output=True,text=True,timeout=20)

    def test_exact_bundle_loads_privately_and_is_removed_afterward(self):
        result=self.invoke(self.payload)
        self.assertEqual(result.returncode,0,result.stderr)
        line=next(line for line in result.stdout.splitlines() if line.startswith('INSTALLER_PROOF='))
        proof=json.loads(line.split('=',1)[1])
        self.assertEqual(proof['value'],42);self.assertEqual(proof['mode'],0o700)
        self.assertEqual(proof['files'],[0o600,0o600])
        self.assertFalse(Path(proof['root']).exists())

    def test_corrupt_bundle_or_file_hash_cannot_execute(self):
        for kind in ('bundle','file','size','extra-compressed-data'):
            with self.subTest(kind=kind):
                value=deepcopy(self.payload)
                if kind=='bundle':value['installer']['sha256']='0'*64
                if kind=='file':value['hashes']['entry.py']='0'*64
                if kind=='size':value['installer']['bytes']+=1
                if kind=='extra-compressed-data':value['installer']['data']=base64.b64encode(base64.b64decode(value['installer']['data'])+b'extra').decode()
                result=self.invoke(value)
                self.assertNotEqual(result.returncode,0)
                self.assertNotIn('INSTALLER_MODULE_LOADED',result.stdout)

    def test_validly_hashed_unsafe_names_still_cannot_escape(self):
        value=deepcopy(self.payload)
        sources={'../escape.py':'print("INSTALLER_MODULE_LOADED")'}
        raw=json.dumps(sources).encode()
        value['installer']={'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw),'data':base64.b64encode(zlib.compress(raw)).decode()}
        value['hashes']={name:hashlib.sha256(source.encode()).hexdigest() for name,source in sources.items()}
        result=self.invoke(value)
        self.assertNotEqual(result.returncode,0);self.assertNotIn('INSTALLER_MODULE_LOADED',result.stdout)

    def test_decompression_overflow_cannot_execute(self):
        value=deepcopy(self.payload);raw=b' '*(2097152+1)
        value['installer'].update(bytes=2097152,data=base64.b64encode(zlib.compress(raw)).decode())
        result=self.invoke(value)
        self.assertNotEqual(result.returncode,0);self.assertNotIn('INSTALLER_MODULE_LOADED',result.stdout)


if __name__=='__main__':unittest.main()
