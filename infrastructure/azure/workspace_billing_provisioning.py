"""Compose verified Coder identity preparation with the durable credit power path.

Uses the existing Coder client and shared operation fence. Only identity metadata
is pinned here; BillingPower owns reservation and every Azure create/start call.
Returned agent credentials are private bootstrap input, never a web response.
"""
from copy import deepcopy
from dataclasses import dataclass, field
import re
from uuid import uuid4

from workspace_billing import BillingDenied, BillingUnavailable, BillingStateError, identifier
from workspace_billing_identity import identity_target
from workspace_billing_observer import machine_sizes
from workspace_billing_power import BillingPower
from workspace_registration import infrastructure
from workspace_target import target
from workspace_warm_pool_binding import documents_disk_id
from workspace_rebuild import disk_binding, disk_binding_script, disk_binding_result


def require(condition):
    if not condition:
        raise BillingStateError('billing_provisioning_identity_invalid')


@dataclass(frozen=True)
class ProvisioningResult:
    decision: dict
    agent_token: str | None = field(default=None, repr=False)


class BillingProvisioner:
    def __init__(self, control, client, *, clock=None):
        self.c, self.client = control, client
        self.identity = identity_target(control.configuration)
        require(getattr(client, 'origin', None) == self.identity.account_origin)
        require(getattr(control.verify, 'credit_target', None) == self.identity)
        self.target = target(control.configuration)
        self.sizes = machine_sizes(control.configuration)
        self.template_id = identifier(control.configuration.get('templateId'))
        require(getattr(control.coder, 'workspace_name', None) == 'integration-workspace')
        self.power = BillingPower(control, client, clock=clock)

    def _record(self, user, email):
        record = self.c.read(identifier(user))
        require(isinstance(record, dict) and record.get('userId') == user and record.get('email') == email)
        return record

    def configure(self, user, email, agent_token):
        """Private worker continuation; this is not a public request handler."""
        from workspace_billing_bootstrap import BillingBootstrap
        with self.c.lock:
            self._record(user, email)
        return BillingBootstrap(self.c, self.power).advance(user, agent_token)

    def verify_software(self, user, email, agent_token, configuration, manifest, keyring, *, prepared=False):
        """Private continuation with operator-selected signed release metadata."""
        from workspace_billing_software import BillingSoftware
        with self.c.lock:
            self._record(user, email)
        return BillingSoftware(self.c, self.power, configuration).verify(user, agent_token, manifest, keyring, prepared=prepared)

    def install_software(self, user, email, agent_token, configuration, manifest, keyring, delivery, *, prepared=False):
        """Private worker: install assigned bytes, then independently inspect."""
        from workspace_billing_software import BillingSoftware
        with self.c.lock:
            self._record(user, email)
        return BillingSoftware(self.c, self.power, configuration).verify(
            user, agent_token, manifest, keyring, delivery=delivery, prepared=prepared)

    def activate(self, user, email, agent_token, configuration, manifest, keyring):
        """Private worker continuation; external entry remains separately gated."""
        from workspace_billing_activation import BillingActivation
        with self.c.lock:
            self._record(user, email)
        return BillingActivation(self.c, self.power).advance(user, agent_token, configuration, manifest, keyring)

    def ready(self, user, email):
        from workspace_billing_activation import BillingActivation
        with self.c.lock:
            self._record(user, email)
        return BillingActivation(self.c, self.power).ready(user)

    def credentials(self, user, email, owner_token):
        """Recover the existing agent credential without creating/restarting Coder metadata."""
        require(self.c.verify.identity(owner_token) == (user, email))
        with self.c.lock:
            record = self._record(user, email)
            identity = record.get('billingIdentity')
            require(isinstance(identity, dict) and identity.get('workspaceId') == record.get('workspaceId')
                    and identity.get('coderOwnerId') == record.get('coderOwnerId'))
            owner_id = identifier(record['coderOwnerId']); workspace_id = identifier(record['workspaceId'])
        owner = self.c.coder.call('GET', '/users/' + owner_id)
        require(isinstance(owner, dict) and owner.get('id') == owner_id and owner.get('email', '').casefold() == email
                and owner.get('status') in {'active', 'dormant'} and owner.get('login_type') == 'oidc'
                and isinstance(owner.get('roles'), list)
                and all(isinstance(role, dict) and role.get('name') not in {'owner', 'user-admin', 'template-admin'} for role in owner['roles']))
        workspace = self.c.coder.call('GET', '/workspaces/' + workspace_id)
        require(isinstance(workspace, dict) and workspace.get('id') == workspace_id and workspace.get('owner_id') == owner_id
                and workspace.get('template_id') == self.template_id and workspace.get('name') == 'integration-workspace'
                and workspace.get('deleted', False) is False)
        build = workspace.get('latest_build')
        require(isinstance(build, dict) and build.get('workspace_id') == workspace_id and build.get('status') == 'running'
                and (build.get('job') or {}).get('status') == 'succeeded')
        build_id = identifier(build.get('id'))
        if owner['status'] == 'dormant':
            # Authenticated retries must reactivate the same OIDC member just
            # as initial provisioning does. Suspended users never reach this
            # branch. Use the existing scoped client, not the startup helper.
            require(self.c.verify.identity(owner_token) == (user, email))
            self.c.coder.call('PUT', '/users/' + owner_id + '/status/activate')
            activated = self.c.coder.call('GET', '/users/' + owner_id)
            require(isinstance(activated, dict) and activated.get('status') == 'active'
                    and all(activated.get(key) == owner.get(key)
                            for key in ('id', 'email', 'login_type', 'roles')))
            owner = activated
        state = self.c.coder.call('GET', '/workspacebuilds/' + build_id + '/state')
        require(isinstance(state, dict) and isinstance(state.get('resources'), list))
        agents = [instance.get('attributes') for resource in state['resources']
                  if isinstance(resource, dict) and resource.get('type') == 'coder_agent' and resource.get('name') == 'main'
                  for instance in resource.get('instances', []) if isinstance(instance, dict)]
        require(len(agents) == 1 and isinstance(agents[0], dict))
        token = agents[0].get('token')
        require(isinstance(token, str) and re.fullmatch(r'[A-Za-z0-9_-]{20,256}', token))
        # A build/owner change while fetching its state must not feed stale
        # secrets into guest configuration. The bootstrap binding checks again.
        latest = self.c.coder.call('GET', '/workspaces/' + workspace_id)
        latest_owner = self.c.coder.call('GET', '/users/' + owner_id)
        require(isinstance(latest, dict) and isinstance(latest_owner, dict)
                and all(latest.get(key) == workspace.get(key) for key in ('id', 'owner_id', 'template_id', 'name', 'deleted'))
                and isinstance(latest.get('latest_build'), dict)
                and all(latest['latest_build'].get(key) == build.get(key) for key in ('id', 'workspace_id', 'status'))
                and (latest['latest_build'].get('job') or {}).get('status') == 'succeeded'
                and all(latest_owner.get(key) == owner.get(key) for key in ('id', 'email', 'status', 'login_type', 'roles'))
                and self.c.verify.identity(owner_token) == (user, email))
        with self.c.lock:
            current = self._record(user, email)
            require(current.get('billingIdentity') == identity
                    and current.get('billingCompute') == record.get('billingCompute')
                    and current.get('generation') == record.get('generation'))
        return ProvisioningResult({'action': 'continue'}, token)

    def _intent(self, record):
        current = record.get('operation')
        require(current is None or isinstance(current, dict))
        if current is not None and current.get('kind') != 'billing-identity':
            return None
        owner, workspace = record.get('coderOwnerId'), record.get('workspaceId')
        from workspace_trial_reentry import context
        returned = context(record,self.c.configuration['billingControllerId']) if record.get('billingTrialReturn') is not None else None
        require((owner is None) == (workspace is None) or returned is not None
                and owner == returned['coderOwnerId'] and workspace is None)
        if owner is not None:
            identifier(owner)
            if workspace is not None: identifier(workspace)
        expected = {'kind': 'billing-identity', 'templateId': self.template_id, 'userId': record['userId'],
                    'email': record['email'], 'ownerId': owner, 'workspaceId': workspace}
        if current is not None:
            require(set(current) == set(expected) | {'id'}
                    and all(current[key] == value for key, value in expected.items()))
            identifier(current['id'])
            return deepcopy(current)
        intent = dict(expected, id=str(uuid4()))
        record['operation'] = intent
        self.c.save_billing_identity(record, None)
        return intent

    def launch(self, user, email, owner_token):
        # Provider identity precedes metadata creation, including retries. The
        # browser cannot choose a workspace, a Coder owner or a deployment.
        require(self.c.verify.identity(owner_token) == (user, email))
        from workspace_cloud_availability import require_available
        require_available(self.c)
        with self.c.lock:
            pending = self._record(user, email).get('operation') or {}
        if pending.get('kind') == 'billing-warm':
            from workspace_warm_pool_handoff import WarmHandoff
            # Consume every already-complete phase in this pass; Azure-pending
            # phases still return 'wait' and are observed on the next request.
            return ProvisioningResult(WarmHandoff(self.power).advance_ready(user))
        with self.c.lock:
            record = self._record(user, email)
            operation = record.get('operation')
            if operation and operation.get('kind') == 'billing-power':
                return ProvisioningResult(self.power.tick(user))
            if operation and operation.get('kind') in {'billing-disk-grow','billing-compute-change'}:
                return ProvisioningResult(self.power.launch(user,owner_token))
            if operation and operation.get('kind') in {'billing-bootstrap', 'billing-software', 'billing-activation'}:
                resume = {'billing-bootstrap': 'bootstrap', 'billing-software': 'verify-software', 'billing-activation': 'activate'}[operation['kind']]
            else:
                resume = None
            if operation and resume is None and operation.get('kind') not in {'billing-identity', 'billing-disk'}:
                return ProvisioningResult({'action': 'wait'})
        if resume is not None:
            credentials = self.credentials(user, email, owner_token)
            return ProvisioningResult({'action': resume}, credentials.agent_token)
        if operation and operation.get('kind') == 'billing-disk':
            return ProvisioningResult(self.capture_disk(user, email))
        try:
            offer = self.client.provisioning_offer(owner_token)
        except BillingDenied:
            return ProvisioningResult({'action': 'denied'})
        except BillingUnavailable:
            return ProvisioningResult({'action': 'wait'})
        require(isinstance(offer, dict) and offer.get('account_id') == user and infrastructure(offer)
                and offer['resource'] in self.sizes)
        identifier(offer.get('assignment_id'))
        with self.c.lock:
            record = self._record(user, email)
            intent = self._intent(record)
            if intent is None:
                return ProvisioningResult({'action': 'wait'})
            replacement = {}
            if intent['ownerId'] is not None and intent['workspaceId'] is None:
                from workspace_trial_reentry import context
                returned = context(record,self.c.configuration['billingControllerId'])
                require(returned is not None)
                replacement['retired_workspace'] = returned['binding']['workspace_id']
        # Coder metadata operations may wait for a build. Do not hold the
        # controller-wide financial lock while that provider is pending.
        owner, workspace, agent_token = self.c.coder.workspace(user, email, self.template_id,
            expected_owner=intent['ownerId'], expected_workspace=intent['workspaceId'], **replacement)
        require(isinstance(owner, dict) and owner.get('email', '').casefold() == email
                and owner.get('status') == 'active' and owner.get('login_type') == 'oidc'
                and isinstance(owner.get('roles'), list)
                and all(isinstance(role, dict) and role.get('name') not in {'owner','user-admin','template-admin'} for role in owner['roles']))
        owner_id = identifier(owner.get('id'))
        require(isinstance(workspace, dict) and workspace.get('owner_id') == owner_id
                and workspace.get('template_id') == self.template_id and workspace.get('name') == 'integration-workspace'
                and workspace.get('deleted') is False)
        workspace_id = identifier(workspace.get('id'))
        build = workspace.get('latest_build')
        require(isinstance(build, dict) and build.get('workspace_id') == workspace_id
                and isinstance(build.get('job'), dict) and build['job'].get('status') == 'succeeded')
        identifier(build.get('id'))
        require((intent['ownerId'] is None or intent['ownerId'] == owner_id)
                and (intent['workspaceId'] is None or intent['workspaceId'] == workspace_id))
        username = owner.get('username')
        require(isinstance(username, str) and re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', username))
        host = 'editorlm--integration-workspace--' + username + '.' + self.target.workspace_domain
        require(len(host) <= 253 and len(host.split('.')[0]) <= 63
                and isinstance(agent_token, str) and re.fullmatch(r'[A-Za-z0-9_-]{20,256}', agent_token))
        with self.c.lock:
            record = self._record(user, email)
            record['operation'] = None
            self.c.save_billing_identity(record, intent, binding={
                'workspaceId': workspace_id, 'coderOwnerId': owner_id, 'url': 'https://' + host + '/'})
        # Coder preparation is not an authorization cache. Recheck the owner
        # after a slow build, then the signed offer/bind/admission path rechecks
        # account rights before reserving or issuing any Azure operation.
        require(self.c.verify.identity(owner_token) == (user, email))
        decision = self.power.launch(user, owner_token)
        if decision.get('action') == 'continue' and decision.get('allow_new_work') is True:
            decision = self.capture_disk(user, email)
        return ProvisioningResult(decision, agent_token)

    def capture_disk(self, user, email):
        decision = self.power.tick(user)
        if decision.get('allow_new_work') is not True:
            return decision
        with self.c.lock:
            record = self._record(user, email)
            compute = record['billingCompute']
            if record.get('billingDiskInstance') == compute['instanceId']:
                # This is a bootstrap handoff, never permission to open the UI.
                disk_binding(record, restore=True)
                return decision if record.get('bootstrapped') is True else {'action': 'bootstrap'}
            operation = record.get('operation')
            if operation is not None and operation.get('kind') != 'billing-disk':
                return {'action': 'wait'}
            proof = self.power.observer(record)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True:
                return {'action': 'wait'}
            identifier(compute.get('azureVmId')); identifier(compute.get('azureDiskUniqueId'))
            restoring = record.get('diskContract') == 1
            binding = disk_binding(record, restore=True) if restoring else disk_binding({
                'userId': user, 'workspaceId': record['workspaceId'], 'diskUniqueId': compute['azureDiskUniqueId'],
                'diskId': documents_disk_id(record,self.c.configuration)})
            expected = {'kind': 'billing-disk', 'instanceId': compute['instanceId'], 'azureVmId': compute['azureVmId'],
                        'binding': binding, 'restore': restoring}
            if operation is None:
                operation = dict(expected, id=str(uuid4()))
                record['operation'] = operation
                self.c.save_billing_disk(record, None)
            else:
                require(set(operation) == set(expected) | {'id'}
                        and all(operation[key] == value for key, value in expected.items()))
                identifier(operation['id'])
        # The guest contract is locked, idempotent and metadata-only. A lost
        # reply retries the same binding while the shared fence prevents a
        # rebuild or disk replacement. Hour renewal continues independently.
        output = self.c.azure.command(compute['vmName'], disk_binding_script(binding, restore=restoring, first_project=not restoring))
        receipt = disk_binding_result(output, binding, restore=restoring)
        with self.c.lock:
            current = self._record(user, email)
            require(current['billingCompute'] == compute)
            proof = self.power.observer(current)
            if proof['power'] != 'running' or proof['infrastructure_terminal'] is not True:
                return {'action': 'wait'}
            current['operation'] = None
            self.c.save_billing_disk(current, operation, binding=receipt)
        return {'action': 'bootstrap'}
