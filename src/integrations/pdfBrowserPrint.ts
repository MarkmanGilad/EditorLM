import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A short-lived, unguessable URL for exactly one already-open PDF snapshot. */
export async function createPdfPrintServer(pdf: Uint8Array, filename: string) {
  const resource = `/${randomBytes(32).toString("hex")}/document.pdf`;
  const bytes = Buffer.from(pdf);
  const server = createServer((request, response) => {
    if (request.url !== resource || !["GET", "HEAD"].includes(request.method ?? "")) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Length": bytes.length,
      "Content-Disposition": `inline; filename="document.pdf"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const closed = new Promise<void>(resolve => server.once("close", resolve));
  const dispose = () => { clearTimeout(timer); server.close(); server.closeAllConnections(); };
  const timer = setTimeout(dispose, 5 * 60_000);
  timer.unref();
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${resource}`, dispose, closed };
}
