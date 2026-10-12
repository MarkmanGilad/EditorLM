"""Retain release trust on the personal disk; keep software journals per VM generation."""
import json
from pathlib import Path

from cloud_release_contract import require, verify_release
from cloud_release_installer import (assert_cleanup_settled, fingerprints, idle, install_release, locked, plain,
                                     restore, save_json, snapshot_file, snapshot_link)


def restored_metadata(root, home, journal):
    paths = [root / 'asset-manifest.json', root / 'extensions-manifest.json',
             home / '.local/share/code-server/extensions/extensions.json']
    require(set(journal['beforeMetadata']) == {str(p) for p in paths}, 'recovery_scope_mismatch')
    require(all(snapshot_file(p) == journal['beforeMetadata'][str(p)] for p in paths),
            'recovery_metadata_changed')
    for text, target in journal['links'].items():
        path = Path(text)
        require(path.parent == home / '.local/share/code-server/extensions'
                or path in [root / 'runtime/python-3.12.10', root / 'bin/pandoc'], 'recovery_scope_mismatch')
        plain(path.parent)
        if text in journal['retainedDirectories']:
            retained = plain(Path(journal['retainedDirectories'][text]))
            require(path == root / 'runtime/python-3.12.10' and retained.parent == path.parent
                    and retained.name.startswith(path.name + '.retained-'), 'recovery_scope_mismatch')
            require(not path.is_symlink() and path.is_dir() and not retained.exists(), 'recovery_directory_changed')
        else:
            require(snapshot_link(path, root) == target, 'recovery_pointer_changed')


def recover_generation(*, generation, state_dir, root, home, activity, health, completed_authority=None):
    """Recover only this VM generation; service health is a separate durable gate.

    Trusted operator API, not a guest success endpoint. The caller must keep
    admission closed and provide the same exclusive activity barrier used for
    installation. No user files, trust watermarks or older OS journals are reset.
    """
    require(type(generation) is int and generation >= 1, 'generation_invalid')
    root, home, folder = (plain(Path(p)).resolve() for p in (root, home, state_dir))
    require(root != home and not root.is_relative_to(home)
            and not folder.is_relative_to(home) and not folder.is_relative_to(root),
            'installation_scope_invalid')
    require(callable(health), 'recovery_health_required')
    with locked(folder):
        idle(activity)
        watermark_path = plain(folder / 'watermark.json')
        require(watermark_path.is_file(), 'recovery_state_missing')
        watermark = json.loads(watermark_path.read_bytes())
        require(watermark.get('generation') == generation, 'recovery_generation_mismatch')
        current = plain(folder / 'generations' / str(generation))
        journal_path = plain(current / 'transaction.json')
        if not journal_path.exists():
            return {'recovered': False, 'healthVerified': False}
        with locked(current):
            assert_cleanup_settled(current)
            # Hold the same generation lock as direct component installation
            # throughout inspection, restoration and health verification.
            journal = json.loads(journal_path.read_bytes())
            require(journal.get('root') == str(root) and journal.get('home') == str(home),
                    'recovery_scope_mismatch')
            completed_failure = journal.get('phase') == 'complete'
            if completed_failure:
                if completed_authority is None:return {'recovered': False, 'healthVerified': False}
                require(callable(completed_authority) and completed_authority(journal,watermark) is True,
                        'recovery_completed_not_authorized')
                # Only the trusted pre-admission abort coordinator can provide
                # this authority. Keep it durable before restoring any pointers.
                journal['phase']='needs_recovery'
            require(journal.get('phase') in {'applying', 'needs_recovery', 'rolled_back'},
                    'recovery_state_invalid')
            state_path = plain(current / 'release-state.json')
            state = json.loads(state_path.read_bytes())
            require(all(state.get(k) == watermark.get(k) and state.get(k) is not None for k in
                        ('manifestSha256', 'highestSequence', 'keyringVersion', 'keyringSha256')),
                    'recovery_trust_mismatch')
            require('releaseId' not in state or state['releaseId']==journal['releaseId'], 'recovery_trust_mismatch')
            if completed_failure:save_json(journal_path,journal)
            recovery_path = plain(current / 'recovery-health.json')
            evidence = {'generation': generation, 'releaseId': journal['releaseId'],
                        'manifestSha256': watermark['manifestSha256'], 'phase': 'pending'}
            before_protected = fingerprints(home)
            # A previously successful health check is never reused after a restart.
            save_json(recovery_path, evidence)
            if journal['phase'] != 'rolled_back':
                idle(activity)
                restore(root, home, current, journal)
            restored_metadata(root, home, journal)
            require(fingerprints(home) == before_protected, 'protected_settings_changed')
            idle(activity)
            try:
                healthy = health() is True
            except Exception:
                healthy = False
            require(healthy, 'recovery_health_unknown_or_failed')
            idle(activity)
            require(fingerprints(home) == before_protected, 'protected_settings_changed')
            restored_metadata(root, home, journal)
            # Complete a crash between durable rollback of files/journal and
            # the final release-state write only after checking the restored state.
            state = json.loads(state_path.read_bytes())
            require(all(state.get(k) == watermark.get(k) for k in
                        ('manifestSha256', 'highestSequence', 'keyringVersion', 'keyringSha256')),
                    'recovery_trust_mismatch')
            if state.get('phase') != 'rolled_back' or 'releaseId' in state:
                # A completed install carried its releaseId. Once restored it
                # is no longer the installed identity; retain only its floor.
                state.pop('releaseId',None)
                state['phase'] = 'rolled_back'
                save_json(state_path, state)
            evidence['phase'] = 'verified'
            save_json(recovery_path, evidence)
            return {'recovered': True, 'healthVerified': True, 'generation': generation,
                    'phase': 'rolled_back', 'releaseId': journal['releaseId'], 'userDataRestored': False}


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
        assert_cleanup_settled(current)
        current_state = plain(current / 'release-state.json')
        if not current_state.exists():
            # Carry trust/replay protection forward, but not "already installed"
            # or OS-specific rollback metadata from the old machine.
            save_json(current_state, accepted)
        save_json(state_path, dict(accepted, generation=generation))
        return install_release(raw, keyring_raw, trust_anchor, artifacts, root=root, home=home,
                               state_dir=current, node=node, channel=channel, base=base,
                               activity=activity, health=health, **options)
