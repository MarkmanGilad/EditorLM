"""Runtime construction/rotation tests; outgoing network is prohibited."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'gateway/ocr-service'))
from runtime import configured_application


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path.home() if os.name=='posix' else None)))
        self.config = self.root/'runtime.json'
        self.token,self.key = self.root/'billing-token',self.root/'azure-key'
        self.token.write_text('a'*43); self.key.write_text('b'*32)
        self.value = dict(schemaVersion=1, deploymentId='credits-new-azure:'+'a'*20+':https://test-account.editorlm.com',
            serviceId=str(uuid4()),origin='https://test-ocr.editorlm.com',database=str(self.root/'journal.sqlite'),
            azureEndpoint='https://synthetic.cognitiveservices.azure.com',azureKeyFile=str(self.key),
            billingTokenFile=str(self.token),operatorConfirmationSeconds=300)
        self.save()
        self.enterContext(patch('http.client.HTTPSConnection.request',side_effect=AssertionError('no external network')))

    def save(self):
        self.config.write_text(json.dumps(self.value))
        for path in (self.config,self.token,self.key): path.chmod(0o600)

    def test_constructs_same_journal_with_credit_policy_and_rotates_files_without_network(self):
        app = configured_application(str(self.config))
        self.assertEqual(app.policy.service_id,self.value['serviceId']); self.assertIsNotNone(app.operator)
        self.assertEqual(app.policy.credential(),'a'*43)
        self.token.write_text('c'*43)
        self.assertEqual(app.policy.credential(),'c'*43)
        self.assertEqual(app.service.provider.credential(),{'Ocp-Apim-Subscription-Key':'b'*32})
        configured_application(str(self.config))
        before = Path(self.value['database']).read_bytes()
        self.value['serviceId'] = str(uuid4()); self.save()
        with self.assertRaisesRegex(RuntimeError,'^ocr_runtime_configuration_invalid$'):
            configured_application(str(self.config))
        self.assertEqual(Path(self.value['database']).read_bytes(),before)

    @unittest.skipUnless(os.name=='posix','POSIX permission contract')
    def test_first_start_with_permissive_umask_remains_private_and_restartable(self):
        old = os.umask(0o022)
        try:
            configured_application(str(self.config))
        finally:
            os.umask(old)
        database = Path(self.value['database'])
        self.assertEqual(database.stat().st_mode & 0o777,0o600)
        before = database.read_bytes()
        configured_application(str(self.config))
        self.assertEqual(database.read_bytes(),before)
        database.chmod(0o644)
        with self.assertRaisesRegex(RuntimeError,'^ocr_runtime_configuration_invalid$'):
            configured_application(str(self.config))
        self.assertEqual(database.stat().st_mode & 0o777,0o644)
        self.assertEqual(database.read_bytes(),before)

    def test_bad_secret_or_old_destination_never_creates_journal_or_exposes_details(self):
        for field,value in (('origin','https://cloud.editorlm.com'),('origin','https://app.editorlm.com'),
                            ('operatorConfirmationSeconds',True),('azureEndpoint','https://outside.invalid'),
                            ('deploymentId','credits-new-azure:kggaqypblwbpttlovtns:https://test-account.editorlm.com')):
            old=self.value[field]; self.value[field]=value; self.save()
            with self.assertRaisesRegex(RuntimeError,'^ocr_runtime_configuration_invalid$'): configured_application(str(self.config))
            self.assertFalse(Path(self.value['database']).exists()); self.value[field]=old
        self.save(); self.token.write_text('secret invalid token')
        with self.assertRaisesRegex(RuntimeError,'^ocr_runtime_configuration_invalid$'): configured_application(str(self.config))
        self.assertFalse(Path(self.value['database']).exists())


if __name__=='__main__': unittest.main()
