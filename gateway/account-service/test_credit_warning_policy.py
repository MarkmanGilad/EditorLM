from copy import deepcopy
import unittest
from unittest.mock import Mock

from account_gateway import AccountFault
from credit_warning_policy import CreditWarningPolicy,definition

USER='bc000000-0000-4000-8000-000000000001'


def initial():
    return dict(revision=1,definition=dict(monthly_percent=80,remaining_minutes=120,inactive_minutes=60),
                effective_at='2026-10-11T00:00:00Z',changed_by=None,reason='Opening thresholds')


class CreditWarningPolicyTests(unittest.TestCase):
    def test_all_thresholds_are_required_and_only_exact_positive_integers_are_accepted(self):
        original=initial()['definition']
        self.assertEqual(definition(original),original)
        self.assertEqual(definition(dict(monthly_percent=100,remaining_minutes=1,inactive_minutes=35791394))['monthly_percent'],100)
        for key in original:
            for invalid in (True,0,-1,1.0,'1',None,35791395):
                with self.subTest(key=key,value=invalid),self.assertRaises(AccountFault):definition(original|{key:invalid})
        with self.assertRaises(AccountFault):definition(original|dict(monthly_percent=101))
        with self.assertRaises(AccountFault):definition(original|dict(extra=1))
        with self.assertRaises(AccountFault):definition({k:v for k,v in original.items() if k!='remaining_minutes'})

    def test_history_must_match_current_with_contiguous_prospective_revisions(self):
        first=initial();second=first|dict(revision=2,changed_by=USER,effective_at='2026-10-11T01:00:00Z',
            definition=dict(monthly_percent=75,remaining_minutes=90,inactive_minutes=45),reason='Changed thresholds')
        gateway=Mock();policy=CreditWarningPolicy(gateway)
        gateway._rpc.return_value=dict(current=second,history=[second,first])
        read=policy.get('token');read['current']['definition']['monthly_percent']=99
        self.assertEqual(second['definition']['monthly_percent'],75)
        for value in (dict(current=first,history=[second,first]),dict(current=second,history=[first,second]),
                      dict(current=second,history=[second,first|dict(effective_at=second['effective_at'])]),
                      dict(current=second,history=[])):
            gateway._rpc.return_value=value
            with self.assertRaises(AccountFault):policy.get('token')

    def test_committed_reply_must_bind_revision_definition_and_reason_to_same_action(self):
        gateway=Mock();policy=CreditWarningPolicy(gateway)
        fields=dict(monthly_percent=65,remaining_minutes=45,inactive_minutes=30)
        result=initial()|dict(revision=2,changed_by=USER,definition=fields,reason='Chosen thresholds')
        gateway._rpc.return_value=result
        self.assertEqual(policy.put('token',1,fields,USER,' Chosen thresholds '),result)
        gateway._rpc.assert_called_once_with('admin_put_editorlm_credit_warning_policy','token',
            dict(p_expected_revision=1,p_definition=fields,p_action_id=USER,p_reason='Chosen thresholds'))
        for change in (dict(revision=3),dict(changed_by=None),dict(reason='Different'),dict(definition=fields|dict(monthly_percent=64))):
            gateway._rpc.return_value=result|change
            with self.assertRaises(AccountFault):policy.put('token',1,fields,USER,'Chosen thresholds')

    def test_invalid_input_never_reaches_the_gateway(self):
        gateway=Mock();policy=CreditWarningPolicy(gateway);fields=initial()['definition']
        for revision,reason in ((True,'Chosen'),(0,'Chosen'),(2147483647,'Chosen'),(1,''),(1,' '*10)):
            with self.assertRaises(AccountFault):policy.put('token',revision,fields,USER,reason)
        gateway._rpc.assert_not_called()


if __name__=='__main__':unittest.main()
