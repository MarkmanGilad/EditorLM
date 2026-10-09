"""Retain release trust on the personal disk; keep software journals per VM generation."""
import json
from pathlib import Path

from cloud_release_contract import require, verify_release
from cloud_release_installer import install_release, locked, plain, save_json


def install_generation(raw, keyring_raw, trust_anchor, artifacts, *, generation, state_dir,
                       root, home, node, channel, base, activity, health=None, **options):
    require(type(generation) is int and generation >= 1, 'generation_invalid')
    folder = plain(Path(state_dir)).resolve()
    require(not folder.is_relative_to(Path(home).resolve())
            and not folder.is_relative_to(Path(root).resolve()), 'installation_scope_invalid')
    with locked(folder):
        state_path = plain(folder / 'watermark.json')
        previous = json.loads(state_path.read_bytes()) if state_path.exists() else {}
        require(generation >= previous.get('generation', 0), 'generation_replay')
        _, accepted = verify_release(raw, keyring_raw, trust_anchor, node,
                                     channel=channel, base=base, state=previous)
        if generation > previous.get('generation', 0) and previous:
            # Never replay a journal whose paths refer to a discarded OS disk.
            old_journal = plain(folder / 'generations' / str(previous['generation']) / 'transaction.json')
            if old_journal.exists():
                require(json.loads(old_journal.read_bytes()).get('phase') in ('complete', 'rolled_back'),
                        'previous_generation_recovery_required')
        current = plain(folder / 'generations' / str(generation))
        current.mkdir(parents=True, exist_ok=True, mode=0o700)
        current_state = plain(current / 'release-state.json')
        if not current_state.exists():
            # Carry trust/replay protection forward, but not "already installed"
            # or OS-specific rollback metadata from the old machine.
            save_json(current_state, accepted)
        save_json(state_path, dict(accepted, generation=generation))
        return install_release(raw, keyring_raw, trust_anchor, artifacts, root=root, home=home,
                               state_dir=current, node=node, channel=channel, base=base,
                               activity=activity, health=health, **options)
