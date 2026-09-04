import type { AgentHost } from "../capabilities/projectState.js";

const messages: Record<string, [string, string]> = {
  client_update_required: ["Update EditorLM before installing this package.", "יש לעדכן את EditorLM לפני התקנת החבילה."],
  capability_release_revoked: ["This package version was revoked. Refresh the catalog for an available version.", "גרסת החבילה בוטלה. יש לרענן את הקטלוג לבחירת גרסה זמינה."],
  capability_entitlement_required: ["Your account does not have access to this package.", "לחשבון שלך אין הרשאה לחבילה הזו."],
  skill_entitlement_required: ["Your account needs managed-skill access. Check its activation with EditorLM support.", "נדרשת הרשאת סקילס לחשבון. יש לבדוק את הפעלתו מול תמיכת EditorLM."],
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
  capability_ready_provider_required: ["Connect another agent before removing this one.", "יש לחבר סוכן אחר לפני הסרת הסוכן הזה."],
  capability_agent_connection_required: ["Sign in to the selected agents and approve their EditorLM connection, then check again.", "יש להתחבר לסוכנים שנבחרו, לאשר את חיבור EditorLM ולבדוק שוב."],
  provider_installation_pending: ["An agent installation is pending. Reload VS Code and retry. A configured agent has been retained; you can deselect the pending agent once another is connected.", "התקנת סוכן ממתינה. יש לטעון מחדש את VS Code ולנסות שוב. סוכן שהוגדר נשמר; ניתן לבטל את בחירת הסוכן הממתין לאחר שסוכן אחר מחובר."],
  capability_installation_failed: ["Installation failed. Retry, or review the EditorLM diagnostics if it fails again.", "ההתקנה נכשלה. נסה שוב; אם התקלה חוזרת, בדוק את האבחון של EditorLM."],
  capability_catalog_unavailable: ["Catalog unavailable. Retry; your unchanged draft selections are preserved.", "קטלוג התוספות אינו זמין. נסה שוב; בחירות הטיוטה שלא השתנו נשמרות."],
  capability_no_operation: ["There is no saved installation to resume. Review an installation first.", "אין התקנה שמורה להמשך. יש לסקור התקנה תחילה."],
  capability_not_ready: ["Install the selected packages first, then check connections.", "יש להתקין תחילה את החבילות שנבחרו ואז לבדוק חיבורים."],
  capability_request_invalid: ["Refresh the catalog and select available packages.", "יש לרענן את הקטלוג ולבחור חבילות זמינות."],
  capability_project_changed: ["The project setup changed. Reopen setup to read its current state.", "הגדרת הפרויקט השתנתה. יש לפתוח מחדש את ההגדרה כדי לקרוא את המצב העדכני."],
  capability_installation_busy: ["Another installation is running. Wait for it to finish.", "התקנה אחרת פועלת. יש להמתין לסיומה."],
  capability_skill_collision: ["A skill name conflicts with another package. Review the conflict before retrying.", "שם סקיל מתנגש בחבילה אחרת. יש לבדוק את ההתנגשות לפני ניסיון נוסף."],
  claude_router_collision: ["A user-owned CLAUDE.md conflicts with setup. Preserve it and resolve the conflict before retrying.", "קובץ CLAUDE.md של המשתמש מתנגש בהגדרה. יש לשמור עליו ולפתור את ההתנגשות לפני ניסיון נוסף."],
  codex_router_collision: ["A user-owned AGENTS.md conflicts with setup. Preserve it and resolve the conflict before retrying.", "קובץ AGENTS.md של המשתמש מתנגש בהגדרה. יש לשמור עליו ולפתור את ההתנגשות לפני ניסיון נוסף."],
  capability_skill_declaration_mismatch: ["The signed core skill declaration does not match the bundled envelopes. Update or repair EditorLM.", "הצהרת סקילי הליבה החתומה אינה תואמת למעטפות המצורפות. יש לעדכן או לתקן את EditorLM."],
  managed_skill_manifest_missing: ["Managed skill ownership data is missing. Run Repair before changing packages.", "נתוני הבעלות על הסקילים המנוהלים חסרים. יש להפעיל תיקון לפני שינוי חבילות."],
  capability_project_not_configured: ["This folder is not configured for EditorLM. Open setup.", "תיקייה זו אינה מוגדרת ל־EditorLM. יש לפתוח את ההגדרה."],
  capability_state_repair_required: ["The project and installed capability records do not match. Repair the selected capabilities before continuing.", "רישומי הפרויקט והיכולות המותקנות אינם תואמים. יש לתקן את היכולות שנבחרו לפני שממשיכים."],
  codex_mcp_ownership_conflict: ["An existing Codex MCP entry is not owned by this installation. Review its ownership before retrying.", "רישום MCP קיים של Codex אינו שייך להתקנה הזו. יש לבדוק את הבעלות עליו לפני ניסיון נוסף."],
  claude_mcp_registration_collision: ["The project's .mcp.json contains a different EditorLM entry. Preserve it and resolve the collision before retrying.", "בקובץ .mcp.json של הפרויקט קיים רישום EditorLM אחר. יש לשמור עליו ולפתור את ההתנגשות לפני ניסיון נוסף."],
  claude_mcp_recovery_conflict: ["Claude registration changed during recovery. Review .mcp.json locally, then retry.", "רישום Claude השתנה במהלך השחזור. יש לבדוק מקומית את .mcp.json ואז לנסות שוב."],
  claude_mcp_concurrent_edit: ["The project's .mcp.json changed during setup. Review the file and retry.", "הקובץ .mcp.json השתנה במהלך ההגדרה. יש לבדוק אותו ולנסות שוב."],
  claude_mcp_unsafe_file: ["EditorLM refused an unsafe or linked Claude configuration file.", "EditorLM סירב לקובץ תצורה לא בטוח או מקושר של Claude."],
  claude_mcp_receipt_invalid: ["Claude registration ownership data is damaged. Review the local project state before repair.", "נתוני הבעלות על רישום Claude פגומים. יש לבדוק את מצב הפרויקט המקומי לפני תיקון."],
  codex_mcp_recovery_conflict: ["Codex registration changed during recovery. Review the Codex config locally, then retry.", "רישום Codex השתנה במהלך השחזור. יש לבדוק מקומית את תצורת Codex ואז לנסות שוב."],
  codex_mcp_concurrent_edit: ["The Codex configuration changed during setup. Review it and retry.", "תצורת Codex השתנתה במהלך ההגדרה. יש לבדוק אותה ולנסות שוב."],
  codex_mcp_receipt_invalid: ["Codex registration ownership data is damaged. Review the local registration state before repair.", "נתוני הבעלות על רישום Codex פגומים. יש לבדוק את מצב הרישום המקומי לפני תיקון."],
  editorlm_registration_busy: ["Another EditorLM registration change is running. Wait, or use repair after a crashed process.", "מתבצע שינוי אחר ברישום EditorLM. יש להמתין, או להשתמש בתיקון לאחר קריסת תהליך."],
  capability_done: ["Selected agent connections observed. Project is ready; ask the agent how to continue.", "חיבורי הסוכנים שנבחרו נבדקו. הפרויקט מוכן; שאל את הסוכן כיצד להמשיך."],
};

/** Never display arbitrary exception text in the setup surface. */
export function capabilityMessage(code: unknown, locale: string): string {
  const key = typeof code === "string" ? code : code instanceof Error ? code.message : "";
  const alias = ({ entitlement_required: "skill_entitlement_required", rate_limited: "skill_rate_limited", unauthenticated: "capability_account_unavailable" } as Record<string, string>)[key] ?? key;
  return (messages[alias] ?? messages.capability_installation_failed)[locale === "he" ? 1 : 0];
}

export function capabilityEffectMessage(effect: string, locale: string): string {
  const he = locale === "he";
  if (effect.startsWith("provider:") && effect.includes(":configured-native-approval-pending")) return he ? "הסוכן הוגדר; עדיין נדרש אישור חיבור מקורי." : "The agent was configured; native connection approval is still required.";
  if (effect.startsWith("provider:") && effect.includes(":installation-or-configuration-started")) return he ? "התקנת הסוכן או הגדרתו התחילה וייתכן שההרחבה נשמרה." : "Agent installation or configuration started; its extension may have been retained.";
  if (effect.startsWith("provider:") && effect.endsWith(":disabled-in-project")) return he ? "הסוכן הושבת בפרויקט בלבד." : "The agent was disabled only in this project.";
  if (effect.startsWith("asset-backup:")) return he ? "נוצר גיבוי מקומי זמני לנכס מנוהל." : "A temporary local managed-asset backup was created.";
  if (effect === "assets-and-installed-provider-extensions-retained") return he ? "נכסים והרחבות סוכן מותקנות נשמרו." : "Assets and installed agent extensions were retained.";
  if (effect === "managed-rollback-requires-repair") return he ? "השחזור המקומי דורש פעולת תיקון." : "Local rollback requires repair.";
  if (effect === "managed-asset-cleanup-pending") return he ? "ניקוי גיבוי מקומי יושלם בתיקון." : "Local backup cleanup remains pending for repair.";
  return he ? "נרשמה השפעה מקומית נוספת; פרטים נשמרו ביומן המקומי." : "An additional local effect was recorded; details remain in the local journal.";
}

export function hostConsentText(hosts: AgentHost[], locale: string): string {
  return hosts.map(host => host === "codex"
    ? locale === "he" ? "Codex משתמש בחשבון ChatGPT שלי ובמגבלות התוכנית שלי. אני מאשר את חיבור כלי EditorLM ל-Codex; אישורי האמון המקוריים עדיין נדרשים."
      : "Codex uses my ChatGPT account and its plan limits. I approve connecting EditorLM tools to Codex; native trust approval still applies."
    : locale === "he" ? "Claude Code משתמש בחשבון Claude שלי ובמגבלות התוכנית שלי. אני מאשר את חיבור כלי EditorLM ל-Claude Code ב-VS Code; אישורי האמון המקוריים עדיין נדרשים."
      : "Claude Code uses my Claude account and its plan limits. I approve connecting EditorLM tools to Claude Code in VS Code; native trust approval still applies.").join("\n");
}
