import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import unittest
from uuid import uuid4

from workspace_billing_funding import digest
from workspace_filesystem_growth import GIB
from workspace_filesystem_growth_control import delivery_result, delivery_script, growth_request
from workspace_target import TARGETS


class FilesystemGrowthControlTests(unittest.TestCase):
    def setUp(self):
        owner,workspace,instance,disk,fs,operation=[str(uuid4()) for _ in range(6)]
        self.record=dict(userId=owner,workspaceId=workspace,generation=2,diskContract=1,diskUniqueId=disk,filesystemUuid=fs,
            diskId=TARGETS['dedicated-test'].scope+'/providers/Microsoft.Compute/disks/editorlm-ws-'+workspace[:8]+'-data',
            billingCompute=dict(instanceId=instance,azureDiskUniqueId=disk,diskGiB=48))
        self.value=growth_request(self.record,operation)
        self.receipt=dict(schemaVersion=1,operationId=operation,requestHash=digest(self.value),filesystemUuid=fs,
            deviceBytes=str(48*GIB),filesystemBytes=str(48*GIB),blockSize=4096,blockCount=str(48*GIB//4096))

    def test_only_the_pinned_disk_and_current_incarnation_construct_a_request(self):
        self.assertEqual(self.value['targetGiB'],48)
        self.assertEqual(self.value['diskBinding']['filesystemUuid'],self.record['filesystemUuid'])
        for change in ({'diskContract':True},{'diskId':self.record['diskId']+'-other'},
                       {'generation':0},{'diskUniqueId':str(uuid4())}):
            with self.assertRaises(ValueError):growth_request(self.record|change,self.value['operationId'])

    def test_delivery_pins_the_installed_modules_and_contains_no_download_or_format_path(self):
        script=delivery_script(self.value)
        encoded=re.search(r"base64.b64decode\('([A-Za-z0-9+/=]+)'\)",script).group(1)
        payload=json.loads(base64.b64decode(encoded))
        self.assertEqual(payload['request'],self.value)
        folder=Path(__file__).resolve().parent
        self.assertEqual(set(payload['hashes']),{'workspace_filesystem_growth.py','workspace_billing_funding.py'})
        for name,expected in payload['hashes'].items():
            self.assertEqual(expected,hashlib.sha256((folder/name).read_text(encoding='utf8').encode()).hexdigest())
        self.assertIn('/usr/bin/python3 -I -B',script)
        self.assertIn('s.st_uid==0',script)
        for forbidden in ('curl ','wget ','mkfs','pip install','sudo '):self.assertNotIn(forbidden,script)

    def test_receipt_binds_exact_request_filesystem_and_capacity_and_rejects_duplicates(self):
        def output(value):return 'EDITORLM_FILESYSTEM_GROWTH='+json.dumps(value)
        self.assertEqual(delivery_result(self.value,output(self.receipt)),self.receipt)
        for change in ({'requestHash':'0'*64},{'filesystemUuid':str(uuid4())},{'blockSize':True},
                       {'deviceBytes':48*GIB},{'filesystemBytes':str(16*GIB)},
                       {'blockCount':str(48*GIB//4096+1)},{'schemaVersion':True},{'extra':'value'}):
            with self.assertRaises(ValueError):delivery_result(self.value,output(self.receipt|change))
        for invalid in ('',output(self.receipt)+'\n'+output(self.receipt),'EDITORLM_FILESYSTEM_GROWTH={',None):
            with self.assertRaises(ValueError):delivery_result(self.value,invalid)
