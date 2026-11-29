// Embedded in the pinned workbench's send and retry actions by build_gate.py.
// Returning true keeps the draft in the input and stops this dispatch.
async function promptForCopilotAccount(widget) {
  if (widget.viewModel?.sessionResource.scheme !== 'vscode-chat-session' || widget.viewOptions.submitHandler) return false;
  const account = widget.chatEntitlementService;
  const signedOut = widget.contextKeyService.getContextKeyValue('chatEntitlementSignedOut');
  const canSignUp = widget.contextKeyService.getContextKeyValue('chatPlanCanSignUp');
  if (!signedOut && !canSignUp) return false;
  const {hidden, disabled, disabledInWorkspace, untrusted} = account.sentiment;
  if (hidden || disabledInWorkspace || untrusted) return false;
  const vendor = widget.input.selectedLanguageModel.get()?.metadata.vendor;
  if (vendor ? vendor !== 'copilot' : account.hasByokModels) return false;
  if (disabled && !(await widget.commandService.executeCommand('_editorlm.copilotAvailableForSignIn'))) return false;
  if (!widget.editorlmAccountPrompt) {
    widget.editorlmAccountPrompt = widget.commandService.executeCommand(signedOut
      ? 'workbench.action.chat.triggerSetupForceSignIn'
      : 'workbench.action.chat.triggerSetup').finally(() => { widget.editorlmAccountPrompt = undefined; });
  }
  await widget.editorlmAccountPrompt;
  return true;
}
