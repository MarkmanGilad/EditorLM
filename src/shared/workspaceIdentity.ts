import * as path from "node:path";
export function sameWorkspace(left: string | null | undefined, right: string): boolean {
  if (!left || !path.isAbsolute(left) || !path.isAbsolute(right)) return false;
  const a = path.resolve(left), b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
