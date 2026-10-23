"""A guest reply cannot substitute another slot, machine or earlier challenge."""
import json
from types import SimpleNamespace
from unittest.mock import Mock
import unittest

import test_workspace_warm_pool_contract as fixture
from test_workspace_warm_pool_contract import SLOT
from workspace_target import target
from workspace_warm_pool_guest import GuestReadiness, readiness_receipt, readiness_script, PREFIX


class WarmGuestTests(unittest.TestCase):
    def setUp(self):
        fixture.WarmContractTests.setUp(self)
        self.challenge = 'a'*64
        self.value = dict(schemaVersion=1, slotId=SLOT, azureVmId=SLOT, challenge=self.challenge, state='fenced-ready')
        self.azure = SimpleNamespace(scope=target(self.config).scope, command=Mock(return_value=PREFIX+json.dumps(self.value)))
        self.guest = GuestReadiness(self.config, self.azure)

    def test_one_current_receipt_is_bound_to_the_named_anonymous_vm(self):
        self.assertEqual(self.guest(self.intent,SLOT,self.challenge),self.value)
        args=self.azure.command.call_args.args
        self.assertEqual(args[0],self.intent['vmName'])
        compile(args[1].split("<<'EDITORLM_WARM_PROBE'\n",1)[1].rsplit('EDITORLM_WARM_PROBE',1)[0],'<guest>','exec')

    def test_foreign_stale_duplicate_and_failed_guest_responses_never_grant_ready(self):
        for changes in ({'slotId':self.config['billingControllerId']},{'azureVmId':self.config['billingControllerId']},
                        {'challenge':'b'*64},{'state':'running'},{'schemaVersion':True},{'extra':'ignored'}):
            with self.subTest(changes=changes):
                self.azure.command.return_value=PREFIX+json.dumps(self.value|changes)
                self.assertIsNone(self.guest(self.intent,SLOT,self.challenge))
        good=PREFIX+json.dumps(self.value)
        for result in ('Enable succeeded',good+'\n'+good,PREFIX+'{"state":"unknown","state":"fenced-ready"}',good+'x'):
            self.azure.command.return_value=result
            self.assertIsNone(self.guest(self.intent,SLOT,self.challenge))
        self.azure.command.side_effect=TimeoutError('guest did not finish')
        self.assertIsNone(self.guest(self.intent,SLOT,self.challenge))

    def test_old_target_or_modified_intent_cannot_dispatch(self):
        with self.assertRaises(ValueError):GuestReadiness(self.config|{'deploymentTarget':'production'},self.azure)
        for intent in (self.intent|{'vmName':'existing-user-vm'},self.intent|{'slotId':self.config['billingControllerId']}):
            with self.assertRaises(ValueError):self.guest(intent,SLOT,self.challenge)
        with self.assertRaises(ValueError):readiness_script(self.config,self.intent,SLOT,'invalid')
        self.azure.command.assert_not_called()


if __name__=='__main__':unittest.main()
