"""Dual authentication for provisioning; this module has no database authority.

The controller credential proves the infrastructure caller. The owner's separate
short-lived token is verified by the new deployment's existing AuthProvider.
Neither caller-supplied account IDs nor decoded, unverified JWT claims qualify.
"""
from dataclasses import dataclass
import re

from account_deployment import AccountDeployment
from auth_provider import AuthProvider, AuthFault
from machine_billing import MachineControllers, identifier


class ProvisioningRejected(Exception):
    pass


class ProvisioningUnavailable(Exception):
    pass


@dataclass(frozen=True)
class VerifiedProvisioningIdentity:
    controller_id: str
    account_id: str


class MachineProvisioningAuth:
    def __init__(self, controllers, provider, deployment):
        if (not isinstance(controllers, MachineControllers) or not isinstance(provider, AuthProvider)
                or not isinstance(deployment, AccountDeployment) or deployment.name != 'credits-new-azure'
                or provider.auth_url != deployment.supabase_origin + '/auth/v1'
                or provider.web_origin != deployment.web_origin):
            raise ValueError('machine_provisioning_configuration_invalid')
        self.controllers, self.provider = controllers, provider
        self.audience=deployment.project_ref+':'+deployment.web_origin

    def authenticate(self, controller_authorization, owner_authorization):
        controller = self.controllers.authenticate(controller_authorization)
        if controller is None:
            raise ProvisioningRejected('machine_provisioning_not_allowed')
        if (not isinstance(owner_authorization, str)
                or not re.fullmatch(r'Bearer [A-Za-z0-9_.-]{30,8192}', owner_authorization)):
            raise ProvisioningRejected('machine_provisioning_not_allowed')
        try:
            user = self.provider.verified_user(owner_authorization[7:])
        except AuthFault as error:
            if error.code == 'authentication_rejected':
                raise ProvisioningRejected('machine_provisioning_not_allowed') from None
            raise ProvisioningUnavailable('machine_provisioning_unavailable') from None
        try:
            account = identifier(user['id'])
        except (ValueError, KeyError, TypeError, AttributeError):
            raise ProvisioningUnavailable('machine_provisioning_unavailable') from None
        # Tokens are not returned, logged, persisted or passed to the registry.
        return VerifiedProvisioningIdentity(controller, account)
