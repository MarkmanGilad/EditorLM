"""Synthetic prices only. These checks do not claim current provider pricing."""
from fractions import Fraction
from itertools import product
import unittest

from cost_estimates import MeterQuote, full_allocation_cost, measured_cost, rounded_up


class CostEstimateTests(unittest.TestCase):
    def quote(self, kind, **changes):
        return MeterQuote(**(dict(kind=kind, resource=kind + '-synthetic', credit_revision=2, cost_revision=3,
            credit_rate_units=10, credit_basis_quantity=1, cost_microusd=7, cost_basis_quantity=1,
            maximum_quantity=None) | changes))

    def test_shared_allocation_is_not_spent_once_per_meter(self):
        machine = self.quote('machine', cost_microusd=20)
        embedding = self.quote('embedding', cost_microusd=10)
        result = full_allocation_cost(100, [machine, embedding])
        self.assertEqual(result.exact_microusd, 200)
        self.assertEqual(result.remaining_credit_units, 0)
        self.assertEqual([(q.kind, units) for q, units, _ in result.components], [('machine', 100)])
        self.assertEqual(result.components[0][0].cost_revision, 3)

    def test_physical_time_cap_leaves_credits_for_other_eligible_usage(self):
        machine = self.quote('machine', cost_microusd=20, maximum_quantity=3)
        embedding = self.quote('embedding', cost_microusd=10)
        result = full_allocation_cost(100, [machine, embedding])
        self.assertEqual(result.exact_microusd, 130)
        self.assertEqual([units for _, units, _ in result.components], [30, 70])
        capped = full_allocation_cost(100, [machine])
        self.assertEqual(capped.exact_microusd, 60)
        self.assertEqual(capped.remaining_credit_units, 70)

    def test_upper_bound_covers_every_discrete_usage_mix_with_credit_rounding(self):
        quotes = [self.quote('machine', credit_rate_units=7, credit_basis_quantity=3, cost_microusd=9, maximum_quantity=4),
                  self.quote('embedding', credit_rate_units=3, credit_basis_quantity=2, cost_microusd=4),
                  self.quote('ocr', credit_rate_units=5, credit_basis_quantity=1, cost_microusd=17)]
        estimate = full_allocation_cost(20, quotes)
        for quantities in product(range(5), range(14), range(5)):
            spent = sum(rounded_up(Fraction(n * q.credit_rate_units, q.credit_basis_quantity)) for n, q in zip(quantities, quotes))
            if spent <= 20:
                cost = sum((measured_cost(n, q.cost_microusd, q.cost_basis_quantity) for n, q in zip(quantities, quotes)), Fraction(0))
                self.assertLessEqual(cost, estimate.exact_microusd, quantities)

    def test_different_basis_units_and_fragments_keep_exact_cost(self):
        self.assertEqual(measured_cost(60_000_000, 13_000, 3_600_000_000), Fraction(650, 3))
        fragments = [measured_cost(1, 1, 3) for _ in range(3)]
        self.assertEqual(rounded_up(sum(fragments)), 1)
        quote = self.quote('embedding', credit_rate_units=7, credit_basis_quantity=1_000_000,
                           cost_microusd=3, cost_basis_quantity=100_000)
        self.assertEqual(full_allocation_cost(7, [quote]).exact_microusd, 30)

    def test_missing_quotes_invalid_values_and_duplicate_meters_are_not_zero_cost(self):
        with self.assertRaisesRegex(ValueError, 'cost_quotes_missing'): full_allocation_cost(1, [])
        for value in (None, True, 1.0, '1', -1):
            with self.assertRaises(ValueError): measured_cost(value, 1, 1)
        with self.assertRaises(ValueError): self.quote('machine', credit_rate_units=0)
        with self.assertRaises(ValueError): self.quote('machine', cost_microusd=None)
        with self.assertRaises(ValueError): MeterQuote(**(self.quote('machine').__dict__ | {'kind': []}))
        with self.assertRaisesRegex(ValueError, 'cost_meter_duplicate'): full_allocation_cost(1, [self.quote('ocr')] * 2)
        self.assertEqual(full_allocation_cost(0, []).exact_microusd, 0)


if __name__ == '__main__': unittest.main()
