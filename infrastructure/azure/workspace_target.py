"""Operator-selected deployment boundaries; never accept targets from user requests."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Target:
    scope: str
    gallery: str
    control_origin: str
    workspace_domain: str
    location: str = 'israelcentral'


TARGETS = {
    'production': Target(
        '/subscriptions/0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce/resourceGroups/rg-editorlm-cloud-pilot',
        'editorlmGallery', 'https://cloud.editorlm.com', 'workspaces.editorlm.com'),
    'dedicated-test': Target(
        '/subscriptions/c05ec920-9a4d-4735-a244-dea788a58964/resourceGroups/rg-editorlm-test-ilc',
        'editorlmTestGallery', 'https://test-cloud.editorlm.com', 'test-workspaces.editorlm.com'),
}


def target(configuration=None):
    name = (configuration or {}).get('deploymentTarget', 'production')
    if not isinstance(name, str) or name not in TARGETS:
        raise ValueError('workspace_target_invalid')
    return TARGETS[name]
