from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from credit_closure_flow import CreditClosureFlow
from test_account_deployment import TARGET
from test_auth import MemoryStore


class AutomaticClosureTests(unittest.TestCase):
    def setUp(self):
        self.store = MemoryStore(lambda:1000, ledger_unit="microcredits")
        self.flow = CreditClosureFlow(SimpleNamespace(store=self.store,clock=lambda:1000),
            SimpleNamespace(deployment=TARGET,ledger_unit='microcredits'))
        self.context = SimpleNamespace(user_id=str(uuid4()),access_token='synthetic-owner')
        self.workspace,self.action,self.inventory = (str(uuid4()) for _ in range(3))
        self.command = {'p_action_id':self.action}
        self.saved = dict(account_id=self.context.user_id,phase='sending',command=self.command,
            snapshot={'manifest':{'workspace_id':self.workspace,'resources':[{'id':self.workspace,'kind':'workspace'}]}})
        self.result = dict(state='closing',action_id=self.action,inventory_id=self.inventory,blockers=['resource_confirmation_pending'])
        self.flow.gateway = Mock()
        self.flow.gateway.request.return_value = self.flow.gateway.preview.return_value = self.result
        self.flow.gateway.finish.return_value = {'state':'closed'}
        self.save()

    def save(self):
        with self.store.transaction() as tx: self.flow.save(tx,self.context,self.saved)

    def test_confirmed_coder_only_closure_advances_without_a_second_confirmation(self):
        with patch('credit_closure_flow.execute_closure_step',return_value={'recorded':True}) as executor:
            self.assertEqual(self.flow.execute(self.context,self.command),{'phase':'result','result':{'state':'closed'}})
        executor.assert_called_once_with('synthetic-owner',self.context.user_id,self.inventory,self.action,deployment=TARGET)

    def test_pending_delete_is_automatically_observed_but_real_blocker_stops_progress(self):
        with patch('credit_closure_flow.execute_closure_step',return_value={'state':'pending'}) as executor:
            view = self.flow.execute(self.context,self.command)
            self.assertTrue(view['automatic']); self.assertEqual(view['execution'],'pending')
            self.result['blockers'].append('legal_hold')
            blocked = self.flow.execute(self.context,self.command)
            self.assertNotIn('automatic',blocked); self.assertEqual(executor.call_count,1)
        self.flow.gateway.finish.assert_not_called()

    def test_browser_cannot_enable_automatic_cloud_resource_deletion_or_unconfirmed_scope(self):
        with patch('credit_closure_flow.execute_closure_step') as executor:
            self.saved['snapshot']['manifest']['resources'].append({'id':'synthetic-disk','kind':'documents_disk'})
            self.save(); self.flow.execute(self.context,self.command)
            executor.assert_not_called()
            self.saved['snapshot']['manifest']['resources'].pop(); self.saved['phase']='review'; self.save()
            self.flow.execute(self.context,self.command); executor.assert_not_called()


if __name__=='__main__': unittest.main()
