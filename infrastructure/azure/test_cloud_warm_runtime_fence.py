"""Exercise the rendered guest fence on a private native root filesystem."""
import ast
import os
from pathlib import Path
import stat
import tempfile
from types import SimpleNamespace
import unittest

import test_workspace_warm_pool_guest_assignment as guest_fixture


@unittest.skipUnless(os.name=='posix' and getattr(os,'geteuid',lambda:1)()==0,'native root fixture')
class RuntimeFenceTests(unittest.TestCase):
    def setUp(self):
        fixture=guest_fixture.GuestAssignmentTests('runTest');fixture.setUp();self.addCleanup(fixture.doCleanups)
        source,_=fixture.source()
        self.temp=tempfile.TemporaryDirectory(prefix='editorlm-fence-test-',dir='/run');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);(self.root/'run').mkdir()
        self.runtime=self.root/'run/editorlm-admission'
        for service in ('editorlm-editor','editorlm-agent'):
            folder=self.root/'etc/systemd/system'/f'{service}.service.d';folder.mkdir(parents=True)
            (folder/'billing-admission.conf').write_bytes(b'[Unit]\nConditionPathExists=/run/editorlm-admission/permit\n')
        self.state='ActiveState=inactive\nSubState=dead\nMainPID=0\n'
        tree=ast.parse(source)
        nodes=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in ('protected','fenced')]
        class Paths(ast.NodeTransformer):
            def visit_Constant(inner,node):
                if isinstance(node.value,str) and node.value.startswith(('/run','/etc')):
                    return ast.copy_location(ast.Constant(str(self.root)+node.value),node)
                return node
        tree=ast.fix_missing_locations(Paths().visit(ast.Module(body=nodes,type_ignores=[])))
        scope=dict(pathlib=__import__('pathlib'),os=os,stat=stat,
                   subprocess=SimpleNamespace(check_output=lambda *a,**k:self.state))
        exec(compile(tree,'rendered-runtime-fence','exec'),scope)
        self.fenced=scope['fenced']

    def test_restart_recreates_only_empty_private_directory_and_is_idempotent(self):
        self.assertFalse(self.runtime.exists());self.fenced();self.fenced()
        self.assertEqual(stat.S_IMODE(self.runtime.stat().st_mode),0o700)
        self.assertEqual(list(self.runtime.iterdir()),[])

    def test_live_service_or_existing_admission_prevents_repair(self):
        self.state='ActiveState=active\nSubState=running\nMainPID=41\n'
        with self.assertRaises(AssertionError):self.fenced()
        self.assertFalse(self.runtime.exists())
        self.state='ActiveState=inactive\nSubState=dead\nMainPID=0\n'
        self.runtime.mkdir(mode=0o700);(self.runtime/'permit').write_text('existing')
        with self.assertRaises(AssertionError):self.fenced()
        self.assertEqual((self.runtime/'permit').read_text(),'existing')

    def test_symlink_or_nonprivate_directory_is_rejected_without_chmod(self):
        target=self.root/'target';target.mkdir(mode=0o700);self.runtime.symlink_to(target)
        with self.assertRaises(AssertionError):self.fenced()
        self.assertEqual(list(target.iterdir()),[]);self.runtime.unlink()
        self.runtime.mkdir(mode=0o755)
        with self.assertRaises(AssertionError):self.fenced()
        self.assertEqual(stat.S_IMODE(self.runtime.stat().st_mode),0o755)
