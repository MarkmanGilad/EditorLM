/** Schema 3 is checked here before launch and independently by evidence_pdf.py. */
export function evidenceSelectionError(value: unknown): string | undefined {
  const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);
  const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
  const file = (v: unknown, root: string): v is string => typeof v === "string" && v === v.trim() &&
    !/[\\:\x00-\x1f]/.test(v) && v.startsWith(`${root}/`) && /\.pdf$/i.test(v) &&
    v.split("/").every(p => p !== "" && p !== "." && p !== "..");
  if (!object(value) || value.schemaVersion !== 3) return "schemaVersion must be 3.";
  if (!keys(value, ["schemaVersion", "outputPath", "pages", "sections", "index"])) return "Selection has an unknown field.";
  if (!file(value.outputPath, "work")) return "outputPath must be a project-relative PDF path under work/.";
  if (("pages" in value) === ("sections" in value)) return "Provide exactly one of pages or sections.";
  if ("index" in value && (!object(value.index) || !keys(value.index, ["title"]) || !nonempty(value.index.title))) return "index must contain only a non-empty title.";
  const pagesError = (pages: unknown, field: string): string | undefined => {
    if (!Array.isArray(pages) || !pages.length) return `${field} must be a non-empty array of page objects.`;
    const seen = new Set<string>();
    for (const [i, page] of pages.entries()) {
      const at = `${field}[${i}]`;
      if (!object(page) || !keys(page, ["sourcePath", "pageNumber", "reason"])) return `${at} must contain only sourcePath, pageNumber, and reason.`;
      if (!file(page.sourcePath, "sources") || ["starter", "examples", "templates", "excluded"].includes(page.sourcePath.split("/")[1].toLowerCase())) return `${at}.sourcePath must name an original evidence PDF under sources/.`;
      if (!Number.isSafeInteger(page.pageNumber) || Number(page.pageNumber) < 1) return `${at}.pageNumber must be a positive 1-based integer.`;
      if (!nonempty(page.reason)) return `${at}.reason must be non-empty plain text.`;
      const identity = JSON.stringify([page.sourcePath.normalize("NFC"), page.pageNumber]);
      if (seen.has(identity)) return `${at} repeats a source page within the same selection or section.`;
      seen.add(identity);
    }
  };
  if ("pages" in value) return pagesError(value.pages, "pages");
  if (!Array.isArray(value.sections) || !value.sections.length) return "sections must be a non-empty array.";
  const ids = new Set<string>();
  for (const [i, section] of value.sections.entries()) {
    const at = `sections[${i}]`;
    if (!object(section) || !keys(section, ["id", "title", "summary", "pages"])) return `${at} has invalid or unknown fields (coverPdfPath is no longer supported).`;
    if (typeof section.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(section.id) || section.id === "flat" || ids.has(section.id)) return `${at}.id must be unique, use letters, digits, underscores or hyphens, and not be flat.`;
    ids.add(section.id);
    for (const key of ["title", "summary"]) if (!nonempty(section[key])) return `${at}.${key} must be non-empty plain text.`;
    const error = pagesError(section.pages, `${at}.pages`);
    if (error) return error;
  }
}

const diagnostics: Record<string, string> = {
  wrong_runtime: "EditorLM managed tools require the configured private EditorLM runtime and version.",
  project_settings_invalid: "Check artifact_language in .editorlm/PROJECT_SETTINGS.md; use English, Hebrew or French.",
  evidence_recovery_conflict: "Evidence publication recovery conflicts with existing files. Inspect the output and recovery marker before retrying.",
  invalid_evidence_selection: "Use schemaVersion 3 with outputPath and exactly one of pages or sections; check the selection reference.",
  invalid_evidence_path: "Use safe project-relative paths: originals under sources/, output under work/, selection under .editorlm/tmp/.",
  evidence_source_changed: "A selected original changed after registration or during assembly. Refresh registration and verify the approved pages.",
  evidence_source_unregistered: "A selected source lacks current registration metadata.",
  evidence_source_hash_missing: "A selected source has no registered SHA-256. Refresh its registration before assembly.",
  invalid_evidence_source: "A selected source could not be read as a PDF.",
  invalid_evidence_page: "A pageNumber exceeds its source PDF page count. Correct the selection.",
  duplicate_evidence_page: "A source page repeats within the same selection or section.",
  encrypted_evidence_pdf: "A selected source is encrypted and cannot be assembled.",
  evidence_output_exists: "The output or manifest already exists. Choose a new outputPath.",
  evidence_output_busy: "Another assembly is using this outputPath. Wait for that operation to finish.",
  evidence_renderer_missing: "LibreOffice is unavailable. Repair the EditorLM installation.",
  evidence_render_failed: "LibreOffice could not render valid A4 front matter. Request an EditorLM diagnostic check.",
  evidence_pagination_unstable: "Index pagination did not stabilize within four passes. Shorten the front matter and retry.",
  evidence_link_invalid: "Evidence navigation validation failed. Request an EditorLM diagnostic check; no verified packet was published.",
  evidence_page_order_invalid: "Evidence page count or order validation failed. No verified packet was published.",
  evidence_timeout: "Evidence assembly exceeded its time budget. Reduce the selection or request a diagnostic check.",
  evidence_publish_failed: "Evidence publication failed. Inspect the output and recovery state before retrying.",
  evidence_pdf_failed: "Evidence PDF assembly failed unexpectedly. Request an EditorLM diagnostic check; do not retry unchanged input.",
};

/** Only allowlisted codes and numeric renderer versions cross the subprocess boundary. */
export function evidencePdfDiagnostic(stderr: string): { code: string; message: string } | undefined {
  let diagnostic: Record<string, unknown>;
  try { diagnostic = JSON.parse(stderr.trim()); } catch { return undefined; }
  if (!diagnostic || typeof diagnostic !== "object" || typeof diagnostic.code !== "string" || !Object.hasOwn(diagnostics, diagnostic.code)) return undefined;
  let message = diagnostics[diagnostic.code];
  if (diagnostic.rendererVersion != null) {
    const version = typeof diagnostic.rendererVersion === "string" && /^\d{1,4}(?:\.\d{1,4}){1,3}$/.test(diagnostic.rendererVersion) ? diagnostic.rendererVersion : "unknown";
    const reasons: Record<string, string> = { probe_failed: "version probe failed", unrecognized: "version output unrecognized", renderer_missing: "renderer unavailable" };
    const reason = version === "unknown" && typeof diagnostic.versionStatus === "string" && Object.hasOwn(reasons, diagnostic.versionStatus) ? `; ${reasons[diagnostic.versionStatus]}` : "";
    message += ` LibreOffice: ${version}${reason}.`;
  }
  return { code: diagnostic.code, message };
}
