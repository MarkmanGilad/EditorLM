import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";

/** Same loopback + asExternalUri pattern as PDF printing, but streams exactly
 * one generated archive. Never accepts a requested filesystem path. */
export async function createProjectDownloadServer(file: string, filename: string, options: {
  lifetimeMs?: number; onDispose?: () => Promise<void>;
} = {}) {
  const resource = `/${randomBytes(32).toString("hex")}/project.zip`;
  const handle = await fs.open(file, "r");
  const size = (await handle.stat()).size;
  let active = false;
  let closing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const server = createServer((request, response) => {
    if (request.url !== resource || !["GET", "HEAD"].includes(request.method ?? "")) {
      response.writeHead(404).end(); return;
    }
    if (active || closing) { response.writeHead(409).end(); return; }
    response.writeHead(200, {
      "Content-Type": "application/zip", "Content-Length": size,
      "Content-Disposition": `attachment; filename="project.editorlm-project.zip"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    });
    if (request.method === "HEAD") { response.end(); return; }
    active = true;
    const stream = handle.createReadStream({ autoClose: false, start: 0 });
    void pipeline(stream, response).catch(() => { /* Aborted download can retry until expiry. */ })
      .finally(() => { active = false; });
  });
  const dispose = (): Promise<void> => closing ??= (async () => {
    if (timer) clearTimeout(timer);
    server.close(); server.closeAllConnections();
    await handle.close();
    await options.onDispose?.();
  })();
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  } catch (error) { await dispose(); throw error; }
  timer = setTimeout(() => { void dispose().catch(() => undefined); }, options.lifetimeMs ?? 60 * 60_000);
  timer.unref();
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${resource}`, dispose };
}
