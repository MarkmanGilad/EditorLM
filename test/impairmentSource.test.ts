import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { extractLawProvision } from "../src/impairmentSchedule/sourceExtractor.js";

test("source extraction returns only the requested anchored provision as readable text", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-law-source-"));
  try {
    const html = '<html><body><a name="Seif51"></a><h2>סוכרת</h2><p>4. הנוסח המלא&nbsp; 10%</p><a name="Seif52"></a><h2>מחלות ריאה</h2></body></html>';
    const sourcePath = join(root, "DisabilityStatue.html");
    await writeFile(sourcePath, html, "utf8");
    const result = await extractLawProvision(sourcePath, {
      sourceProvisionId: "פרק ראשון-4",
      startAnchor: "Seif51",
      endAnchor: "Seif52",
      fragmentSha256: createHash("sha256").update('<a name="Seif51"></a><h2>סוכרת</h2><p>4. הנוסח המלא&nbsp; 10%</p>').digest("hex"),
      sourceVersion: "fixture-v1",
      sourceSha256: createHash("sha256").update(html).digest("hex"),
    });
    assert.match(result.sourceText, /סוכרת/);
    assert.match(result.sourceText, /הנוסח המלא 10%/);
    assert.doesNotMatch(result.sourceText, /מחלות ריאה/);
    assert.equal(result.sourceLocator.startAnchor, "Seif51");
    assert.equal(result.sourceLink, ".editorlm/law/impairment-schedule/DisabilityStatue.html#Seif51");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("source extraction fails closed on a source digest mismatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-law-source-digest-"));
  try {
    const sourcePath = join(root, "DisabilityStatue.html");
    await writeFile(sourcePath, '<a name="Seif51"></a><p>text</p>', "utf8");
    await assert.rejects(() => extractLawProvision(sourcePath, {
      sourceProvisionId: "פרק ראשון-4",
      startAnchor: "Seif51",
      fragmentSha256: "0".repeat(64),
      sourceVersion: "fixture-v1",
      sourceSha256: "0".repeat(64),
    }), /does not match the schedule release/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("sampled real HTML provisions correspond to their server JSON records", async () => {
  const lawRoot = join(process.cwd(), "gateway", "skill-service", "law");
  const sourcePath = join(process.cwd(), "resources", "Law", "DisabilityStatue.html");
  const manifest = JSON.parse(await readFile(join(lawRoot, "editorlm_manifest.json"), "utf8")) as Record<string, string>;
  const locators = JSON.parse(await readFile(join(lawRoot, "source_locators.json"), "utf8")) as Record<string, {
    sourceProvisionId: string;
    startAnchor: string;
    endAnchor?: string;
    fragmentSha256: string;
  }>;
  const structured = JSON.parse(await readFile(join(lawRoot, "statute_dict.json"), "utf8")) as Record<string, unknown>;
  const samples = ["פרק ראשון-4", "פרק ראשון-6", "פרק חמישי-37-1", "פרק שביעי-69-1", "פרק תשיעי-75-1"];
  for (const provisionId of samples) {
    const locator = locators[provisionId];
    assert.ok(locator, `missing locator for ${provisionId}`);
    const extracted = await extractLawProvision(sourcePath, {
      ...locator,
      sourceVersion: manifest.sourceVersion!,
      sourceSha256: manifest.sourceSha256!,
    });
    const node = nodeAt(structured, provisionId);
    assert.equal(extracted.sourceLink, `.editorlm/law/impairment-schedule/DisabilityStatue.html#${locator.startAnchor}`);
    const title = String(node["שם הסעיף"] ?? "");
    const titleWords = title.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
    assert.ok(titleWords.some((word) => extracted.sourceText.includes(word)), `title mismatch for ${provisionId}`);
    const percentages = collectPercentages(node);
    const compactSource = extracted.sourceText.replace(/\s+/g, "");
    assert.ok([...percentages].some((value) => compactSource.includes(`${value}%`)), `percentage mismatch for ${provisionId}`);
  }
});

function nodeAt(tree: Record<string, unknown>, provisionId: string): Record<string, unknown> {
  let current: unknown = tree;
  for (const part of provisionId.split("-")) {
    assert.equal(typeof current, "object");
    assert.ok(current !== null && !Array.isArray(current));
    current = (current as Record<string, unknown>)[part];
  }
  assert.ok(current !== null && typeof current === "object" && !Array.isArray(current));
  return current as Record<string, unknown>;
}

function collectPercentages(node: Record<string, unknown>): Set<string> {
  const values = new Set<string>();
  const visit = (current: unknown): void => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return;
    for (const [key, value] of Object.entries(current as Record<string, unknown>)) {
      if (key === "נכות" && (typeof value === "string" || typeof value === "number")) {
        const normalized = String(value).replace(/%|\s/g, "");
        if (/^\d+(?:\.\d+)?$/.test(normalized)) values.add(normalized);
      } else if (key !== "שם הסעיף" && key !== "הערה") {
        visit(value);
      }
    }
  };
  visit(node);
  return values;
}
