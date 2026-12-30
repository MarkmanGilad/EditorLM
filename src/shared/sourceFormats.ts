import * as path from "node:path";

export type SourceFormat =
  | "markdown"
  | "text"
  | "code"
  | "structured-text"
  | "html"
  | "email"
  | "rtf"
  | "csv"
  | "excel"
  | "pdf"
  | "docx"
  | "pptx"
  | "notebook"
  | "image"
  | "media"
  | "opaque";

/** Stable package reader errors, scoped to the formats that require ZIP.
 * The same bytes cannot be opened by retrying registration. A partial sync
 * or a password-protected document can also produce these errors. */
export function unreadableOfficePackage(source: string, note: unknown): boolean {
  return /\.(?:docx|xlsx|pptx)$/i.test(source) && typeof note === "string" &&
    ["File is not a zip file", "Truncated central directory", "Bad magic number for central directory"].includes(note);
}

const markdownExtensions = new Set([".md", ".markdown"]);
const plainTextExtensions = new Set([".txt"]);
const codeExtensions = new Set([
  ".py", ".pyi",
  ".js", ".mjs", ".cjs", ".jsx",
  ".ts", ".mts", ".cts", ".tsx",
  ".cs", ".java",
  ".c", ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx",
  ".go", ".rs", ".rb", ".php", ".swift", ".kt", ".kts", ".scala",
  ".sh", ".bash", ".zsh", ".fish", ".ps1", ".psm1", ".psd1",
  ".sql", ".r", ".lua", ".pl", ".pm", ".dart", ".fs", ".fsx", ".vb",
]);
const structuredTextExtensions = new Set([
  ".json", ".jsonc", ".yaml", ".yml", ".toml", ".xml", ".xsd",
  ".css", ".scss", ".sass", ".less", ".vue", ".svelte", ".astro",
  ".ini", ".cfg", ".conf", ".properties", ".gradle", ".groovy",
  ".tex", ".bib",
]);
const specialFormatExtensions = new Set([
  ".html", ".htm", ".rtf", ".csv", ".xls", ".xlsx", ".pdf", ".eml", ".msg", ".doc", ".docx", ".pptx", ".ipynb",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff",
]);

/** Audio and video recordings; only the audio track is transcribed. */
export const mediaExtensions = new Set([
  ".mp3", ".m4a", ".wav", ".aac", ".ogg", ".opus", ".flac", ".wma",
  ".webm", ".mp4", ".mov", ".m4v", ".mkv", ".avi",
]);

export function isMediaSourcePath(relativePath: string): boolean {
  return mediaExtensions.has(path.extname(relativePath).toLowerCase());
}

export function isSupportedSourcePath(relativePath: string): boolean {
  return isRegisterableSourcePath(relativePath) && hasSupportedExtension(relativePath);
}

function hasSupportedExtension(relativePath: string): boolean {
  const extension = path.extname(relativePath).toLowerCase();
  return markdownExtensions.has(extension)
    || plainTextExtensions.has(extension)
    || codeExtensions.has(extension)
    || structuredTextExtensions.has(extension)
    || specialFormatExtensions.has(extension)
    || mediaExtensions.has(extension);
}

export function isDirectTextSourcePath(relativePath: string): boolean {
  const extension = path.extname(relativePath).toLowerCase();
  return markdownExtensions.has(extension)
    || plainTextExtensions.has(extension)
    || codeExtensions.has(extension)
    || structuredTextExtensions.has(extension);
}

export function getSourceFormat(relativePath: string): SourceFormat {
  const extension = path.extname(relativePath).toLowerCase();
  if (markdownExtensions.has(extension)) return "markdown";
  if (plainTextExtensions.has(extension)) return "text";
  if (codeExtensions.has(extension)) return "code";
  if (structuredTextExtensions.has(extension)) return "structured-text";
  if (mediaExtensions.has(extension)) return "media";
  switch (extension) {
    case ".html":
    case ".htm": return "html";
    case ".eml": return "email";
    case ".rtf": return "rtf";
    case ".csv": return "csv";
    case ".xls":
    case ".xlsx": return "excel";
    case ".pdf": return "pdf";
    // Binary DOC stays opaque until conversion publishes a separate DOCX source.
    case ".msg":
    case ".doc": return "opaque";
    case ".docx": return "docx";
    case ".pptx": return "pptx";
    case ".ipynb": return "notebook";
    default: return specialFormatExtensions.has(extension) ? "image" : "opaque";
  }
}

export function isTemporaryOfficeFile(relativePath: string): boolean {
  const fileName = relativePath.replace(/\\/g, "/").split("/").at(-1) ?? "";
  return fileName.startsWith("~$") || /^\.~lock\..+#$/i.test(fileName);
}

export function projectDataPath(relative: string): boolean {
  return /(?:^|[\\/])\.editorlm[ .]*(?:[\\/]|$)/i.test(relative);
}

/** Registration accepts opaque files without claiming extraction support. */
export function isRegisterableSourcePath(relativePath: string): boolean {
  if (projectDataPath(relativePath)) return false;
  const name = path.win32.basename(relativePath);
  if (isTemporaryOfficeFile(name) || /^(desktop\.ini|thumbs\.db|\.ds_store|\.gitkeep)$/i.test(name)) return false;
  // A browser writing directly to sources can take minutes. The rename to
  // the final name will be discovered normally. Keep arbitrary opaque files.
  return !/\.crdownload$/i.test(name) && !(/\.part$/i.test(name) && hasSupportedExtension(name.slice(0, -5)));
}
