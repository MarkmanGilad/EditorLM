import unittest
from dataclasses import replace

from deployment_guard import Deployment, DeploymentFailure, DeploymentGuard, ObservationUnavailable, Phase


OLD = Deployment("dep-" + "a" * 20, "a" * 40, Phase.LIVE)
NEW = Deployment("dep-" + "b" * 20, "b" * 40, Phase.PENDING)
ROLLBACK = Deployment("dep-" + "c" * 20, OLD.commit, Phase.PENDING)
FOREIGN = Deployment("dep-" + "d" * 20, "d" * 40, Phase.LIVE)


class HostingFixture:
    def __init__(self):
        self.live, self.ready = OLD, True
        self.writes, self.reads = [], []
        self.candidate_states = [replace(NEW, phase=Phase.LIVE)]
        self.rollback_states = [replace(ROLLBACK, phase=Phase.LIVE)]
        self.trigger_error = self.rollback_error = None

    def assert_ready(self):
        if not self.ready:
            raise DeploymentFailure("deployment_configuration_changed")

    def current(self):
        return self.live

    def trigger(self, commit):
        self.writes.append(("trigger", commit))
        if self.trigger_error:
            raise self.trigger_error
        return NEW

    def observe(self, deployment_id):
        self.reads.append(deployment_id)
        sequence = self.candidate_states if deployment_id == NEW.id else self.rollback_states
        state = sequence.pop(0) if len(sequence) > 1 else sequence[0]
        if isinstance(state, Exception):
            raise state
        if state.phase is Phase.LIVE:
            self.live = state
        return state

    def rollback(self, deployment_id):
        self.writes.append(("rollback", deployment_id))
        if self.rollback_error:
            raise self.rollback_error
        return ROLLBACK


class DeploymentGuardTests(unittest.TestCase):
    def setUp(self):
        self.hosting, self.checked, self.events = HostingFixture(), [], []
        self.now = 0
        self.verification_hook = lambda commit: None
        self.guard = DeploymentGuard(self.hosting, self.verify, clock=lambda: self.now,
                                     sleep=self.advance, report=lambda event, value: self.events.append((event, value.id)),
                                     observation_seconds=30, poll_seconds=10)

    def advance(self, seconds):
        self.now += seconds

    def verify(self, commit):
        self.checked.append(commit)
        self.verification_hook(commit)

    def fail(self, code):
        with self.assertRaises(DeploymentFailure) as error:
            self.guard.run(NEW.commit)
        self.assertEqual(error.exception.code, code)
        return error.exception

    def fail_candidate(self, commit):
        if commit == NEW.commit:
            raise RuntimeError("synthetic secret response must not reach output")

    def test_success_verifies_old_and_new_immutable_releases(self):
        self.assertEqual(self.guard.run(NEW.commit), {"status": "verified", "deploymentId": NEW.id, "commit": NEW.commit})
        self.assertEqual(self.checked, [OLD.commit, NEW.commit])
        self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])
        self.assertEqual(self.events[-1], ("deployment_verified", NEW.id))

    def test_same_commit_is_verified_without_another_deploy(self):
        self.assertEqual(self.guard.run(OLD.commit)["status"], "already_verified")
        self.assertEqual(self.checked, [OLD.commit])
        self.assertEqual(self.hosting.writes, [])

    def test_baseline_failure_prevents_all_writes(self):
        self.verification_hook = self.fail_candidate
        self.hosting.live = replace(OLD, commit=NEW.commit)
        error = self.fail("deployment_baseline_unverified")
        self.assertEqual(error.deployment_id, OLD.id)
        self.assertNotIn("secret", str(error))
        self.assertEqual(self.hosting.writes, [])

    def test_configuration_or_competing_deploy_during_baseline_prevents_write(self):
        for drift in ("config", "current"):
            with self.subTest(drift=drift):
                self.setUp()
                def change(commit):
                    if drift == "config":
                        self.hosting.ready = False
                    else:
                        self.hosting.live = FOREIGN
                self.verification_hook = change
                self.fail("deployment_configuration_changed" if drift == "config" else "deployment_changed_outside_run")
                self.assertEqual(self.hosting.writes, [])

    def test_semantic_failure_rolls_back_exact_prior_build_and_stays_failed(self):
        self.verification_hook = self.fail_candidate
        error = self.fail("deployment_rolled_back")
        self.assertEqual(error.deployment_id, ROLLBACK.id)
        self.assertEqual(self.checked, [OLD.commit, NEW.commit, OLD.commit])
        self.assertEqual(self.hosting.writes, [("trigger", NEW.commit), ("rollback", OLD.id)])
        self.assertEqual(self.events[-1], ("rollback_verified", ROLLBACK.id))
        self.assertNotIn("secret", str(error))

    def test_failed_build_keeps_and_verifies_old_service_without_rollback(self):
        self.hosting.candidate_states = [replace(NEW, phase=Phase.FAILED)]
        self.fail("deployment_failed_previous_verified")
        self.assertEqual(self.checked, [OLD.commit, OLD.commit])
        self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])

    def test_failed_build_does_not_claim_old_service_if_current_has_changed(self):
        self.hosting.candidate_states = [replace(NEW, phase=Phase.FAILED)]
        original_trigger = self.hosting.trigger
        def trigger(commit):
            self.hosting.live = FOREIGN
            return original_trigger(commit)
        self.hosting.trigger = trigger
        self.fail("deployment_changed_outside_run")
        self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])

    def test_transient_reads_resume_same_live_handle_without_new_write(self):
        self.hosting.candidate_states = [ObservationUnavailable(), NEW, replace(NEW, phase=Phase.LIVE)]
        self.guard.run(NEW.commit)
        self.assertEqual(self.hosting.reads, [NEW.id] * 3)
        self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])

    def test_timeout_is_not_failure_and_never_authorizes_restart_or_rollback(self):
        for state in (NEW, ObservationUnavailable()):
            with self.subTest(state=type(state).__name__):
                self.setUp()
                self.hosting.candidate_states = [state]
                error = self.fail("deployment_observation_timeout")
                self.assertEqual(error.deployment_id, NEW.id)
                self.assertEqual(self.hosting.reads, [NEW.id] * 3)
                self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])

    def test_uncertain_write_is_never_repeated(self):
        for stage in ("trigger", "rollback"):
            with self.subTest(stage=stage):
                self.setUp()
                setattr(self.hosting, stage + "_error", DeploymentFailure("deployment_write_uncertain"))
                self.verification_hook = self.fail_candidate
                self.fail("deployment_write_uncertain")
                self.assertEqual(sum(kind == stage for kind, _ in self.hosting.writes), 1)

    def test_wrong_observed_commit_or_id_is_not_treated_as_success(self):
        for state in (replace(NEW, commit=FOREIGN.commit), replace(NEW, id=FOREIGN.id)):
            with self.subTest(state=state):
                self.setUp()
                self.hosting.candidate_states = [state]
                self.fail("deployment_observation_mismatch")
                self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])

    def test_foreign_live_change_during_failed_smoke_blocks_rollback(self):
        def change(commit):
            if commit == NEW.commit:
                self.hosting.live = FOREIGN
                self.fail_candidate(commit)
        self.verification_hook = change
        self.fail("deployment_changed_outside_run")
        self.assertEqual(self.hosting.writes, [("trigger", NEW.commit)])

    def test_foreign_change_after_successful_smoke_prevents_success(self):
        def change(commit):
            if commit == NEW.commit:
                self.hosting.live = FOREIGN
        self.verification_hook = change
        self.fail("deployment_changed_outside_run")
        self.assertNotIn(("deployment_verified", NEW.id), self.events)

    def test_rollback_has_its_own_observation_and_full_smoke_gate(self):
        for fault in ("failed", "timeout", "smoke"):
            with self.subTest(fault=fault):
                self.setUp()
                def verify(commit):
                    self.fail_candidate(commit)
                    if fault == "smoke" and len(self.checked) == 3:
                        raise RuntimeError("rollback content still corrupt")
                self.verification_hook = verify
                if fault == "failed":
                    self.hosting.rollback_states = [replace(ROLLBACK, phase=Phase.FAILED)]
                if fault == "timeout":
                    self.hosting.rollback_states = [ObservationUnavailable()]
                self.fail({"failed": "deployment_rollback_not_live", "timeout": "deployment_observation_timeout", "smoke": "deployment_rollback_unverified"}[fault])
                self.assertNotIn(("rollback_verified", ROLLBACK.id), self.events)
                self.assertEqual(self.hosting.writes, [("trigger", NEW.commit), ("rollback", OLD.id)])

    def test_invalid_commit_or_deployment_identifiers_are_rejected(self):
        for commit in ("main", "HEAD", "b" * 39, "-invalid", "b" * 40 + "\n"):
            with self.subTest(commit=commit), self.assertRaises(DeploymentFailure):
                self.guard.run(commit)
        self.assertEqual(self.hosting.writes, [])
        for identifier in ("https://attacker.invalid", "dep-short", "dep-" + "a" * 20 + "\n"):
            with self.assertRaises(DeploymentFailure):
                Deployment(identifier, OLD.commit, Phase.LIVE)


if __name__ == "__main__":
    unittest.main()
