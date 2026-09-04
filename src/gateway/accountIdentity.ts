export function accessTokenSubject(token: string): string {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) throw new Error("capability_account_unavailable");
  try {
    const value = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { sub?: unknown };
    if (typeof value.sub !== "string" || !value.sub) throw new Error("capability_account_unavailable");
    return value.sub;
  } catch {
    throw new Error("capability_account_unavailable");
  }
}
