"""Compare pinned IMDS identity, allowing Azure's casing of resource names."""
import inspect


def matches_identity(actual, expected):
    fields = {'subscriptionId', 'resourceGroupName', 'location', 'name', 'vmId'}
    names = {'resourceGroupName', 'location', 'name'}
    if not isinstance(actual, dict) or not isinstance(expected, dict) or set(expected) != fields:
        return False
    for key in fields:
        left, right = actual.get(key), expected[key]
        if not isinstance(left, str) or not isinstance(right, str) or not left or not right:
            return False
        if not left.isascii() or not right.isascii():
            return False
        equal = left.lower() == right.lower() if key in names else left == right
        if not equal:
            return False
    return True


def source():
    return inspect.getsource(matches_identity)
