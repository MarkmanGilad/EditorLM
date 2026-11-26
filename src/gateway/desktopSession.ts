import { readFile } from "node:fs/promises";
import * as path from "node:path";

export function desktopSessionFile(): string | undefined {
  if (process.platform !== "win32" && process.platform !== "darwin") return undefined;
  const locator = process.env.EDITORLM_DESKTOP_SESSION_FILE;
  return locator && path.isAbsolute(locator) && /^session-[1-9][0-9]*\.json$/.test(path.basename(locator)) ? locator : undefined;
}

export async function desktopSession(action: "session" | "refresh" | "sign-out" | "ready" | "update" | "diagnostics" | "agent-failed" | "workspace-ready" | "workspace-failed" | "workspace-preparing" | "workspace-trust" | "workspace-consent") {
  const locator = desktopSessionFile();
  if (!locator) return undefined;
  const { port, secret } = JSON.parse(await readFile(locator, "utf8"));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof secret !== "string" || !/^[0-9a-f]{64}$/.test(secret))
    throw Error("editorlm_desktop_session_invalid");
  const result = await fetch(`http://127.0.0.1:${port}/${action}`, {
    method: "POST", headers: { Authorization: "Bearer " + secret }, redirect: "error", signal: AbortSignal.timeout(35000)
  });
  if (result.status === 401) return undefined;
  if (!result.ok) throw Error("editorlm_desktop_session_unavailable");
  if (action !== "session" && action !== "refresh") return undefined;
  const data = await result.json() as { accessToken?: unknown; userId?: unknown; expiresAt?: unknown };
  if (typeof data.accessToken !== "string" || !/^[^\s\x00-\x1f]{1,16384}$/.test(data.accessToken)
      || typeof data.expiresAt !== "number" || !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()
      || typeof data.userId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.userId))
    throw Error("editorlm_desktop_session_invalid");
  return { accessToken: data.accessToken, userId: data.userId, expiresAt: data.expiresAt };
}
