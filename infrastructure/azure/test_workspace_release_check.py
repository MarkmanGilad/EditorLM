"""Real child timeout/exit behavior and private metadata protocol boundaries."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from cloud_release_contract import ReleaseError
from workspace_release_check import _run, _encode, _decode, bounded_check, bounded_replacement, METADATA_SECONDS


class MetadataProcessTests(unittest.TestCase):
    def test_real_read_only_child_completes(self):
        command=[sys.executable,'-c','import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())']
        self.assertEqual(_run(command,b'public metadata',2),b'public metadata')

    def test_real_stalled_child_is_terminated_by_total_deadline(self):
        start=time.monotonic()
        with self.assertRaisesRegex(TimeoutError,'update_metadata_timeout'):
            _run([sys.executable,'-c','import time; time.sleep(60)'],b'',0.25)
        self.assertLess(time.monotonic()-start,2)

    def test_real_failed_child_does_not_return_output_as_authority(self):
        with self.assertRaisesRegex(ReleaseError,'update_metadata_unavailable'):
            _run([sys.executable,'-c','print("not verified"); raise SystemExit(1)'],b'',2)

    @unittest.skipUnless(os.name=='posix','Linux deployed process-group boundary')
    def test_deadline_also_stops_nested_signature_process(self):
        with tempfile.TemporaryDirectory() as directory:
            marker=Path(directory)/'descendant-finished'
            started=Path(directory)/'descendant-started'
            nested=('import time,pathlib; pathlib.Path('+repr(str(started))+').write_text("started"); '
                    'time.sleep(1); pathlib.Path('+repr(str(marker))+').write_text("escaped")')
            worker='import subprocess,sys,time; subprocess.Popen([sys.executable,"-c",'+repr(nested)+']); time.sleep(60)'
            with self.assertRaises(TimeoutError):_run([sys.executable,'-c',worker],b'',0.5)
            self.assertTrue(started.exists())
            time.sleep(1.1)
            self.assertFalse(marker.exists())

    def result(self):
        item={'configuration':{'trusted':'operator'},'manifest':b'signed manifest','keyring':b'signed keyring',
              'checked':{},'trust':{},'pointer':{}}
        return item,dict(item),{'policy':'signed'}

    def test_protocol_roundtrip_and_fixed_private_command_budget(self):
        result=self.result()
        with patch('workspace_release_check._run',return_value=_encode(result)) as run:
            self.assertEqual(bounded_check({'configuration':result[0]['configuration']}),result)
        command,payload,seconds=run.call_args.args
        self.assertEqual(command[:3],[sys.executable,'-E','-s'])
        self.assertEqual(Path(command[3]).name,'workspace_release_check.py')
        self.assertEqual(seconds,METADATA_SECONDS);self.assertEqual(seconds,15)
        self.assertEqual(json.loads(payload),{'configuration':result[0]['configuration']})

    def test_altered_configuration_and_malformed_reply_fail_closed(self):
        with patch('workspace_release_check._run',return_value=_encode(self.result())):
            with self.assertRaisesRegex(ReleaseError,'update_metadata_response_invalid'):
                bounded_check({'configuration':{'trusted':'different'}})
        for raw in (b'[]',b'null',b'[{}, {}, {}]',b'{"x": 1, "x": 2}'):
            with self.assertRaises(ReleaseError):_decode(raw)

    def test_oversized_input_starts_no_child(self):
        with patch('workspace_release_check._run') as run:
            with self.assertRaisesRegex(ReleaseError,'update_metadata_request_invalid'):
                bounded_check({'configuration':'x'*(1024*1024)})
            run.assert_not_called()

    def test_replacement_discovery_includes_channel_read_in_the_existing_deadline(self):
        selected = self.result()[0]
        result = selected, dict(selected), {'mode':'replace-compute'}
        with patch('workspace_release_check._run', return_value=_encode(result)) as run:
            self.assertEqual(bounded_replacement(selected['configuration'], {'highestSequence':1}), selected)
        _, payload, seconds = run.call_args.args
        self.assertEqual(seconds, 15)
        self.assertEqual(json.loads(payload), dict(mode='replacement',configuration=selected['configuration'],
                                                floor={'highestSequence':1},target=None))

    def test_replacement_worker_response_cannot_claim_a_rollback_grant(self):
        selected = self.result()[0]
        with patch('workspace_release_check._run', return_value=_encode((selected,dict(selected),{'mode':'rollback'}))):
            with self.assertRaises(ReleaseError): bounded_replacement(selected['configuration'], {})


if __name__=='__main__':unittest.main()
