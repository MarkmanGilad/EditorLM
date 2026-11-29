// Read-only query used when VS Code omits a globally disabled extension from
// the extension host. Keep its enablement choice until the user completes setup.
async function copilotAvailableForSignIn(workbench) {
  if (workbench.environmentService.disableExtensions === true ||
      workbench.configurationService.getValue('chat.disableAIFeatures') ||
      !workbench.contextKeyService.getContextKeyValue('chatEntitlementSignedOut')) return undefined;
  await workbench.extensionsWorkbenchService.queryLocal();
  const local = workbench.extensionsWorkbenchService.local.find(ext => ext.identifier.id.toLowerCase() === 'github.copilot-chat')?.local;
  const enablement = workbench.extensionEnablementService;
  // DisabledGlobally is 10 in the pinned workbench. Workspace, policy, trust,
  // environment and invalid-extension states are not eligible.
  if (local?.isBuiltin && local.isValid && enablement.getEnablementState(local) === 10 &&
      enablement.canChangeEnablement(local)) return local.manifest.version;
}
