from copy import deepcopy
import unittest
from unittest.mock import Mock

import httpx
import test_credit_account as account
from account_gateway import AccountFault
from credit_usage_warnings import CreditUsageWarnings, snapshot, monthly_notices, machine_balance_notice


def evidence(used='960000000', reached=True):
    return dict(observed_at='2026-10-09T12:00:00Z',machine_balance={'status':'not_applicable'},
        policy=dict(revision=2,effective_at='2026-10-08T12:00:00Z',
                    definition=dict(monthly_percent=80,remaining_minutes=120,inactive_minutes=60)),
        monthly_periods=[dict(source_id=account.USER,period_start='2026-10-01T00:00:00Z',
            period_end='2026-11-01T00:00:00Z',granted_units='1200000000',used_units=used,threshold_reached=reached)])


class UsageWarningTests(unittest.TestCase):
    def test_machine_balance_uses_exact_unreserved_units_and_excludes_held_time(self):
        balance=dict(status='estimated',basis='registered',resource='standard',rate_revision=2,
            hourly_units='40000000',available_units='79999999',reserved_units='40000000',threshold_reached=True)
        raw=evidence()|dict(machine_balance=balance)
        value=snapshot(raw)
        self.assertIn('less than 120 additional machine minutes',machine_balance_notice(value,'en'))
        self.assertIn('Already reserved time is separate',machine_balance_notice(value,'en'))
        self.assertIn('40 credits per hour',machine_balance_notice(value,'en'))
        self.assertIn('זמן שכבר נשמר אינו כלול',machine_balance_notice(value,'he'))
        self.assertEqual(machine_balance_notice(snapshot(raw|dict(machine_balance=balance|dict(available_units='80000000',threshold_reached=False))),'en'),'')
        for change in [dict(threshold_reached=False),dict(hourly_units='0'),dict(available_units=79999999),
                       dict(available_units='-1'),dict(reserved_units='9223372036854775808'),dict(resource='<script>'),dict(basis='running')]:
            with self.subTest(change=change),self.assertRaises(AccountFault):snapshot(raw|dict(machine_balance=balance|change))
        self.assertIn('currently unavailable',machine_balance_notice(snapshot(raw|dict(machine_balance={'status':'unavailable'})),'en'))

    def test_exact_threshold_and_response_identity(self):
        gateway=Mock();gateway._rpc.return_value=evidence()
        result=CreditUsageWarnings(gateway).read('owner-token')
        gateway._rpc.assert_called_once_with('get_current_editorlm_credit_usage_warnings','owner-token',{})
        self.assertEqual(result['monthly_periods'][0]['used_units'],960000000)
        for units,reached in [('959999999',False),('960000000',True),('1200000000',True)]:
            self.assertEqual(snapshot(evidence(units,reached))['monthly_periods'][0]['threshold_reached'],reached)
        self.assertEqual(snapshot(evidence()|dict(monthly_periods=[]))['monthly_periods'],[])

    def test_false_warning_invalid_amounts_expired_period_duplicate_source_and_future_policy_are_rejected(self):
        mutations=[lambda v:v['monthly_periods'][0].update(used_units=960000000),
            lambda v:v['monthly_periods'][0].update(used_units='1200000001'),
            lambda v:v['monthly_periods'][0].update(granted_units='0'),
            lambda v:v['monthly_periods'][0].update(threshold_reached=False),
            lambda v:v['monthly_periods'][0].update(threshold_reached=1),
            lambda v:v['monthly_periods'][0].update(period_end=v['observed_at']),
            lambda v:v['monthly_periods'][0].update(period_start='2026-10-10T00:00:00Z'),
            lambda v:v['monthly_periods'].append(deepcopy(v['monthly_periods'][0])),
            lambda v:v['policy'].update(effective_at='2026-10-10T00:00:00Z'),
            lambda v:v['policy']['definition'].update(monthly_percent=101),
            lambda v:v.update(account_id=account.USER),
            lambda v:v['policy'].update(changed_by=account.USER)]
        for change in mutations:
            value=evidence();change(value)
            with self.subTest(value=value),self.assertRaisesRegex(AccountFault,'account_response_invalid'):
                snapshot(value)

    def test_non_warning_is_quiet_and_rendering_uses_actual_consumption(self):
        self.assertEqual(monthly_notices(snapshot(evidence('959999999',False)),'en'),'')
        self.assertIn('80% of your monthly',monthly_notices(snapshot(evidence()),'en'))
        self.assertIn('960 of 1,200 credits',monthly_notices(snapshot(evidence()),'en'))
        self.assertIn('נוצלו 80%',monthly_notices(snapshot(evidence()),'he'))
        self.assertNotIn(account.USER,monthly_notices(snapshot(evidence()),'en'))


class UsageWarningAccountTests(unittest.TestCase):
    gateway=account.CreditAccountTests.gateway
    client=account.CreditAccountTests.client

    def test_low_available_balance_warning_is_rendered_without_claiming_the_machine_is_running(self):
        def handler(request):
            name=request.url.path.rsplit('/',1)[-1]
            if name=='get_current_editorlm_credit_billing':value=account.snapshot()
            elif name=='get_editorlm_credit_ledger_history':value=account.envelope(rows=[])
            elif name=='get_current_editorlm_credit_usage_warnings':
                value=evidence()|dict(monthly_periods=[],machine_balance=dict(status='estimated',basis='plan',resource='standard',
                    rate_revision=1,hourly_units='40000000',available_units='0',reserved_units='40000000',threshold_reached=True))
            else:raise AssertionError(name)
            return httpx.Response(200,json=value)
        with self.client(self.gateway(handler),'en') as client:
            response=client.get('/account');self.assertEqual(response.status_code,200)
            self.assertIn('less than 120 additional machine minutes',response.text)
            self.assertIn('Already reserved time is separate',response.text)
            self.assertNotIn('machine is running',response.text)

    def test_account_page_shows_one_monthly_warning_per_refresh_in_both_languages(self):
        for locale in ('en','he'):
            calls=[]
            def handler(request):
                name=request.url.path.rsplit('/',1)[-1];calls.append(name)
                self.assertEqual(request.headers['authorization'],'Bearer browser-access')
                if name=='get_current_editorlm_credit_billing':value=account.snapshot()
                elif name=='get_editorlm_credit_ledger_history':value=account.envelope(rows=[])
                elif name=='get_current_editorlm_credit_usage_warnings':value=evidence()
                else:raise AssertionError(name)
                return httpx.Response(200,json=value)
            with self.client(self.gateway(handler),locale) as client:
                for _ in range(2):
                    response=client.get('/account');self.assertEqual(response.status_code,200)
                    self.assertEqual(response.text.count('נוצלו 80%' if locale=='he' else '80% of your monthly'),1)
                    self.assertIn('399.999801',response.text)
                self.assertFalse(any('put_' in name or 'send_' in name for name in calls))

    def test_warning_failure_keeps_account_balance_available_and_inactive_account_skips_read(self):
        for state in ('active','suspended'):
            calls=[]
            def handler(request):
                name=request.url.path.rsplit('/',1)[-1];calls.append(name)
                if name=='get_current_editorlm_credit_billing':
                    value=account.snapshot();value['overview']['status']=state
                    if state!='active':value['plan']['service_allowed']=False
                    return httpx.Response(200,json=value)
                if name=='get_editorlm_credit_ledger_history':return httpx.Response(200,json=account.envelope(rows=[]))
                if name=='get_current_editorlm_credit_usage_warnings':return httpx.Response(503,json={})
                raise AssertionError(name)
            with self.client(self.gateway(handler),'en') as client:
                response=client.get('/account');self.assertEqual(response.status_code,200)
                self.assertIn('399.999801',response.text)
                self.assertEqual('warnings are temporarily unavailable' in response.text,state=='active')
                self.assertEqual('get_current_editorlm_credit_usage_warnings' in calls,state=='active')


if __name__=='__main__':unittest.main()
