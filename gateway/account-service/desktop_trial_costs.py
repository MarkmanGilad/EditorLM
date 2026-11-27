"""Trial sizing from explicit measured usage and versioned prices, not page guesses."""
from cost_estimates import MeterQuote, full_allocation_cost, measured_cost, rounded_up, whole


def trial_costs(*, credits, ocr_pages, embedding_tokens, embedding_rate_units, ocr_rate_units,
                embedding_revision, ocr_revision, embedding_cost_microusd, ocr_cost_microusd):
    """Supplier quotes are per million tokens / thousand pages, respectively.

    The allocation bound prices one shared balance. It excludes repeated supplier
    submissions, network traffic, taxes and fixed infrastructure. No prices or
    credit quantities are defaults, and this function never changes the ledger.
    """
    for value in (credits, ocr_pages, embedding_tokens):
        whole(value)
    meters = (
        MeterQuote('embedding', 'text-embedding-3-large', embedding_revision, 1,
                   embedding_rate_units, 1_000_000, embedding_cost_microusd, 1_000_000, None),
        MeterQuote('ocr', 'azure-read', ocr_revision, 1,
                   ocr_rate_units, 1000, ocr_cost_microusd, 1000, None),
    )
    project_units = sum(rounded_up(measured_cost(n, rate, basis)) for n, rate, basis in (
        (embedding_tokens, embedding_rate_units, 1_000_000), (ocr_pages, ocr_rate_units, 1000)))
    supplier = (measured_cost(embedding_tokens, embedding_cost_microusd, 1_000_000)
                + measured_cost(ocr_pages, ocr_cost_microusd, 1000))
    return {
        'project_credit_units': str(project_units),
        'project_supplier_upper_microusd': str(rounded_up(supplier)),
        'allocation_supplier_upper_microusd': str(full_allocation_cost(credits * 1_000_000, meters).upper_microusd),
        'project_fits': project_units <= credits * 1_000_000,
    }
