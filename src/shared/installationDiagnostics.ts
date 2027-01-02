/** Local, bounded diagnostics. Never persist arbitrary exception text, paths or credentials. */
export const installationSteps = {
  "github-copilot.extension": "GitHub Copilot — check availability in VS Code",
  "github-copilot.registration": "GitHub Copilot — register local tools",
  "codex.extension": "Codex — install VS Code extension",
  "codex.runtime": "Codex — prepare local tool files",
  "codex.node": "Codex — find a Node.js runtime with SQLite support",
  "codex.project": "Codex — read project configuration",
  "codex.registration": "Codex — save tool configuration",
  "codex.verification": "Codex — verify saved tool configuration",
  "codex.state": "Codex — save installation status",
  "claude-code.extension": "Claude Code — install VS Code extension",
  "claude-code.registration": "Claude Code — save tool configuration",
} as const;
type InstallationStep = keyof typeof installationSteps;
const steps = new WeakMap<object, InstallationStep>();

export async function installationStep<T>(step: InstallationStep, action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) {
    if (error !== null && typeof error === "object" && !steps.has(error)) steps.set(error, step);
    throw error; // Preserve error identity and existing rollback/retry classification.
  }
}

const knownErrors = new Set([
  "provider_installation_pending", "copilot_unavailable", "capability_skill_collision", "capability_skill_declaration_mismatch", "managed_skill_manifest_missing",
  "claude_router_collision", "codex_router_collision", "codex_mcp_ownership_conflict", "node_runtime_integrity_invalid", "mcp_runtime_incomplete",
  "claude_mcp_registration_collision", "claude_mcp_recovery_conflict", "claude_mcp_concurrent_edit", "claude_mcp_unsafe_file", "claude_mcp_receipt_invalid",
  "codex_mcp_recovery_conflict", "codex_mcp_concurrent_edit", "codex_mcp_receipt_invalid", "editorlm_registration_busy", "registration_inventory_invalid",
  "codex_mcp_unsafe_path", "registration_inventory_unsafe", "mcp_runtime_version_invalid", "capability_provider_not_enabled",
  "codex_mcp_verification_failed", "node_runtime_unavailable", "capability_local_folder_required",
]);
export function knownInstallationError(error: unknown): string | undefined {
  if (error instanceof Error && error.message === "EditorLM tools require an available Node.js runtime with node:sqlite support (22.5 or later). No runtime was downloaded or installed.") return "node_runtime_unavailable";
  return error instanceof Error && knownErrors.has(error.message) ? error.message : undefined;
}

export interface InstallationFailure {
  at: string;
  phase: string;
  step?: InstallationStep;
  reason?: string;
  errorType: string;
  systemCode?: string;
  syscall?: string;
  location?: string;
}
const systemCodes = new Set(["EACCES", "EPERM", "EBUSY", "ENOENT", "EEXIST", "ENOSPC", "EIO", "ENOTDIR", "EISDIR", "EMFILE", "ENFILE", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);
const syscalls = new Set(["open", "read", "write", "rename", "mkdir", "rmdir", "unlink", "copyfile", "stat", "lstat", "scandir", "spawn", "connect", "getaddrinfo"]);

export function installationFailure(error: unknown, phase: string): InstallationFailure {
  const outer = error instanceof Error ? error : undefined;
  const cause = outer?.cause instanceof Error ? outer.cause : outer;
  const errno = cause as NodeJS.ErrnoException | undefined;
  const step = outer && (steps.get(outer) ?? (cause && steps.get(cause)));
  const reason = knownInstallationError(error);
  // Keep only product code coordinates from stack frames, never the message or absolute path.
  const location = cause?.stack?.split("\n").slice(1).join("\n").match(/(?:codexMcpRegistration|codexMcpOwnership|registrationInventory|nodeRuntime|mcpRuntime|atomicReplace|ownedFileLock|capabilityIntegration|manager|service)\.js:\d+:\d+/)?.[0];
  return {
    at: new Date().toISOString(), phase, ...(step ? { step } : {}), ...(reason ? { reason } : {}),
    errorType: cause instanceof SyntaxError ? "SyntaxError" : cause instanceof TypeError ? "TypeError" : cause ? "Error" : "NonError",
    ...(errno?.code && systemCodes.has(errno.code) ? { systemCode: errno.code } : {}),
    ...(errno?.syscall && syscalls.has(errno.syscall) ? { syscall: errno.syscall } : {}),
    ...(location ? { location } : {}),
  };
}

const stepMessages = {
  "github-copilot.extension": { en: installationSteps["github-copilot.extension"],
    fr: "GitHub Copilot — vérification de la disponibilité dans VS Code",
    es: "GitHub Copilot — comprobar disponibilidad en VS Code",
    ar: "GitHub Copilot — التحقق من التوفر في VS Code",
    he: "GitHub Copilot — בדיקת זמינות ב־VS Code" },
  "github-copilot.registration": { en: installationSteps["github-copilot.registration"],
    fr: "GitHub Copilot — enregistrement des outils locaux",
    es: "GitHub Copilot — registrar herramientas locales",
    ar: "GitHub Copilot — تسجيل الأدوات المحلية",
    he: "GitHub Copilot — רישום כלים מקומיים" },
  "codex.extension": { en: installationSteps["codex.extension"],
    fr: "Codex — installation de l’extension VS Code",
    es: "Codex — instalar la extensión de VS Code",
    ar: "Codex — تثبيت ملحق VS Code",
    he: "Codex — התקנת התוסף של VS Code" },
  "codex.runtime": { en: installationSteps["codex.runtime"],
    fr: "Codex — préparation des fichiers des outils locaux",
    es: "Codex — preparar archivos de las herramientas locales",
    ar: "Codex — إعداد ملفات الأدوات المحلية",
    he: "Codex — הכנת הקבצים של הכלים המקומיים" },
  "codex.node": { en: installationSteps["codex.node"],
    fr: "Codex — recherche d’un environnement Node.js compatible avec SQLite",
    es: "Codex — buscar un entorno Node.js compatible con SQLite",
    ar: "Codex — البحث عن بيئة Node.js تدعم SQLite",
    he: "Codex — איתור סביבת Node.js שתומכת ב־SQLite" },
  "codex.project": { en: installationSteps["codex.project"],
    fr: "Codex — lecture de la configuration du projet",
    es: "Codex — leer la configuración del proyecto",
    ar: "Codex — قراءة إعدادات المشروع",
    he: "Codex — קריאת הגדרות הפרויקט" },
  "codex.registration": { en: installationSteps["codex.registration"],
    fr: "Codex — enregistrement de la configuration des outils",
    es: "Codex — guardar la configuración de herramientas",
    ar: "Codex — حفظ إعدادات الأدوات",
    he: "Codex — שמירת הגדרות הכלים" },
  "codex.verification": { en: installationSteps["codex.verification"],
    fr: "Codex — vérification de la configuration enregistrée",
    es: "Codex — verificar la configuración guardada",
    ar: "Codex — التحقق من الإعدادات المحفوظة",
    he: "Codex — בדיקת ההגדרות שנשמרו" },
  "codex.state": { en: installationSteps["codex.state"],
    fr: "Codex — enregistrement de l’état de l’installation",
    es: "Codex — guardar el estado de instalación",
    ar: "Codex — حفظ حالة التثبيت",
    he: "Codex — שמירת מצב ההתקנה" },
  "claude-code.extension": { en: installationSteps["claude-code.extension"],
    fr: "Claude Code — installation de l’extension VS Code",
    es: "Claude Code — instalar la extensión de VS Code",
    ar: "Claude Code — تثبيت ملحق VS Code",
    he: "Claude Code — התקנת התוסף של VS Code" },
  "claude-code.registration": { en: installationSteps["claude-code.registration"],
    fr: "Claude Code — enregistrement de la configuration des outils",
    es: "Claude Code — guardar la configuración de herramientas",
    ar: "Claude Code — حفظ إعدادات الأدوات",
    he: "Claude Code — שמירת הגדרות הכלים" },
} satisfies Record<InstallationStep, Record<"en" | "fr" | "es" | "ar" | "he", string>>;

const labels = {
  fr: {failed: "Échec de l’étape", generic: "installation d’EditorLM", system: "Erreur système", source: "Emplacement"},
  es: {failed: "Paso fallido", generic: "instalación de EditorLM", system: "Error del sistema", source: "Ubicación"},
  ar: {failed: "تعذرت الخطوة", generic: "تثبيت EditorLM", system: "خطأ في النظام", source: "الموضع"},
  he: {failed: "השלב שנכשל", generic: "התקנת EditorLM", system: "שגיאת מערכת", source: "מיקום"},
};

export function installationFailureMessage(failure: InstallationFailure, locale = "en"): string {
  if (locale === "fr" || locale === "es" || locale === "ar" || locale === "he") {
    const t = labels[locale];
    const value = failure.step ? stepMessages[failure.step]?.[locale] ?? t.generic : t.generic;
    const code = (part: string) => locale === "he" || locale === "ar" ? "\u2066" + part + "\u2069" : part;
    return `${t.failed}: ${value}. ${code(failure.reason ?? failure.errorType)}`
      + (failure.systemCode ? `. ${t.system}: ${code(failure.systemCode)}` : "")
      + (failure.syscall ? ` (${code(failure.syscall)})` : "")
      + (failure.location ? `. ${t.source}: ${code(failure.location)}` : "") + ".";
  }
  const step = failure.step && installationSteps[failure.step];
  return `Failed step: ${step ?? "EditorLM installation"}. ${failure.reason ?? failure.errorType}`
    + (failure.systemCode ? `; system error: ${failure.systemCode}` : "")
    + (failure.syscall ? ` (${failure.syscall})` : "")
    + (failure.location ? `; source: ${failure.location}` : "") + ".";
}
