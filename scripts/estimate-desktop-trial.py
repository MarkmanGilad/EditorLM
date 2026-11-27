"""Offline trial sizing: explicit JSON prices/measurements on stdin, report on stdout.

Never fetch prices, call providers, connect to accounts or change a balance.
Attach the source/date of the input evidence separately when using the report.
"""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'gateway/account-service'))
from desktop_trial_costs import trial_costs


if __name__ == '__main__':
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        raise ValueError('trial_estimate_input_too_large')
    result = trial_costs(**json.loads(raw))
    print(json.dumps(result, indent=2))
