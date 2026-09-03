/** Validate the agent-authored contract before launching the PDF operation. */
export function evidenceSelectionError(value: unknown): string | undefined {
  const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
  if (!object(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2)) return "schemaVersion must be 1 or 2.";
  if (!nonempty(value.outputPath) || !/^work\/.+\.pdf$/i.test(value.outputPath)) return "outputPath must be a PDF path under work/.";
  const pagesError = (pages: unknown, field: string): string | undefined => {
    if (!Array.isArray(pages) || !pages.length) return `${field} must be a non-empty array of page objects.`;
    for (const [i, page] of pages.entries()) {
      const at = `${field}[${i}]`;
      if (!object(page)) return `${at} must be an object with sourcePath, pageNumber, and reason.`;
      if (!nonempty(page.sourcePath) || !/^sources\/.+\.pdf$/i.test(page.sourcePath)) return `${at}.sourcePath must name an original PDF under sources/.`;
      if (!Number.isSafeInteger(page.pageNumber) || Number(page.pageNumber) < 1) return `${at}.pageNumber must be a positive 1-based integer.`;
      if (!nonempty(page.reason)) return `${at}.reason must be non-empty.`;
    }
  };
  if (value.schemaVersion === 1) return pagesError(value.pages, "pages");
  if (!Array.isArray(value.sections) || !value.sections.length) return "sections must be a non-empty array.";
  const ids = new Set<string>();
  for (const [i, section] of value.sections.entries()) {
    const at = `sections[${i}]`;
    if (!object(section)) return `${at} must be an object.`;
    for (const key of ["id", "title", "summary", "coverPdfPath"]) {
      if (!nonempty(section[key])) return `${at}.${key} must be non-empty.`;
    }
    const id = String(section.id).trim();
    if (ids.has(id)) return `${at}.id must be unique.`;
    ids.add(id);
    if (!/^\.editorlm\/tmp\/.+\.pdf$/i.test(String(section.coverPdfPath))) return `${at}.coverPdfPath must name a single-page PDF under .editorlm/tmp/.`;
    const error = pagesError(section.pages, `${at}.pages`);
    if (error) return error;
  }
}

/** Only known diagnostics escape the subprocess boundary; never raw stderr. */
export function evidencePdfDiagnostic(stderr: string): { code: string; message: string } | undefined {
  const rules: Array<[RegExp, string, string]> = [
    [/Selection must use schemaVersion 1 or 2\./, "invalid_evidence_selection", "schemaVersion must be 1 or 2."],
    [/Every section cover must contain exactly one page:/, "invalid_evidence_cover", "Each coverPdfPath must refer to exactly one PDF page. Shorten or resize the cover and regenerate it."],
    [/Section cover does not exist:/, "evidence_cover_missing", "A coverPdfPath file is missing. Create the cover and copy it to .editorlm/tmp/ before retrying."],
    [/Source changed after registration:/, "evidence_source_changed", "A selected original changed after registration. Refresh its registration and verify the approved pages."],
    [/Source is not registered:|Source has no current registration metadata:/, "evidence_source_unregistered", "A selected source lacks current registration metadata."],
    [/Page \d+ is outside /, "invalid_evidence_page", "A pageNumber exceeds its source PDF page count. Correct the selection."],
    [/Duplicate source page:/, "duplicate_evidence_page", "A source page repeats within the same selection or section."],
    [/Evidence PDF or manifest already exists;/, "evidence_output_exists", "The output or manifest already exists. Choose a new outputPath; originals and existing outputs were preserved."],
    [/Path must |Internal helper files must |EditorLM path escaped/, "invalid_evidence_path", "Use project-relative POSIX paths: sources/ for originals, work/ for output, and .editorlm/tmp/ for selection and covers."],
    [/No module named 'pypdf'/, "evidence_dependency_missing", "The private EditorLM runtime is missing pypdf. Repair the EditorLM installation."],
    [/Encrypted PDFs|Encrypted section covers/, "encrypted_evidence_pdf", "A selected source or cover is encrypted and cannot be assembled."],
  ];
  for (const [pattern, code, message] of rules) if (pattern.test(stderr)) return { code, message };
}
