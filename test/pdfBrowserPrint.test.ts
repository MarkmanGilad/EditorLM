import assert from "node:assert/strict";
import test from "node:test";
import { createPdfPrintServer } from "../src/integrations/pdfBrowserPrint.js";

test("browser printing serves only the bound snapshot through an expiring loopback capability", async () => {
  const original = Buffer.from("%PDF-test snapshot");
  const endpoint = await createPdfPrintServer(original, "דוח\r\n.pdf");
  try {
    original.fill(0);
    const url = new URL(endpoint.url);
    assert.equal(url.hostname, "127.0.0.1");
    assert.match(url.pathname, /^\/[a-f0-9]{64}\/document\.pdf$/);
    const response = await fetch(endpoint.url);
    assert.equal(await response.text(), "%PDF-test snapshot");
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("content-disposition")!, /filename\*=UTF-8''/);
    for (const target of [url.origin, url.origin + "/document.pdf", endpoint.url + "?path=secret.pdf"]) {
      assert.equal((await fetch(target)).status, 404);
    }
    assert.equal((await fetch(endpoint.url, { method: "POST" })).status, 404);
    const head = await fetch(endpoint.url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally { endpoint.dispose(); }
  await assert.rejects(fetch(endpoint.url));
});
