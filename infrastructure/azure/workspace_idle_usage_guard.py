"""Recurring notification after independent whole-workspace quiet evidence."""
import hashlib
import json
from pathlib import Path
import time

from workspace_billing_editor import require, sample_editors
from workspace_billing_agents import collect_agents
from workspace_idle_usage import observe, acknowledge
from workspace_idle_usage_store import locked


def evidence(context, enumerate_hosts, workload):
    client, selected = context['client'], context['policy']
    hosts = enumerate_hosts()
    require(bool(hosts))
    values = sample_editors(client, enumerate_hosts, selected)
    require(set(values) == set(hosts) and all(v['background'] == 'idle' for v in values.values()))
    agents = collect_agents(client, enumerate_hosts, selected)
    sequences = {pid: v['sequence'] for pid, v in values.items()}
    require(agents['hosts'] == hosts and agents['sequences'] == sequences)
    require(workload(prepared_hosts=hosts, prepared_agents=agents['processes'], check_connections=False) == 'idle')
    latest = sample_editors(client, enumerate_hosts, selected)
    require(enumerate_hosts() == hosts and set(latest) == set(hosts)
            and all(v['background'] == 'idle' and v['sequence'] == sequences[pid] for pid, v in latest.items()))
    key = hashlib.sha256(json.dumps([hosts, sequences, agents['processes']], sort_keys=True).encode()).hexdigest()
    return hosts, key, min(v['idleForMs'] for v in values.values())


def tick(context, root, enumerate_hosts, workload):
    """Called before independent stop probe; failure grants no stop rights."""
    if 'usagePolicy' not in context: return
    with locked(root) as store:
        try:
            require(context.get('reason') is None)
            hosts, key, minimum = evidence(context, enumerate_hosts, workload)
            boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            require(bool(boot) and len(boot) <= 128)
            current, event = observe(store.read(), scope=context['deploymentId'] + ':' + boot,
                selected=context['usagePolicy'], activity_key=key, now_ms=int(time.monotonic()*1000),
                minimum_idle_ms=minimum, quiet=True)
        except Exception:
            store.write(None)
            return
        store.write(current)  # Lost replies retry the same unacknowledged bucket.
        if event is not None and context['client'].usage_warning(min(hosts), context['policy'], event):
            store.write(acknowledge(current, event))
