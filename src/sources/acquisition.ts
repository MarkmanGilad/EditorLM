/** Local provenance only: this module never downloads or executes anything. */
export interface Acquisition {
  sourceUrl: string;
  repositoryUrl?: string;
  commitSha?: string;
  repositoryPath?: string;
  acquiredSourceSha256: string;
}

export function validatedAcquisition(value: unknown, sourceSha256: string): Acquisition {
  const fail = (): never => { throw new Error("Invalid acquisition provenance. Use a public HTTP(S) source URL without credentials or secret query parameters and the current source hash. GitHub files require matching pinned repository, commit and path fields."); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !["sourceUrl", "repositoryUrl", "commitSha", "repositoryPath", "acquiredSourceSha256"].includes(k))
    || v.acquiredSourceSha256 !== sourceSha256 || !/^[0-9a-f]{64}$/.test(sourceSha256)) return fail();
  const url = (input: unknown): URL => {
    if (typeof input !== "string" || input.length > 4000 || /[\u0000-\u0020\u007f]/.test(input)) return fail();
    let result: URL;
    try { result = new URL(input); } catch { return fail(); }
    if (!["http:", "https:"].includes(result.protocol) || result.username || result.password) return fail();
    const sensitive = /(?:password|passwd|secret|token|credential|authorization|signature|session|api[-_]?key|access[-_]?key|^auth$|^key$|^sig$|^code$|^user(?:name)?$|^email$|^x-amz-|^x-goog-)/i;
    for (const [key, value] of result.searchParams) {
      if (sensitive.test(key) || /^(?:Bearer\s|gh[pousr]_|github_pat_)/i.test(value)) return fail();
    }
    // Fragment parameters can carry OAuth credentials too; plain anchors are fine.
    for (const [key] of new URLSearchParams(result.hash.slice(1))) {
      if (sensitive.test(key)) return fail();
    }
    return result;
  };
  const source = url(v.sourceUrl);
  if (v.repositoryUrl !== undefined || v.commitSha !== undefined || v.repositoryPath !== undefined) {
    const repo = url(v.repositoryUrl);
    if (repo.protocol !== "https:" || source.protocol !== "https:" || repo.port || source.port
      || repo.search || repo.hash || repo.hostname !== "github.com" || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.pathname)
      || typeof v.commitSha !== "string" || !/^[0-9a-f]{40}$/.test(v.commitSha)
      || typeof v.repositoryPath !== "string" || !v.repositoryPath || v.repositoryPath.length > 2000
      || v.repositoryPath.includes("\\") || v.repositoryPath.split("/").some(p => !p || p === "." || p === "..")) return fail();
    let decoded: string;
    try { decoded = decodeURIComponent(source.pathname); } catch { return fail(); }
    const pinned = `${repo.pathname}/${v.commitSha}/${v.repositoryPath}`;
    if (!(source.hostname === "raw.githubusercontent.com" && decoded === pinned)
      && !(source.hostname === "github.com" && decoded === `${repo.pathname}/blob/${v.commitSha}/${v.repositoryPath}`)) return fail();
    return { sourceUrl: source.href, repositoryUrl: repo.href, commitSha: v.commitSha, repositoryPath: v.repositoryPath, acquiredSourceSha256: sourceSha256 };
  }
  if (["github.com", "www.github.com", "raw.githubusercontent.com"].includes(source.hostname)) return fail();
  return { sourceUrl: source.href, acquiredSourceSha256: sourceSha256 };
}
