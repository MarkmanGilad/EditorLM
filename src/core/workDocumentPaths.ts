import type { ProjectLanguage } from "./languages.js";

/** Canonical work roles. Artifact language, never conversation language, owns filenames. */
export function workDocumentPaths(artifact: ProjectLanguage = "English") {
  const hebrew = artifact === "Hebrew";
  return {
    subject: `work/${hebrew ? "נושא הפרויקט" : "PROJECT_SUBJECT"}.md`,
    medicalEvidence: `work/${hebrew ? "ראיות רפואיות" : "MEDICAL_EVIDENCE"}.md`,
    medicalSummary: `work/${hebrew ? "סיכום רפואי" : "MEDICAL_SUMMARY"}.md`,
    evidenceGaps: `work/${hebrew ? "פערי ראיות" : "EVIDENCE_GAPS"}.md`,
    unreadablePages: `work/${hebrew ? "עמודים להשלמה" : "UNREADABLE_PAGES"}.md`,
    plan: `work/<document-id>.${hebrew ? "תוכנית" : "PLAN"}.md`,
    verification: `work/<document-id>.${hebrew ? "אימות" : "VERIFICATION"}.md`,
    contents: `work/<packet-id>.${hebrew ? "תוכן עניינים" : "CONTENTS"}.md`,
    delivery: `work/<document-id>.${hebrew ? "להפקה" : "delivery"}.md`,
  };
}

export function workFilenameRule(artifact: ProjectLanguage): string {
  return artifact === "Hebrew"
    ? "Use descriptive Hebrew filenames for documents under work/, including plans, verification, contents and exports. Keep format extensions (.md, .docx, .pdf, .pptx, .html) unchanged and use the same document name across formats. Use the configured role paths below."
    : "Use descriptive filenames for documents under work/ and use the configured role paths below. Keep the same document name across formats.";
}
