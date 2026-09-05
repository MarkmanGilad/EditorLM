"""Deployment state machine. Hosting I/O and exact-release smoke are injected.

An observation failure never authorizes a second deployment. Semantic rollback
is permitted only for this run's confirmed live candidate, after checking the
previous release before the first write. The hosting adapter must reject busy or
ambiguous current state and validate the fixed service/configuration itself.
"""
from __future__ import annotations

import re
import time
from dataclasses import dataclass
from enum import Enum
from typing import Callable, Protocol


class Phase(Enum):
    PENDING = "pending"
    LIVE = "live"
    FAILED = "failed"
    INACTIVE = "inactive"


class DeploymentFailure(RuntimeError):
    """Fixed public diagnostic; never include provider responses or credentials."""

    def __init__(self, code: str, deployment_id: str | None = None):
        if not isinstance(code, str) or not re.fullmatch(r"[a-z_]{1,80}", code):
            code = "deployment_failed"
        if deployment_id is not None and (not isinstance(deployment_id, str) or not re.fullmatch(r"dep-[a-z0-9]{20}", deployment_id)):
            deployment_id = None
        super().__init__(code)
        self.code, self.deployment_id = code, deployment_id


class ObservationUnavailable(Exception):
    """Adapter-classified transient read failure; never used for a write retry."""


def require(value, code: str, deployment_id: str | None = None):
    if not value:
        raise DeploymentFailure(code, deployment_id)


def validate_commit(commit: str):
    require(isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit), "deployment_commit_invalid")


@dataclass(frozen=True)
class Deployment:
    id: str
    commit: str
    phase: Phase

    def __post_init__(self):
        require(isinstance(self.id, str) and re.fullmatch(r"dep-[a-z0-9]{20}", self.id), "deployment_id_invalid")
        validate_commit(self.commit)
        require(isinstance(self.phase, Phase), "deployment_phase_invalid")


class Hosting(Protocol):
    def assert_ready(self) -> None:
        """Require the approved service identity and automatic deployments off."""

    def current(self) -> Deployment:
        """Return the sole live deployment, rejecting other in-progress deploys."""

    def trigger(self, commit: str) -> Deployment:
        """Issue exactly one immutable-commit deploy; never retry an uncertain POST."""

    def observe(self, deployment_id: str) -> Deployment:
        """Read the same deployment. Only transient reads may be retried."""

    def rollback(self, deployment_id: str) -> Deployment:
        """Issue one rollback to the previously verified build, without rebuilding."""


class DeploymentGuard:
    def __init__(self, hosting: Hosting, verify: Callable[[str], None], *,
                 clock=time.monotonic, sleep=time.sleep, report=lambda event, deployment: None,
                 observation_seconds: int = 1200, poll_seconds: int = 10):
        require(type(observation_seconds) is int and 1 <= observation_seconds <= 1800,
                "deployment_wait_invalid")
        require(type(poll_seconds) is int and 1 <= poll_seconds <= 30, "deployment_poll_invalid")
        self.hosting, self.verify = hosting, verify
        self.clock, self.sleep, self.report = clock, sleep, report
        self.observation_seconds, self.poll_seconds = observation_seconds, poll_seconds

    def _same_live(self, expected: Deployment):
        self.hosting.assert_ready()
        current = self.hosting.current()
        require(current == expected and current.phase is Phase.LIVE,
                "deployment_changed_outside_run", expected.id)

    def _wait(self, started: Deployment) -> Deployment:
        deadline = self.clock() + self.observation_seconds
        while self.clock() < deadline:
            try:
                current = self.hosting.observe(started.id)
            except ObservationUnavailable:
                current = None
            if current is not None:
                require(current.id == started.id and current.commit == started.commit,
                        "deployment_observation_mismatch", started.id)
                if current.phase is not Phase.PENDING:
                    return current
            self.sleep(min(self.poll_seconds, max(0, deadline - self.clock())))
        # Still running or unobservable is NOT proof of failure. Preserve this
        # handle for the operator; never cancel, restart or roll back on timeout.
        raise DeploymentFailure("deployment_observation_timeout", started.id)

    def _verify(self, commit: str, code: str, deployment_id: str):
        try:
            self.verify(commit)
        except Exception:
            raise DeploymentFailure(code, deployment_id) from None

    def run(self, commit: str) -> dict:
        validate_commit(commit)
        self.hosting.assert_ready()
        previous = self.hosting.current()
        require(previous.phase is Phase.LIVE, "deployment_previous_not_live", previous.id)
        self._verify(previous.commit, "deployment_baseline_unverified", previous.id)
        self._same_live(previous)
        self.report("baseline_verified", previous)
        if previous.commit == commit:
            return {"status": "already_verified", "deploymentId": previous.id, "commit": commit}

        candidate = self.hosting.trigger(commit)
        require(candidate.commit == commit and candidate.id != previous.id,
                "deployment_trigger_mismatch", candidate.id)
        self.report("deployment_started", candidate)
        candidate = self._wait(candidate)
        if candidate.phase is Phase.FAILED:
            # Render may retain the old healthy image after a failed build or
            # startup. Verify it instead of needlessly triggering a rollback.
            self._same_live(previous)
            self._verify(previous.commit, "deployment_previous_unverified", previous.id)
            self._same_live(previous)
            raise DeploymentFailure("deployment_failed_previous_verified", candidate.id)
        require(candidate.phase is Phase.LIVE, "deployment_candidate_not_live", candidate.id)
        self._same_live(candidate)
        try:
            self._verify(commit, "deployment_candidate_unverified", candidate.id)
        except DeploymentFailure:
            # A manual or competing deployment invalidates this run's rollback
            # authority. Do not replace another operator's deployment.
            self._same_live(candidate)
            rollback = self.hosting.rollback(previous.id)
            require(rollback.commit == previous.commit and rollback.id not in {candidate.id, previous.id},
                    "deployment_rollback_mismatch", rollback.id)
            self.report("rollback_started", rollback)
            rollback = self._wait(rollback)
            require(rollback.phase is Phase.LIVE, "deployment_rollback_not_live", rollback.id)
            self._same_live(rollback)
            self._verify(previous.commit, "deployment_rollback_unverified", rollback.id)
            self._same_live(rollback)
            self.report("rollback_verified", rollback)
            # A recovered production service does not make a failed release green.
            raise DeploymentFailure("deployment_rolled_back", rollback.id) from None
        self._same_live(candidate)
        self.report("deployment_verified", candidate)
        return {"status": "verified", "deploymentId": candidate.id, "commit": commit}
