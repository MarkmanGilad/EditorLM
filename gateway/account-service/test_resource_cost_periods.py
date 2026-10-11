from copy import deepcopy
from datetime import datetime, timedelta, timezone
from fractions import Fraction
import unittest
from uuid import uuid4
from unittest.mock import Mock

from account_gateway import AccountFault
from resource_cost_periods import estimate, read_period
from test_resource_observations import sample


class ResourcePeriodTests(unittest.TestCase):
    def setUp(self):
        self.at = datetime(2026, 10, 1, tzinfo=timezone.utc)
        self.first = sample(sampled_at=self.stamp(0))
        self.account = self.first['account_id']
        self.quotes = [self.quote(r, 100) for r in self.first['resources']]

    def stamp(self, seconds):
        return (self.at + timedelta(seconds=seconds)).isoformat(timespec='microseconds').replace('+00:00','Z')

    def quote(self, resource, cost):
        return dict(quote_id=str(uuid4()),revision=1,effective_at=self.stamp(-1),changed_by=self.account,reason='Synthetic fixture',
                    definition=dict(kind='machine' if resource['role']=='machine' else 'disk',resource=resource['resource'] or resource['role'],
                        region=resource['region'],provider_sku=resource['provider_sku'],measure='microseconds',cost_microusd=str(cost),
                        basis_quantity='3600000000',capacity_gib=resource['capacity_gib'],fee_basis_points=None,fee_base=None,
                        source_reference='Synthetic provider evidence',source_date='2026-10-01',enabled=True))

    def following(self, old, at):
        value=deepcopy(old)
        value.update(id=str(uuid4()),previous_id=old['id'],sampled_at=self.stamp(at))
        return value

    def report(self, values, end=300, **kwargs):
        return estimate(self.account,self.stamp(0),self.stamp(end),values,self.quotes,**kwargs)

    def test_price_change_inside_sample_interval_uses_each_historical_version_exactly(self):
        old=self.quotes[0]
        new=deepcopy(old);new.update(revision=2,effective_at=self.stamp(150));new['definition']['cost_microusd']='200'
        self.quotes.append(new)
        end=self.following(self.first,300)
        result=self.report([self.first,end])
        self.assertTrue(result['complete'])
        self.assertEqual(result['resources'][0]['exact_microusd'],Fraction(25,2))
        self.assertEqual(result['exact_microusd'],Fraction(175,6))
        self.assertEqual([s['revision'] for s in result['resources'][0]['segments']],[1,2])
        self.assertEqual(len(result['quotes']),4)

    def test_deallocated_compute_still_prices_both_disks_without_charged_hours(self):
        self.first['resources'][0]['power']='deallocated'
        result=self.report([self.first,self.following(self.first,300)])
        self.assertTrue(result['complete'])
        self.assertEqual(result['resources'][0]['exact_microusd'],0)
        self.assertEqual(result['exact_microusd'],Fraction(50,3))
        self.assertEqual(result['resources'][0]['durations'],{'deallocated':300_000_000})

    def test_disabled_quote_and_missing_or_ambiguous_price_are_uncovered_not_zero_cost(self):
        new=deepcopy(self.quotes[0]);new.update(revision=2,effective_at=self.stamp(150));new['definition']['enabled']=False
        self.quotes.append(new)
        self.quotes.append(self.quote(self.first['resources'][2],200))
        self.quotes=[q for q in self.quotes if q['definition']['resource']!='os_disk']
        result=self.report([self.first,self.following(self.first,300)])
        self.assertFalse(result['complete'])
        self.assertEqual([r['unknown_us'] for r in result['resources']],[150_000_000,300_000_000,300_000_000])
        self.assertEqual(result['resources'][2]['gaps'],{'ambiguous_price':300_000_000})
        self.assertEqual(result['resources'][0]['durations'],{'running':300_000_000})

    def test_retained_disk_stays_priced_through_machine_identity_change(self):
        end=self.following(self.first,300);end['resources'][0]['physical_id']=str(uuid4())
        result=self.report([self.first,end])
        self.assertEqual(result['resources'][0]['gaps'],{'resource_changed':300_000_000})
        self.assertEqual(result['resources'][2]['unknown_us'],0)

    def test_no_extrapolation_across_gaps_or_outside_observations(self):
        later=self.following(self.first,900)
        result=self.report([self.first,later],end=1200)
        self.assertEqual(result['resources'][0]['gaps'],{'sampling_gap':900_000_000,'unobserved_edge':300_000_000})
        empty=self.report([])
        self.assertFalse(empty['complete'])
        self.assertEqual(empty['resources'][0]['gaps'],{'unobserved_edge':300_000_000})
        self.first['sampled_at']=self.stamp(60)
        result=self.report([self.first,self.following(self.first,300)])
        self.assertEqual(result['resources'][0]['unknown_us'],60_000_000)

    def test_usage_variation_does_not_change_disk_cost_and_requested_edges_clip_time(self):
        self.first['sampled_at']=self.stamp(-60)
        end=self.following(self.first,360);end['resources'][2]['used_bytes']='0'
        result=self.report([self.first,end])
        self.assertTrue(result['complete'])
        self.assertEqual(result['resources'][2]['exact_microusd'],Fraction(25,3))

    def test_foreign_account_broken_chain_missing_versions_and_truncation_refuse_estimate(self):
        end=self.following(self.first,300)
        for change in ({'account_id':str(uuid4())},{'previous_id':None},{'sampled_at':self.stamp(-1)}):
            with self.assertRaises(AccountFault):self.report([self.first,end|change])
        with self.assertRaises(AccountFault):self.report([self.first,end],complete=False)
        new=deepcopy(self.quotes[0]);new.update(revision=3,effective_at=self.stamp(150));self.quotes.append(new)
        with self.assertRaises(AccountFault):self.report([self.first,end])


    def test_reader_refuses_mixed_period_truncation_and_evidence_after_snapshot(self):
        end=self.following(self.first,300)
        snapshot=dict(account_id=self.account,start=self.stamp(0),end=self.stamp(300),as_of=self.stamp(300),
                      samples=[self.first,end],quotes=self.quotes,complete=True,
                      credit_units=dict(embedding='0',machine='0',ocr='0'),settled_machine_microseconds='0')
        gateway=Mock();gateway._rpc.return_value=snapshot
        self.assertTrue(read_period(gateway,'token',self.account,self.stamp(0),self.stamp(300))['complete'])
        changes=({'start':self.stamp(1)},{'account_id':str(uuid4())},{'complete':False},
                 {'as_of':self.stamp(299)},{'samples':[self.first,self.following(self.first,301)]})
        for change in changes:
            gateway._rpc.return_value=snapshot|change
            with self.assertRaises(AccountFault):read_period(gateway,'token',self.account,self.stamp(0),self.stamp(300))


if __name__=='__main__':unittest.main()
