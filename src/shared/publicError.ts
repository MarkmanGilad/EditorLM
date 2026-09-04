const publicMessages: Record<string, string> = {
  internal_error: "EditorLM could not complete the request. Review the local diagnostics and retry.",
  tool_error: "The EditorLM tool request failed. Review the local diagnostics and retry.",
  bridge_error: "EditorLM local tools are unavailable. Reopen VS Code and retry.",
  bridge_unauthorized: "EditorLM refused an unauthenticated local-tool request.",
  workspace_mismatch: "This EditorLM connection belongs to a different project.",
  multi_root_workspace_unsupported: "Open each EditorLM project in its own VS Code window.",
  workspace_trust_required: "Trust this project before using EditorLM tools.",
  capability_provider_not_enabled: "This agent is not enabled for this project. Open EditorLM setup.",
  capability_project_not_configured: "This folder is not configured for EditorLM. Open setup.",
  capability_state_repair_required: "The project capability state is damaged or inconsistent. Open setup and run Repair.",
  usage_consent_required: "Complete the EditorLM installation acknowledgements before using this tool.",
  invalid_tool_request: "The EditorLM tool arguments are invalid.",
};

/** Return only an allow-listed message. Arbitrary exception text and local paths stay local. */
export function publicError(error: unknown, fallbackCode: string): { code: string; message: string } {
  const candidate = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : fallbackCode;
  const code = /^[a-z][a-z0-9_]{2,79}$/.test(candidate) ? candidate : fallbackCode;
  return { code, message: publicMessages[code] ?? publicMessages[fallbackCode] ?? publicMessages.internal_error };
}
