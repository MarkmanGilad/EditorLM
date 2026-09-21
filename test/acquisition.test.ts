import assert from "node:assert/strict";
import test from "node:test";
import { validatedAcquisition } from "../src/sources/acquisition.js";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeTestProject } from "./projectFixture.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceText } from "../src/sources/sourceText.js";
import { readSourceRegistry, updateSourceNavigation } from "../src/sources/sourceRegistry.js";

test("acquisition binds a public file to its original bytes and exact repository revision", () => {
  const sha = "a".repeat(64), commit = "b".repeat(40);
  const fields = { acquiredSourceSha256: sha, repositoryUrl: "https://github.com/owner/repo", commitSha: commit,
    repositoryPath: "lessons/lesson 1.ipynb", sourceUrl: `https://raw.githubusercontent.com/owner/repo/${commit}/lessons/lesson%201.ipynb` };
  assert.equal(validatedAcquisition(fields, sha).commitSha, commit);
  for (const change of [{ acquiredSourceSha256: "c".repeat(64) }, { commitSha: "main" },
    { repositoryPath: "../secret" }, { sourceUrl: `https://raw.githubusercontent.com/other/repo/${commit}/lessons/lesson%201.ipynb` },
    { sourceUrl: "https://user:secret@github.com/owner/repo" }, { unexpected: true }]) {
    assert.throws(() => validatedAcquisition({ ...fields, ...change }, sha));
  }
  const colab = { sourceUrl: "https://colab.research.google.com/drive/public_id", acquiredSourceSha256: sha };
  assert.deepEqual(validatedAcquisition(colab, sha), colab);
  assert.throws(() => validatedAcquisition({ ...colab, commitSha: commit }, sha));
});

test("generic acquisition accepts public download queries but rejects credentials and GitHub pinning bypasses", () => {
  const sha = "a".repeat(64);
  const record = (sourceUrl: string) => ({ sourceUrl, acquiredSourceSha256: sha });
  for (const url of ["https://example.org/download?id=42&format=pdf", "http://example.org:8080/report.pdf#page=2", "https://colab.research.google.com/drive/document?usp=sharing"]) {
    assert.deepEqual(validatedAcquisition(record(url), sha), record(url));
  }
  for (const url of ["https://alice:password@example.org/report", "https://example.org/report?access_token=secret",
    "https://example.org/report?X-Amz-Signature=secret", "https://example.org/report#access_token=secret",
    "ftp://example.org/report", "https://github.com/a/b/blob/main/report.pdf", "https://raw.githubusercontent.com/a/b/main/report.pdf"]) {
    assert.throws(() => validatedAcquisition(record(url), sha));
  }
  assert.throws(() => validatedAcquisition({ ...record("https://example.org/report"), commitSha: "b".repeat(40) }, sha));
});

test("generic HTTP acquisition preserves approved bytes and provenance across both registry writers", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-http-acquisition-"));
  const bytes = Buffer.from("<html><body><p>Approved synthetic source content.</p></body></html>");
  const server = createServer((request, response) => {
    assert.equal(request.url, "/download?id=42&format=html");
    response.writeHead(200, { "Content-Type": "text/html" }); response.end(bytes);
  });
  try {
    await initializeTestProject(root);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const sourceUrl = `http://127.0.0.1:${address.port}/download?id=42&format=html`;
    const downloaded = Buffer.from(await (await fetch(sourceUrl)).arrayBuffer());
    const source = "sources/download.html";
    await writeFile(join(root, source), downloaded, { flag: "wx" });
    await assert.rejects(writeFile(join(root, source), "replacement", { flag: "wx" }), { code: "EEXIST" });
    await processBasicTextSource(root, source);
    const exec = promisify(execFile);
    const extract = () => exec("python", ["-B", join(root, ".editorlm/tools/extract-source.py"), "--project-root", root, "--source", source]);
    await extract();
    const read = await readSourceText(root, source);
    const acquisition = { sourceUrl, acquiredSourceSha256: createHash("sha256").update(downloaded).digest("hex") };
    await updateSourceNavigation(root, source, read.version, { acquisition });
    await updateSourceNavigation(root, source, read.version, { acquisition }); // Identical retry.
    await assert.rejects(updateSourceNavigation(root, source, read.version, { acquisition: { ...acquisition, sourceUrl: "https://example.invalid/changed" } }), /acquisition/i);
    await extract();
    assert.deepEqual((await readSourceRegistry(root)).sources[source]!.acquisition, acquisition);
    assert.deepEqual(await readFile(join(root, source)), bytes);
    assert.equal(Object.hasOwn(acquisition, "commitSha"), false);
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
