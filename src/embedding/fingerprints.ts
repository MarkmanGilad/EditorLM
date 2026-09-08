import { createHash } from "node:crypto";

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function fingerprintSource(relativePath: string, text: string): string {
  // Whitespace-only edits can move evidence lines: invalidate stored locations too.
  return sha256(`${normalizeRelativePath(relativePath)}\0${text.replace(/\r\n?/g, "\n")}`);
}

export function fingerprintSourceSet(entries: ReadonlyArray<{ relativePath: string; fingerprint: string }>): string {
  return sha256(entries
    .map((entry) => `${normalizeRelativePath(entry.relativePath)}\0${entry.fingerprint}`)
    .sort()
    .join("\n"));
}

export function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

export function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
}
