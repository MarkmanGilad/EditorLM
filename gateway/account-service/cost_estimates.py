"""Exact internal cost projections, never a credit charge or provider quote.

All prices, capacities and customer rates are inputs from versioned records.
A full allocation is one shared budget: machine, embedding and OCR do not each
receive the whole allocation. The upper bound allows fractional quantities;
real integral pages/tokens and upward credit rounding cannot cost more.
"""
from dataclasses import dataclass
from fractions import Fraction


def whole(value, *, positive=False):
    if type(value) is not int or value < (1 if positive else 0):
        raise ValueError('cost_quantity_invalid')
    return value


def rounded_up(value):
    if not isinstance(value, Fraction) or value < 0:
        raise ValueError('cost_quantity_invalid')
    return -(-value.numerator // value.denominator)


def measured_cost(quantity, cost_microusd, basis_quantity):
    """Keep exact sub-microdollar parts until the final display aggregation."""
    return Fraction(whole(quantity) * whole(cost_microusd), whole(basis_quantity, positive=True))


@dataclass(frozen=True)
class MeterQuote:
    # The identity pins both the customer rate and the independent cost quote.
    kind: str
    resource: str
    credit_revision: int
    cost_revision: int
    credit_rate_units: int
    credit_basis_quantity: int
    cost_microusd: int
    cost_basis_quantity: int
    maximum_quantity: int | None

    def __post_init__(self):
        if (not isinstance(self.kind, str) or self.kind not in {'machine', 'embedding', 'ocr'}
                or not isinstance(self.resource, str) or not self.resource):
            raise ValueError('cost_meter_invalid')
        for value in (self.credit_revision, self.cost_revision, self.credit_rate_units,
                      self.credit_basis_quantity, self.cost_basis_quantity): whole(value, positive=True)
        whole(self.cost_microusd)
        if self.maximum_quantity is not None: whole(self.maximum_quantity)

    @property
    def cost_per_credit_unit(self):
        return Fraction(self.cost_microusd * self.credit_basis_quantity,
                        self.cost_basis_quantity * self.credit_rate_units)

    @property
    def credit_capacity(self):
        return None if self.maximum_quantity is None else Fraction(
            self.maximum_quantity * self.credit_rate_units, self.credit_basis_quantity)


@dataclass(frozen=True)
class AllocationCost:
    exact_microusd: Fraction
    remaining_credit_units: Fraction
    # Tuples retain provenance and exact arithmetic; the web layer formats them.
    components: tuple[tuple[MeterQuote, Fraction, Fraction], ...]

    @property
    def upper_microusd(self): return rounded_up(self.exact_microusd)


def full_allocation_cost(credit_units, quotes):
    """Maximize cost over one allocation and explicitly supplied physical caps.

    The caller must provide every eligible meter and its price provenance. A
    missing quote must be reported as unavailable, never supplied as zero here.
    Remaining credits mean the supplied caps prevent full consumption; they do
    not silently become a priced usage component.
    """
    credit_units = whole(credit_units)
    if not isinstance(quotes, (list, tuple)) or any(not isinstance(q, MeterQuote) for q in quotes):
        raise ValueError('cost_meter_invalid')
    if len({(q.kind, q.resource) for q in quotes}) != len(quotes):
        raise ValueError('cost_meter_duplicate')
    if credit_units and not quotes: raise ValueError('cost_quotes_missing')
    remaining = Fraction(credit_units); total = Fraction(0); components = []
    # Greedy allocation is exact for this continuous, bounded linear objective.
    for quote in sorted(quotes, key=lambda q: (-q.cost_per_credit_unit, q.kind, q.resource)):
        capacity = quote.credit_capacity
        allocated = remaining if capacity is None else min(remaining, capacity)
        if allocated:
            cost = allocated * quote.cost_per_credit_unit
            components.append((quote, allocated, cost)); total += cost; remaining -= allocated
        if not remaining: break
    return AllocationCost(total, remaining, tuple(components))
