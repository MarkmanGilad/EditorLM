import assert from "node:assert/strict";
import test from "node:test";
import { accountRefreshResponse } from "../src/gateway/accountRefreshTransport.js";

test("refresh timeout covers stalled response bodies on both success and error responses", async () => {
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    for (const status of [200, 503]) {
      const fakeFetch: typeof fetch = async (_url, options) => new Response(new ReadableStream({
        start(controller) {
          options!.signal!.addEventListener("abort", () => controller.error(options!.signal!.reason), { once: true });
        },
      }), { status });
      await assert.rejects(accountRefreshResponse("https://example.invalid", {}, "{}", 20, fakeFetch),
        /editorlm_account_refresh_timeout/);
    }
    const valid = await accountRefreshResponse("https://example.invalid", {}, "{}", 1_000,
      async () => Response.json({ access_token: "fixture" }));
    assert.deepEqual(valid.values, { access_token: "fixture" });
    await assert.rejects(accountRefreshResponse("https://example.invalid", {}, "{}", 1_000,
      async () => new Response("not json")), SyntaxError);
  } finally { clearInterval(keepAlive); }
});
