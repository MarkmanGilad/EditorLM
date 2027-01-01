import { agentHosts, agentHostIds, copilotAgentHost, isAgentHost } from "../core/agentHosts.js";
import type { AgentHost } from "../capabilities/projectState.js";
import type { CapabilitySetupSelection } from "../capabilities/manager.js";
import { capabilityLabel, type CapabilityRelease } from "../capabilities/contracts.js";

const messages: Record<string, [string, string]> = {
  capability_setup_selection_unavailable: ["Some saved choices are no longer available. Review your choices and continue.", "חלק מהבחירות השמורות אינן זמינות כעת. בדוק את הבחירות והמשך."],
  capability_dependency_conflict: ["The requested package versions are incompatible. Contact EditorLM support to resolve package compatibility before retrying.", "גרסאות החבילות המבוקשות אינן תואמות זו לזו. יש לפנות לתמיכת EditorLM להסדרת התאימות לפני ניסיון נוסף."],
  copilot_mcp_provider_unavailable: ["This VS Code version cannot register the EditorLM Copilot server. Update VS Code or choose another assistant.", "גרסת VS Code הזו אינה יכולה לרשום את שרת EditorLM עבור Copilot. עדכן את VS Code או בחר סוכן אחר."],
  copilot_unavailable: ["GitHub Copilot needs setup in this VS Code profile. Choose Set up Copilot to open the built-in setup and sign in if prompted. Other selected assistants continue installing. VS Code controls availability and organizational policy.", "GitHub Copilot דורש הגדרה בפרופיל VS Code הזה. בחר ״הגדר את Copilot״ והתחבר אם תתבקש. התקנת הסוכנים האחרים ממשיכה."],
  codex_mcp_verification_failed: ["Codex is installed, but its saved EditorLM tool settings could not be verified. See Installation details and try again.", "Codex מותקן, אך הגדרות כלי EditorLM שנשמרו לא עברו בדיקה. פתח את פרטי ההתקנה ונסה שוב."],
  node_runtime_unavailable: ["EditorLM could not find a working local Node.js runtime with SQLite support. See Installation details.", "EditorLM לא מצא סביבת Node.js מקומית פעילה עם תמיכה ב־SQLite. פתח את פרטי ההתקנה."],
  project_folder_invalid: ["Choose a local project folder.", "יש לבחור תיקיית פרויקט מקומית."],
  project_folder_protected: ["Choose a separate folder for this project, outside application and system folders.", "בחר תיקייה נפרדת לפרויקט, מחוץ לתיקיות המערכת והאפליקציה."],
  project_folder_not_empty: ["This folder already contains files. Choose a new or empty folder for this test.", "בתיקייה הזו כבר יש קבצים. בחר תיקייה חדשה או ריקה לפרויקט."],
  client_update_required: ["Update EditorLM before installing this package.", "יש לעדכן את EditorLM לפני התקנת החבילה."],
  capability_release_revoked: ["This package version was revoked. Refresh the catalog for an available version.", "גרסת החבילה בוטלה. יש לרענן את הקטלוג לבחירת גרסה זמינה."],
  capability_entitlement_required: ["Your account does not have access to this package.", "לחשבון שלך אין הרשאה לחבילה הזו."],
  skill_entitlement_required: ["An active plan and managed-skill access are required. Check My Account or contact EditorLM support. Your local files are preserved.", "נדרשות תוכנית בתוקף והרשאה לכישורים מנוהלים. בדוק את החשבון שלי או פנה לתמיכה. הקבצים המקומיים נשמרים."],
  skill_rate_limited: ["Too many requests. Wait briefly and retry.", "נשלחו בקשות רבות מדי. יש להמתין מעט ולנסות שוב."],
  capability_release_unavailable: ["This package version is unavailable. Refresh the catalog.", "גרסת החבילה אינה זמינה. יש לרענן את הקטלוג."],
  capability_release_not_found: ["This package version was not found. Refresh the catalog.", "גרסת החבילה לא נמצאה. יש לרענן את הקטלוג."],
  capability_target_incompatible: ["This package is not compatible with this computer or client version.", "החבילה אינה תואמת למחשב או לגרסת היישום."],
  capability_not_authorized: ["Access was denied. Check your EditorLM account permissions.", "הגישה נדחתה. יש לבדוק את הרשאות חשבון EditorLM."],
  capability_service_unavailable: ["The service is unavailable. Try again later.", "השירות אינו זמין. יש לנסות שוב מאוחר יותר."],
  capability_consent_required: ["Complete workspace trust and EditorLM usage consent first.", "יש לאשר תחילה את האמון בסביבת העבודה ואת תנאי השימוש של EditorLM."],
  capability_account_unavailable: ["Sign in to EditorLM again.", "יש להתחבר מחדש לחשבון EditorLM."],
  capability_account_changed: ["The EditorLM account changed during this operation. Sign in with the approving account and retry.", "חשבון EditorLM השתנה במהלך הפעולה. יש להתחבר לחשבון שאישר אותה ולנסות שוב."],
  capability_local_folder_required: ["Open one local project folder per VS Code window.", "יש לפתוח תיקיית פרויקט מקומית אחת בכל חלון VS Code."],
  capability_provider_required: ["Select at least one supported agent.", "יש לבחור לפחות סוכן נתמך אחד."],
  capability_ready_provider_required: ["Another assistant must have a valid local EditorLM tool configuration before removing this one.", "לפני הסרת הסוכן הזה יש לוודא שלסוכן אחר יש הגדרת כלי EditorLM תקינה."],
  capability_agent_connection_required: ["EditorLM has not yet received a tool connection from every selected assistant. Reload this VS Code window once, open the listed assistant panels, and approve EditorLM if prompted. Then check again. You do not need to sign out or reinstall.", "EditorLM has not yet received a tool connection from every selected assistant. Reload this VS Code window once, open the listed assistant panels, and approve EditorLM if prompted. Then check again. You do not need to sign out or reinstall."],
  provider_installation_pending: ["Some assistants need attention. Follow the instructions beside each pending assistant. Verified assistants are available. Reload VS Code if requested, then choose Try again to retry only the pending installations.", "חלק מהסוכנים דורשים פעולה נוספת. פעל לפי ההנחיה שליד כל סוכן ממתין. אפשר להשתמש בסוכנים שנבדקו. אם נדרשת טעינה מחדש, טען את VS Code ובחר ״נסה שוב״."],
  capability_installation_failed: ["We couldn’t finish the installation. Try again. If it keeps failing, contact EditorLM support.", "לא הצלחנו להשלים את ההתקנה. נסה שוב. אם התקלה חוזרת, פנה לתמיכת EditorLM."],
  medical_source_identity_unavailable: ["EditorLM could not verify the medical committees package installed in this project. Open Settings in the EditorLM panel, expand Reinstall, and click Reinstall to repair the installed packages. Then reopen the project.", "EditorLM לא הצליח לאמת את חבילת הוועדות הרפואיות המותקנת בפרויקט. פתח הגדרות בפאנל EditorLM, הרחב את הסעיף התקנה מחדש ולחץ על התקנה מחדש לתיקון החבילות המותקנות. לאחר מכן פתח את הפרויקט מחדש."],
  medical_source_integrity_invalid: ["The medical committees package in this project contains a regulations file that does not match the verified package. Open Settings in the EditorLM panel, expand Reinstall, and click Reinstall to repair the installed packages. Then reopen the project.", "קובץ התקנות בחבילת הוועדות הרפואיות בפרויקט אינו תואם לחבילה המאומתת. פתח הגדרות בפאנל EditorLM, הרחב את הסעיף התקנה מחדש ולחץ על התקנה מחדש לתיקון החבילות המותקנות. לאחר מכן פתח את הפרויקט מחדש."],
  medical_source_registration_failed: ["The regulations could not be registered under sources/regulations. Retry setup.", "לא ניתן לרשום את התקנות תחת sources/regulations. נסה שוב."],
  medical_source_collision: ["Existing files occupy both regulation source names. Preserve or rename them, then retry setup.", "קבצים קיימים תופסים את שני שמות קובץ התקנות. שמור אותם בשם אחר ונסה שוב."],
  capability_catalog_unavailable: ["We couldn’t load the available options. Check your internet connection and try again. Your choices are saved.", "לא הצלחנו לטעון את האפשרויות. בדוק את החיבור לאינטרנט ונסה שוב. הבחירות שלך נשמרו."],
  capability_platform_unavailable: ["Setup is not yet available for this workspace. Your choices are saved.", "ההקמה עדיין אינה זמינה לסביבת העבודה הזו. הבחירות שלך נשמרו."],
  capability_no_operation: ["There is no saved installation to resume. Review an installation first.", "אין התקנה שמורה להמשך. יש לסקור התקנה תחילה."],
  capability_not_ready: ["Install the selected packages first, then check connections.", "יש להתקין תחילה את החבילות שנבחרו ואז לבדוק חיבורים."],
  capability_request_invalid: ["Refresh the catalog and select available packages.", "יש לרענן את הקטלוג ולבחור חבילות זמינות."],
  capability_project_changed: ["The project setup changed. Reopen setup to read its current state.", "הגדרת הפרויקט השתנתה. יש לפתוח מחדש את ההגדרה כדי לקרוא את המצב העדכני."],
  capability_settings_changed: ["Project settings changed while this request was open. Close and reopen Settings, then review your changes again.", ""],
  capability_core_required: ["EditorLM core is required and cannot be disabled. Reopen Settings and try again.", ""],
  capability_provider_selection_conflict: ["A selected component requires an assistant that was not selected. Review the component and assistant selections together.", ""],
  capability_shared_host_unavailable: ["This project uses an assistant unavailable on this computer. Its shared choices were preserved. Manage them in the environment where that assistant is available.", "הפרויקט משתמש בסוכן שאינו זמין במחשב הזה. הבחירות המשותפות נשמרו. יש לנהל אותן בסביבה שבה הסוכן זמין."],
  capability_core_downgrade_blocked: ["The available package would replace a newer shared project version. No changes were applied. Contact EditorLM support.", "החבילה הזמינה תחליף גרסת פרויקט משותפת חדשה יותר. השינויים לא הוחלו. יש לפנות לתמיכת EditorLM."],
  capability_core_equivalence_unavailable: ["No authorized core package with matching skill declarations is available for this computer. Update EditorLM or contact support; project files are preserved.", "אין למחשב הזה חבילת ליבה מורשית עם הצהרות מיומנויות תואמות. יש לעדכן את EditorLM או לפנות לתמיכה; קובצי הפרויקט נשמרים."],
  capability_installation_busy: ["Another installation is running. Wait for it to finish.", "התקנה אחרת פועלת. יש להמתין לסיומה."],
  capability_skill_collision: ["A skill name conflicts with another package. Review the conflict before retrying.", "שם סקיל מתנגש בחבילה אחרת. יש לבדוק את ההתנגשות לפני ניסיון נוסף."],
  claude_router_collision: ["CLAUDE.md contains user changes. Move reusable instructions into user Skills/ or restore the managed file, then retry.", "הקובץ CLAUDE.md כולל שינויי משתמש. יש להעביר הוראות לשימוש חוזר אל ‎user Skills/‎ או לשחזר את הקובץ המנוהל, ואז לנסות שוב."],
  codex_router_collision: ["AGENTS.md contains user changes. Move reusable instructions into user Skills/ or restore the managed file, then retry.", "הקובץ AGENTS.md כולל שינויי משתמש. יש להעביר הוראות לשימוש חוזר אל ‎user Skills/‎ או לשחזר את הקובץ המנוהל, ואז לנסות שוב."],
  capability_skill_declaration_mismatch: ["The signed core skill declaration does not match the bundled envelopes. Update or repair EditorLM.", "הצהרת סקילי הליבה החתומה אינה תואמת למעטפות המצורפות. יש לעדכן או לתקן את EditorLM."],
  managed_skill_manifest_missing: ["Managed skill ownership data is missing. Run Repair before changing packages.", "נתוני הבעלות על הסקילים המנוהלים חסרים. יש להפעיל תיקון לפני שינוי חבילות."],
  capability_project_not_configured: ["This folder is not configured for EditorLM. Open setup.", "תיקייה זו אינה מוגדרת ל־EditorLM. יש לפתוח את ההגדרה."],
  capability_state_repair_required: ["The project and installed capability records do not match. Repair the selected capabilities before continuing.", "רישומי הפרויקט והיכולות המותקנות אינם תואמים. יש לתקן את היכולות שנבחרו לפני שממשיכים."],
  codex_mcp_ownership_conflict: ["Codex: EditorLM could not safely update its existing tool connection (MCP) in config.toml. Its ownership record is missing or does not match. Existing settings were preserved. This is not a Codex sign-in error. Ask EditorLM support to review the existing connection before retrying.", "הגדרות החיבור של קודקס נשמרו ללא שינוי. לא הצלחנו לוודא שהחיבור הקיים בקובץ config.toml נוצר על ידי EditorLM ונשאר כפי שהוגדר. מומלץ לפנות לתמיכה לפני ניסיון נוסף."],
  claude_mcp_registration_collision: ["The project's .mcp.json contains a different EditorLM entry. Preserve it and resolve the collision before retrying.", "בקובץ .mcp.json של הפרויקט קיים רישום EditorLM אחר. יש לשמור עליו ולפתור את ההתנגשות לפני ניסיון נוסף."],
  claude_mcp_recovery_conflict: ["Claude registration changed during recovery. Review .mcp.json locally, then retry.", "רישום Claude השתנה במהלך השחזור. יש לבדוק מקומית את .mcp.json ואז לנסות שוב."],
  claude_mcp_concurrent_edit: ["The project's .mcp.json changed during setup. Review the file and retry.", "הקובץ .mcp.json השתנה במהלך ההגדרה. יש לבדוק אותו ולנסות שוב."],
  claude_mcp_unsafe_file: ["EditorLM refused an unsafe or linked Claude configuration file.", "EditorLM סירב לקובץ תצורה לא בטוח או מקושר של Claude."],
  claude_mcp_receipt_invalid: ["Claude registration ownership data is damaged. Review the local project state before repair.", "נתוני הבעלות על רישום Claude פגומים. יש לבדוק את מצב הפרויקט המקומי לפני תיקון."],
  codex_mcp_recovery_conflict: ["Codex registration changed during recovery. Review the Codex config locally, then retry.", "רישום Codex השתנה במהלך השחזור. יש לבדוק מקומית את תצורת Codex ואז לנסות שוב."],
  codex_mcp_concurrent_edit: ["The Codex configuration changed during setup. Review it and retry.", "תצורת Codex השתנתה במהלך ההגדרה. יש לבדוק אותה ולנסות שוב."],
  codex_mcp_receipt_invalid: ["Codex registration ownership data is damaged. Review the local registration state before repair.", "נתוני הבעלות על רישום Codex פגומים. יש לבדוק את מצב הרישום המקומי לפני תיקון."],
  editorlm_registration_busy: ["Another EditorLM registration change is running. Wait, or use repair after a crashed process.", "מתבצע שינוי אחר ברישום EditorLM. יש להמתין, או להשתמש בתיקון לאחר קריסת תהליך."],
  editorlm_account_refresh_busy: ["Another VS Code window is refreshing the EditorLM account. Wait briefly and retry.", "חלון אחר של VS Code מרענן את חשבון EditorLM. יש להמתין מעט ולנסות שוב."],
  editorlm_account_refresh_timeout: ["EditorLM account refresh timed out. Check the connection and retry.", "תם הזמן שהוקצב לרענון חשבון EditorLM. יש לבדוק את החיבור ולנסות שוב."],
  registration_inventory_invalid: ["EditorLM registration ownership data is invalid. Preserve it and contact support before resetting registrations.", "נתוני הבעלות על רישומי EditorLM אינם תקינים. יש לשמור אותם ולפנות לתמיכה לפני איפוס הרישומים."],
  capability_done: ["Local tools and MCP settings verified. Your assistant panel is open on the right; sign in there if prompted.", "הכלים מוכנים. חלון השיחה פתוח בצד. אם תתבקש, התחבר שם לחשבון שלך."],
};

/** Never display arbitrary exception text in the setup surface. */
export function capabilityMessage(code: unknown, locale: string): string {
  const key = typeof code === "string" ? code : code instanceof Error ? code.message : "";
  if (key.includes("\n")) return [...new Set(key.split("\n").map(item => capabilityMessage(item, locale)))].join("\n\n");
  const check = /^setup_check:([^:]+):(extension|configuration|runtime|timeout|initialize|tools|bridge|launcher)$/.exec(key);
  if (check && isAgentHost(check[1])) {
    const reason: Record<string, string> = {
      extension: "The VS Code extension is not installed or is not available in this window.",
      configuration: "The saved EditorLM MCP configuration is missing, changed, or does not match this installation. Existing settings were preserved.",
      launcher: "The EditorLM launcher for Claude could not start or complete its connection. On Windows, organizational PowerShell policy or endpoint protection may block it. Ask your administrator to permit the EditorLM launcher; do not disable security controls. Switching skill delivery to MCP does not bypass this launcher.",
      runtime: "The local EditorLM MCP runtime could not start. Its executable or required files may be missing.",
      timeout: "The local MCP check did not respond within 15 seconds.",
      initialize: "The local MCP server did not return a valid initialization response.",
      tools: "The local MCP server did not return all expected EditorLM tools.",
      bridge: "The local MCP server could not verify access to this project's EditorLM extension bridge.",
    };
    return `${agentHosts[check[1]].label}: ${reason[check[2]]} This is a local setup check, not an assistant sign-in check. Choose Check setup again to repeat the check; signing out will not fix it.`;
  }
  if (key === "capability_setup_check_failed") return "EditorLM could not verify the local tools and MCP configuration. Check setup again. Assistant sign-in is not part of this check.";
  const alias = ({ entitlement_required: "skill_entitlement_required", rate_limited: "skill_rate_limited", unauthenticated: "capability_account_unavailable" } as Record<string, string>)[key] ?? key;
  // Installation errors are English even when the surrounding interface is Hebrew.
  return (messages[alias] ?? messages.capability_installation_failed)[alias === "capability_done" && locale === "he" ? 1 : 0];
}

export function capabilityEffectMessage(effect: string, _locale: string): string {
  const id = agentHostIds.find(host => effect.startsWith(`provider:${host}:`));
  const host = id === undefined ? undefined : agentHosts[id].label;
  if (host && effect.includes(":configured-native-approval-pending")) return `${host}: EditorLM tool configuration was written during installation.`;
  if (host && effect.includes(":installation-or-configuration-started")) return `${host}: extension installation or tool configuration was started. This is a historical installation step, not the final check result.`;
  if (host && effect.endsWith(":disabled-in-project")) return `${host}: EditorLM tools were disabled for this project only; the extension was not uninstalled.`;
  if (effect.startsWith("asset-backup:")) return "EditorLM: a temporary local backup of managed files was created.";
  if (effect === "assets-and-installed-provider-extensions-retained") return "EditorLM: local package files and installed agent extensions were kept.";
  if (effect === "managed-rollback-requires-repair") return "EditorLM: automatic recovery could not finish. Some setup changes may remain. Preserve existing settings and ask EditorLM support to repair this installation.";
  if (effect === "managed-asset-cleanup-pending") return "EditorLM: temporary backup cleanup remains pending for repair.";
  return "EditorLM: an additional setup change was recorded in the local installation log.";
}

export function hostConsentText(hosts: AgentHost[], locale: string): string {
  const consent = {
    GitHub: locale === "he" ? "אני מאשר לחבר את כלי EditorLM ל־GitHub Copilot. תוכן שהסוכן קורא נשלח למודל דרך GitHub Copilot, והחיוב והמגבלות הם לפי המנוי שלי."
      : "I agree to connect EditorLM tools to GitHub Copilot. Content the agent reads is sent to the model through GitHub Copilot; charges and limits follow my subscription.",
    ChatGPT: locale === "he" ? "אני מאשר לחבר את כלי EditorLM ל־Codex. הוא משתמש בחשבון ChatGPT שלי ובמגבלות התוכנית שלי, ויבקש גם אישור חיבור משלו."
      : "I agree to connect EditorLM tools to Codex. It uses my ChatGPT account and plan limits, and will also ask for its own connection approval.",
    Claude: locale === "he" ? "אני מאשר לחבר את כלי EditorLM ל־Claude Code ב־VS Code. הוא משתמש בחשבון Claude שלי ובמגבלות התוכנית שלי, ויבקש גם אישור חיבור משלו."
      : "I agree to connect EditorLM tools to Claude Code in VS Code. It uses my Claude account and plan limits, and will also ask for its own connection approval.",
  };
  return hosts.map(host => consent[agentHosts[host].account]).join("\n\n");
}

export function assistantProgressText(step: string, percent: number | undefined, he: boolean): string {
  if (step === "audio") return he ? "התקנת רכיב הקול" : "Preparing audio support";
  if (step === "waiting") return he ? "ממתינים" : "Waiting";
  if (step === "connecting") return he ? "מתחברים" : "Connecting";
  if (step === "retrying") return he ? "מנסים שוב" : "Retrying";
  if (step === "verifying") return he ? "בודקים" : "Verifying";
  const text = step === "downloading" ? (he ? "מורידים" : "Downloading") :
    step === "retry-download" ? (he ? "מורידים שוב" : "Retrying download") :
    step === "extracting" ? (he ? "מחלצים" : "Extracting") : undefined;
  if (!text) return he ? "מתקינים" : "Installing";
  return percent !== undefined && Number.isInteger(percent) && percent >= 0 && percent <= 100 ? `${text} ${percent}%` : text;
}

/** Keep consent visible; exact versions and byte counts are optional detail. */
export function setupConfirmationText(plan: { releases: CapabilityRelease[]; totalBytes: number }, project: string, hosts: AgentHost[], locale: string, setup?: CapabilitySetupSelection, catalog: CapabilityRelease[] = []): { summary: string; details: string } {
  const he = locale === "he";
  const titles = plan.releases.map(release => capabilityLabel(release, locale).title);
  const removed = setup?.replace ? Object.keys(setup.replace.project.enabled).filter(id => !plan.releases.some(release => release.id === id)) : [];
  const removedTitles = removed.map(id => {
    const release = catalog.find(item => item.id === id);
    return release ? capabilityLabel(release, locale).title : agentHostIds.map(host => agentHosts[host]).find(host => host.providerId === id)?.label ?? id;
  });
  const settingsSummary = setup?.replace ? `${he ? "פעיל לאחר השינוי:" : "Active after changes:"}\n` : "";
  const languageName = (language: string) => he ? ({ English: "אנגלית", Hebrew: "עברית", French: "צרפתית" } as Record<string, string>)[language] ?? language : language;
  const ocrNames = (setup?.settings.ocrLanguages ?? []).map(code => {
    const common = ({ eng: "English", heb: "Hebrew", fra: "French" } as Record<string, string>)[code];
    const release = catalog.find(item => item.category === "ocr-language" && item.components.some(component => component.config?.language === code));
    return common ? languageName(common) : release ? capabilityLabel(release, locale).title : code;
  });
  const changes = setup?.replace ? `\n\n${he ? "יופסק השימוש בפרויקט:" : "Turn off in this project:"}\n${removedTitles.length ? removedTitles.map(title => `• ${title}`).join("\n") : he ? "אין רכיבים לביטול" : "None"}\n\n${he ? "שפת השיחה" : "Chat language"}: ${languageName(setup.settings.conversation)}\n${he ? "שפת המסמכים" : "Document language"}: ${languageName(setup.settings.artifact)}\n${he ? "שפות זיהוי מסמכים סרוקים" : "Scan recognition languages"}: ${ocrNames.join(", ")}\n${he ? "המסמכים והסוכנים המותקנים במחשב לא יימחקו. קבצי רכיבים שהושבתו נשמרים לשימוש חוזר." : "Documents and installed assistant extensions will not be deleted. Disabled component files are kept for reuse."}` : "";
  const size = plan.totalBytes === 0 ? (he ? "אין הורדה של קבצי חבילות" : "No package files to download")
    : `${(plan.totalBytes / 1_000_000).toLocaleString(he ? "he-IL" : "en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 })} MB`;
  const selected = process.env.EDITORLM_DESKTOP_SELECTED_AGENTS;
  const addingAssistant = process.env.EDITORLM_DESKTOP_SESSION_FILE && selected &&
    (setup?.hosts ?? hosts).some(host => host !== copilotAgentHost && !selected.split(",").includes(agentHosts[host].extensionId.toLowerCase()));
  const download = addingAssistant && plan.totalBytes === 0
    ? (he ? "ייתכן שתידרש הורדה של מאות מגה־בייט לתוספי הסוכנים שבחרת." : "The selected assistants may need a download of several hundred MB.")
    : `${he ? "קבצי החבילות" : "Package download"}: ${size}\n${he ? "הורדת סוכן, אם נדרשת, עשויה להיות גדולה יותר." : "An assistant download, if needed, may use additional data."}`;
  return {
    summary: `${setup?.partialSettingsSha256 ? (he ? "השלמת ההגדרה החלקית בתיקייה הקיימת. ההגדרות הקודמות נשמרות ברישום הפעולה והקבצים הקיימים נשמרים.\n\n" : "Complete partial setup in the existing folder. Previous settings are retained in the operation record and existing files are preserved.\n\n") : ""}${settingsSummary}${titles.map(title => `• ${title}`).join("\n")}${changes}\n\n${he ? "תיקיית הפרויקט" : "Project folder"}: \u2066${project}\u2069\n${download}${hosts.length ? `\n\n${hostConsentText(hosts, locale)}` : ""}`,
    details: plan.releases.map(release => `${release.id} · ${release.version}`).join("\n") +
      `\n${addingAssistant ? (he ? "קבצי החבילות בלבד · " : "Package files only · ") : ""}${plan.totalBytes.toLocaleString(he ? "he-IL" : "en-US")} ${he ? "בתים" : "bytes"}`,
  };
}
