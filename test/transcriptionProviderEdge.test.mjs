import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { createProviderHandler } from "../gateway/supabase/functions/transcription-provider/handler.mjs";

test("only the gateway can submit audio to the fixed OpenAI transcription route", async () => {
  const caller = randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(caller).digest("hex");
  const body = Uint8Array.from([1, 2, 3, 4]);
  let sends = 0;
  const handler = createProviderHandler(name => ({
    EDITORLM_TRANSCRIPTION_CALLER_SHA256: digest, OPENAI_API_KEY: "provider-test-value",
  })[name], async (url, options) => {
    sends++;
    assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
    assert.equal(options.headers.Authorization, "Bearer provider-test-value");
    assert.equal(options.redirect, "error");
    assert.equal(options.body.get("languages[]"), "he");
    assert.equal(options.body.get("model"), "gpt-transcribe");
    assert.deepEqual(new Uint8Array(await options.body.get("file").arrayBuffer()), body);
    return Response.json({text:"שלום", usage:{seconds:1}});
  });
  const request = (credential, size) => new Request("https://edge.example.test/transcription-provider", {
    method:"POST", headers:{"x-editorlm-service":credential, "x-editorlm-language":"he",
      "content-length":String(size), "content-type":"audio/flac"}, body,
  });
  assert.equal((await handler(request(randomBytes(32).toString("base64url"), 4))).status, 403);
  assert.equal((await handler(request(caller, 2))).status, 413);
  assert.equal((await handler(request(caller, 8))).status, 400);
  assert.equal(sends, 0);
  const response = await handler(request(caller, 4));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {text:"שלום"});
  assert.equal(sends, 1);
});
