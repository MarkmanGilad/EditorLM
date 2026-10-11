/** UI labels and source recognition are separate choices. Never infer an OCR job from output language. */
export const languageChoices = ["English", "Hebrew", "French"] as const;
export type ProjectLanguage = typeof languageChoices[number];
export const languageLocales: Record<ProjectLanguage, string> = { English: "en", Hebrew: "he", French: "fr" };
export function projectLanguage(value: string): ProjectLanguage {
  const language = languageChoices.find(item => item === value || languageLocales[item] === value);
  if (!language) throw new Error("project_language_unsupported");
  return language;
}
export function validateOcrLanguages(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12 || value.some(code => typeof code !== "string" || !/^(?:auto|[a-z]{3}(?:_[a-z]{3,8})?)$/.test(code)) || new Set(value).size !== value.length || value.includes("auto") && value.length !== 1) {
    throw new Error("ocr_languages_invalid");
  }
  return [...value].sort();
}

/** Later package installs add recognition data, not a new project-wide OCR default. */
export function setupOcrLanguages(existing: string[] | undefined, selected: string[]): string[] {
  return validateOcrLanguages(existing ?? [...new Set(["eng", "heb", ...selected])]);
}
