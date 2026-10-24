import base64
import hashlib
import json
from pathlib import Path
import re
import unittest
import zlib

from workspace_bootstrap_browser import HELPERS, script
from workspace_billing_package import sources


class BootstrapBrowserTests(unittest.TestCase):
    def test_delivery_contains_every_relative_dependency_and_verified_source(self):
        command = script()
        code = command.split("<<'EDITORLM_BOOTSTRAP_BROWSER'\n", 1)[1].rsplit('\nEDITORLM_BOOTSTRAP_BROWSER', 1)[0]
        compile(code, 'bootstrap-browser', 'exec')
        encoded = re.search(r"payload=json.loads\(base64.b64decode\('([^']+)'\)\)", code)[1]
        value = json.loads(base64.b64decode(encoded))
        raw = zlib.decompress(base64.b64decode(value['installer']['data']))
        self.assertEqual(hashlib.sha256(raw).hexdigest(), value['installer']['sha256'])
        files = json.loads(raw)
        self.assertEqual(set(files), set(HELPERS))
        for name, source in files.items():
            self.assertEqual(hashlib.sha256(source.encode()).hexdigest(), value['hashes'][name])
            for dependency in re.findall(r"require\(['\"]\./([^'\"]+)['\"]\)", source):
                self.assertIn(dependency, files, (name, dependency))
        self.assertIn("'--install','/opt/editorlm'", code)
        self.assertIn("'--verify','/opt/editorlm'", code)
        self.assertLess(len(command.encode()), 131072)

    def test_flat_controller_package_includes_transport_and_all_browser_dependencies(self):
        files = sources(Path(__file__).parent)
        self.assertIn('workspace_bootstrap_browser.py', files)
        for name in HELPERS:
            self.assertIn(name, files)


if __name__ == '__main__':
    unittest.main()
