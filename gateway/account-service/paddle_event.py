"""Stable event identity, separate from the signed delivery's raw-byte hash."""
from datetime import datetime, timezone
import hashlib
import json


def event_sha256(value):
    """Call only after signature and envelope validation.

    Paddle may deliver one event through several notification IDs. JSON key
    ordering, whitespace and equivalent timestamp offsets are transport
    representations, not conflicting event snapshots. The original raw body
    hash is retained separately; only this digest enters event deduplication.
    No snapshot or personal field is returned or stored by this function.
    """
    occurred = datetime.fromisoformat(value['occurred_at'].replace('Z', '+00:00'))
    if occurred.tzinfo is None:
        raise ValueError('event_timestamp_invalid')
    canonical = {key: value[key] for key in ('event_id', 'event_type', 'data')}
    canonical['occurred_at'] = occurred.astimezone(timezone.utc).isoformat(timespec='microseconds')
    encoded = json.dumps(canonical, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False).encode('ascii')
    return hashlib.sha256(encoded).hexdigest()
