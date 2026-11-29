// The account gateway authorizes consent and reserves credits before using its
// private service credential. An end user's Supabase session alone cannot spend.
const maximumBytes = 25 * 1024 * 1024;
const languages = new Set(["en", "he", "ar", "ru", "fr", "es", "de"]);
const extensions = new Map([["audio/flac", "flac"], ["audio/wav", "wav"],
  ["audio/ogg", "ogg"], ["audio/mpeg", "mp3"]]);
const json = (status, value) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

// The Edge gateway verifies the signature. A signed project-level key has no
// account subject and cannot stand in for the user's authenticated session.
function isAccountSession(header) {
  const token = header?.match(/^Bearer [\w-]+\.([\w-]+)\.[\w-]+$/i);
  if (!token || token[1].length > 16384) return false;
  try {
    const claims = JSON.parse(atob(token[1].replace(/-/g, "+").replace(/_/g, "/")));
    return claims.role === "authenticated" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(claims.sub);
  } catch { return false; }
}

export function createProviderHandler(env, transport = fetch) {
  return async function handle(request) {
    if (request.method !== "POST" || new URL(request.url).search) return json(405, {});
    if (!isAccountSession(request.headers.get("authorization"))) return json(401, {});
    const expected = env("EDITORLM_TRANSCRIPTION_CALLER_SHA256");
    const credential = request.headers.get("x-editorlm-service") ?? "";
    if (!/^[a-f0-9]{64}$/.test(expected ?? "") || !/^[A-Za-z0-9_-]{43}$/.test(credential)) return json(403, {});
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)));
    let different = 0;
    for (let i = 0; i < digest.length; i++) different |= digest[i] ^ parseInt(expected.slice(i*2, i*2+2),16);
    if (different) return json(403, {});
    const language = request.headers.get("x-editorlm-language");
    const media = request.headers.get("content-type");
    const size = Number(request.headers.get("content-length"));
    if (!extensions.has(media) || (language !== null && !languages.has(language)) ||
        !Number.isSafeInteger(size) || size <= 0 || size > maximumBytes || !request.body) return json(400, {});
    const key = env("OPENAI_API_KEY");
    if (!key) return json(503, {});
    const reader = request.body.getReader();
    const chunks = [];
    let received = 0;
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > size) { await reader.cancel(); return json(413, {}); }
        chunks.push(value);
      }
      if (size !== received) return json(400, {});
      const form = new FormData();
      form.append("model", "gpt-transcribe");
      form.append("response_format", "json");
      form.append("file", new Blob(chunks, {type: media}), "audio." + extensions.get(media));
      if (language) form.append("languages[]", language);
      const response = await transport("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(150000),
        headers: { Authorization: "Bearer " + key },
      });
      if (!response.ok) {
        await response.body?.cancel();
        return json([400,413,415,422,429].includes(response.status) ? response.status : 502, {});
      }
      const result = await response.json();
      if (typeof result?.text !== "string" || result.text.length > 1000000) return json(502, {});
      return json(200, {text: result.text});
    } catch {
      return json(503, {});
    } finally {
      reader.releaseLock();
    }
  };
}
