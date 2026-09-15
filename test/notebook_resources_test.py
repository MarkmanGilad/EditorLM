"""Large base64 notebook acceptance, measured in a fresh extraction process."""
import base64
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image


class NotebookResourcesTests(unittest.TestCase):
    def test_fifty_megabyte_notebook_is_not_rejected_as_raw_json(self):
        with tempfile.TemporaryDirectory(prefix='editorlm-notebook-resource-') as directory:
            output = io.BytesIO()
            with Image.new('RGB', (6200, 1100), 'white') as image:
                image.save(output, 'PNG', compress_level=0)
            encoded = base64.b64encode(output.getvalue()).decode('ascii')
            notebook = {'nbformat': 4, 'cells': [{'cell_type': 'code', 'source': 'stored_only()', 'outputs': [
                {'output_type': 'display_data', 'data': {'image/png': encoded}},
                {'output_type': 'display_data', 'data': {'image/png': encoded}},
            ]}]}
            source = Path(directory)/'large.ipynb'
            source.write_text(json.dumps(notebook), encoding='utf-8')
            self.assertGreater(source.stat().st_size, 50000000)
            script = r'''
import ctypes, json, os, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[2])
from notebook_source import extract_notebook
start=time.monotonic()
text, mapping, assets=extract_notebook(Path(sys.argv[1]))
if os.name == 'nt':
    from ctypes import wintypes
    class Memory(ctypes.Structure):
        _fields_=[('cb',wintypes.DWORD),('faults',wintypes.DWORD)]+[(n,ctypes.c_size_t) for n in ('peak','working','peak_pool','pool','peak_nonpaged','nonpaged','pagefile','peak_pagefile')]
    memory=Memory(); memory.cb=ctypes.sizeof(memory)
    api=ctypes.WinDLL('kernel32'); api.GetCurrentProcess.restype=wintypes.HANDLE
    psapi=ctypes.WinDLL('psapi'); psapi.GetProcessMemoryInfo.argtypes=[wintypes.HANDLE,ctypes.POINTER(Memory),wintypes.DWORD]
    assert psapi.GetProcessMemoryInfo(api.GetCurrentProcess(),ctypes.byref(memory),memory.cb)
    peak=memory.peak
else:
    import resource
    peak=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss*(1 if sys.platform=='darwin' else 1024)
print(json.dumps({'inputBytes':Path(sys.argv[1]).stat().st_size,'canonicalBytes':len(text.encode()),'assetFiles':len(assets),'occurrences':sum(len(a['occurrences']) for a in mapping['visualAssets']),'peakBytes':peak,'seconds':time.monotonic()-start}))
'''
            result = subprocess.run([sys.executable, '-B', '-c', script, str(source), str(Path(__file__).resolve().parents[1]/'resources/project-shell/tools')],
                                    check=True, capture_output=True, text=True, timeout=60)
            measured = json.loads(result.stdout)
            self.assertLess(measured['canonicalBytes'], 10000)
            self.assertEqual((measured['assetFiles'], measured['occurrences']), (1, 2))
            self.assertLess(measured['peakBytes'], 750000000)
            print(json.dumps(measured), flush=True)


if __name__ == '__main__':
    unittest.main()
