import { ManagedServiceUnavailableError, managedServiceOutageMessage } from "../gateway/managedServiceTransport.js";

const publicMessages: Record<string, string> = {
  project_workflow_too_large: "The complete EditorLM workflow exceeds its delivery limit. Contact the operator; no instructions were truncated.",
  guidance_line_too_long: "EditorLM guidance exceeds its line limit. Contact the operator; no partial guidance was delivered.",
  guidance_digest_invalid: "EditorLM rejected guidance whose integrity check failed. Retry loading it.",
  source_registration_failed: "EditorLM could not register this source. Check that the local file is available and retry.",
  source_not_registered: "The source is not registered yet. Retry extraction to register the local file first.",
  source_identity_unresolved: "Resolve the source identity before extraction; existing records and approvals have been preserved.",
  navigation_cursor_stale: "Restart the requested schedule list without cursor, then follow its new nextCursor values unchanged.",
  skill_binding_stale: "Call get_skill(name) again to reload this core, then retry its reference request with the returned version.",
  skill_reference_not_found: "Use only reference IDs declared by the loaded core.",
  skill_reference_not_declared: "This reference is not declared by the selected core. Use its declared IDs only.",
  invalid_reference_ids: "Request a nonempty ordered list of unique reference IDs declared by the loaded core.",
  managed_service_update_required: "The EditorLM service is returning guidance older than this client's tool contract. Contact the EditorLM operator to update the matching guidance or capability release, then retry. Do not use the obsolete instructions; existing project data is unchanged.",
  internal_error: "EditorLM could not complete the request. Retry, and contact support if the problem continues.",
  tool_error: "The EditorLM tool request failed. Retry, and contact support if the problem continues.",
  bridge_error: "The EditorLM operation failed. Check its status before retrying; the cause could not be determined.",
  registry_busy: "The source registry is busy. Wait for the current operation, then retry; existing processing results are preserved.",
  bridge_unauthorized: "EditorLM refused an unauthenticated local-tool request.",
  workspace_mismatch: "This EditorLM connection belongs to a different project.",
  multi_root_workspace_unsupported: "Open each EditorLM project in its own VS Code window.",
  workspace_trust_required: "Trust this project before using EditorLM tools.",
  capability_provider_not_enabled: "This agent is not connected to EditorLM in this project. You can work with it directly, but EditorLM tools and managed skills are unavailable. Open EditorLM settings and select this agent to connect it.",
  capability_project_not_configured: "This folder is not configured for EditorLM. Open setup.",
  capability_state_repair_required: "The project capability state is damaged or inconsistent. Open setup and run Repair.",
  usage_consent_required: "Complete the EditorLM installation acknowledgements before using this tool.",
  issue_report_not_found: "The report is unavailable in this session. No new submission was made.",
  issue_report_changed: "The summary changed. Prepare a new report for review.",
  issue_report_busy: "A problem report is already awaiting a decision.",
  issue_report_limit: "Cancel unused report drafts before preparing another.",
  invalid_tool_request: "The EditorLM tool arguments are invalid.",
  editorlm_registration_busy: "Another EditorLM registration change is running. Wait briefly and retry.",
  editorlm_account_refresh_busy: "Another VS Code window is refreshing the EditorLM account. Wait briefly and retry.",
  editorlm_account_refresh_timeout: "EditorLM account refresh timed out. Check the connection and retry.",
  editorlm_account_session_timeout: "The editor did not respond while reading the EditorLM sign-in session. Open its browser tab and retry.",
  registration_inventory_invalid: "EditorLM registration ownership data is invalid. Preserve it and contact support before resetting registrations.",
  capability_entitlement_required: "Your account no longer has access to this package. Review access in EditorLM: Manage Capabilities; retained files have not been deleted.",
  entitlement_required: "No active EditorLM plan. Open My Account to request an extension. Local files and existing results are preserved.",
  allowance_exhausted: "No embedding tokens available. Open My Account to request more. Local files and existing results are preserved.",
  skill_entitlement_required: "An active plan and managed-skill access are required. Check My Account or contact EditorLM support. Local files are preserved.",
};

const hebrewBillingMessages: Record<string, string> = {
  editorlm_account_session_timeout: "העורך לא השיב לקריאת ההתחברות ל-EditorLM. פתח את לשונית העורך בדפדפן ונסה שוב.",
  entitlement_required: "אין תוכנית EditorLM בתוקף. פתח את החשבון שלי לבקשת הארכה. הקבצים והתוצאות הקיימים נשמרים.",
  allowance_exhausted: "אין טוקני הטמעה זמינים. פתח את החשבון שלי לבקשת תוספת. הקבצים והתוצאות הקיימים נשמרים.",
  skill_entitlement_required: "נדרשות תוכנית בתוקף והרשאה לכישורים מנוהלים. בדוק את החשבון שלי או פנה לתמיכה. הקבצים המקומיים נשמרים.",
};

/** Return curated EditorLM guidance while keeping arbitrary exception text and local paths private. */
export function publicError(error: unknown, fallbackCode: string, locale = "en"): { code: string; message: string } {
  if (error instanceof ManagedServiceUnavailableError) {
    return { code: error.code, message: managedServiceOutageMessage(error.operation, locale) };
  }
  const candidate = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : error instanceof Error && Object.hasOwn(publicMessages, error.message) ? error.message : fallbackCode;
  const code = /^[a-z][a-z0-9_]{2,79}$/.test(candidate) ? candidate : fallbackCode;
  const authored = typeof error === "object" && error !== null && "publicMessage" in error && error.publicMessage === true &&
    "message" in error && typeof error.message === "string" && error.message.length > 0 && error.message.length <= 1_000 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(error.message);
  return {
    code,
    message: (locale === "he" ? hebrewBillingMessages[code] : undefined) ?? (authored && ["bridge_error", "tool_error", "internal_error"].includes(code) ? String(error.message) : publicMessages[code]) ?? (authored ? String(error.message) : `EditorLM request failed (${code}).`),
  };
}

/** Local diagnostics only; never retain exception messages, paths or stacks. */
export function fallbackErrorDiagnostic(error: unknown, fallbackCode: string, phase: unknown): { errorClass: string; code: string; phase: string } | undefined {
  const failure = publicError(error, fallbackCode);
  if (failure.code !== fallbackCode && failure.message !== `EditorLM request failed (${failure.code}).`) return undefined;
  const value = error as { name?: unknown; code?: unknown } | null;
  const identifier = (input: unknown, fallback: string) => typeof input === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(input) ? input : fallback;
  return { errorClass: identifier(value?.name, "UnknownError"), code: identifier(value?.code, "unclassified"), phase: identifier(phase, "bridge_dispatch") };
}
