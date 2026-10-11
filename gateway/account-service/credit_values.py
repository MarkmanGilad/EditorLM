"""Exact credit wire and display values; token measurements never use this codec."""
import re


def aggregate_units(value):
    """Read-only cross-account sums; never accepted as a financial operation."""
    if not isinstance(value, str) or len(value) > 40 or not re.fullmatch(r"(?:0|[1-9][0-9]*)", value):
        raise ValueError("invalid_aggregate_units")
    return int(value)


def format_aggregate_credits(value):
    if type(value) is not int or not 0 <= value < 10 ** 40:
        raise ValueError("invalid_aggregate_units")
    whole, remainder = divmod(value, 1000000)
    fraction = (".%06d" % remainder).rstrip("0") if remainder else ""
    return f"{whole:,}{fraction}"


def credit_units(value, *, signed=False):
    pattern = r"(?:0|[1-9][0-9]*|-[1-9][0-9]*)" if signed else r"(?:0|[1-9][0-9]*)"
    if not isinstance(value, str) or len(value) > 20 or not re.fullmatch(pattern, value):
        raise ValueError("invalid_credit_units")
    amount = int(value)
    if not (-9223372036854775808 if signed else 0) <= amount <= 9223372036854775807:
        raise ValueError("invalid_credit_units")
    return amount


def format_credit_units(value, *, signed=False):
    if type(value) is not int or not -9223372036854775808 <= value <= 9223372036854775807:
        raise ValueError("invalid_credit_units")
    whole, remainder = divmod(abs(value), 1000000)
    sign = "-" if value < 0 else "+" if signed else ""
    fraction = (".%06d" % remainder).rstrip("0") if remainder else ""
    return f"{sign}{whole:,}{fraction}"
