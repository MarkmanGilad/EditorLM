/** Local provenance only: this module never downloads or executes anything. */
export interface Acquisition {
  sourceUrl: string;
  repositoryUrl?: string;
  commitSha?: string;
  repositoryPath?: string;
  acquiredSourceSha256: string;
}

export function validatedAcquisition(value: unknown, sourceSha256: string): Acquisition {
  const fail = (): never => { throw new Error("Invalid acquisition provenance. Use a credential-free HTTPS source URL, pinned repository commit/path and the current source hash."); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !["sourceUrl", "repositoryUrl", "commitSha", "repositoryPath", "acquiredSourceSha256"].includes(k))
    || v.acquiredSourceSha256 !== sourceSha256 || !/^[0-9a-f]{64}$/.test(sourceSha256)) return fail();
  const url = (input: unknown): URL => {
    if (typeof input !== "string" || input.length > 4000) return fail();
    let result: URL;
    try { result = new URL(input); } catch { return fail(); }
    if (result.protocol !== "https:" || result.username || result.password || result.port || result.search || result.hash) return fail();
    return result;
  };
  const source = url(v.sourceUrl);
  if (v.repositoryUrl !== undefined || v.commitSha !== undefined || v.repositoryPath !== undefined) {
    const repo = url(v.repositoryUrl);
    if (repo.hostname !== "github.com" || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.pathname)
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
  if (!(source.hostname === "colab.research.google.com" && /^\/drive\/[A-Za-z0-9_-]+$/.test(source.pathname))) return fail();
  return { sourceUrl: source.href, acquiredSourceSha256: sourceSha256 };
}
