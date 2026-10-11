"""Verify the actual Docker COPY boundary covers runtime Python dependencies.

No Docker daemon, image pull, package installation or deployed app is used.
"""
import ast
from pathlib import Path
import shlex
import unittest


class RuntimeImageTests(unittest.TestCase):
    def test_runtime_import_closure_is_in_the_image(self):
        root = Path(__file__).resolve().parent
        copied = set()
        for line in (root / 'Dockerfile').read_text(encoding='utf8').splitlines():
            if line.startswith('COPY '):
                parts = shlex.split(line)
                for source in parts[1:-1]:
                    if source.endswith('.py'):
                        self.assertTrue((root / source).is_file(), source)
                        copied.add(source)
        pending, visited = ['app.py'], set()
        while pending:
            name = pending.pop()
            if name in visited: continue
            visited.add(name)
            self.assertIn(name, copied, 'Runtime module omitted from Docker image: ' + name)
            for node in ast.walk(ast.parse((root / name).read_bytes())):
                modules = [v.name for v in node.names] if isinstance(node, ast.Import) else (
                    [node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
                for module in modules:
                    dependency = module.split('.')[0] + '.py'
                    if (root / dependency).is_file(): pending.append(dependency)
        self.assertIn('managed_usage.py', visited)


if __name__ == '__main__': unittest.main()
