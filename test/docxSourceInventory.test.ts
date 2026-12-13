import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { validDocxInventory, validDocxMapping } from "../src/shared/visualSourceContract.js";
import { sourceCoverageComplete } from "../src/shared/sourceCoverage.js";

test("DOCX mapping validators agree on source, occurrence, snapshot and crop identity", async () => {
  const source = 'a'.repeat(64), id = 'b'.repeat(64);
  const item = { elementId: 'docx-' + 'c'.repeat(64), contextSha256: 'd'.repeat(64) };
  const mapping = { status: 'verified', method: 'agent_visual', sourceSha256: source, ...item,
    derivativeId: id, derivativeSha256: 'e'.repeat(64), manifestSha256: 'f'.repeat(64),
    derivativePath: `.editorlm/processed/fixture/review-derivative-${id}.pdf`,
    manifestPath: `.editorlm/processed/fixture/review-derivative-${id}.json`, pageStart: 1, pageEnd: 2, basis: 'fixture' };
  const cases: any[] = [mapping, { ...mapping, pageEnd: 1, crop: { left: 0, top: 0, right: 1, bottom: 1 } },
    ...[{ sourceSha256: id }, { elementId: 'other' }, { contextSha256: id }, { derivativeId: source },
      { manifestPath: '../outside.json' }, { pageStart: true }, { pageEnd: 0 },
      { crop: { left: 0, top: 0, right: 1, bottom: 1 } }, { pageEnd: 1, crop: { left: 1, top: 0, right: 0, bottom: 1 } }]
      .map(change => ({ ...mapping, ...change }))];
  const expected = cases.map(c => validDocxMapping(c, item, source));
  assert.deepEqual(expected, [true, true, ...Array(cases.length - 2).fill(false)]);
  const result = await promisify(execFile)('python', ['-B', '-c', "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from visual_source_contract import valid_docx_mapping;v=json.loads(sys.argv[1]);print(json.dumps([valid_docx_mapping(c,v['item'],v['source']) for c in v['cases']]))", JSON.stringify({ cases, item, source })]);
  assert.deepEqual(JSON.parse(result.stdout), expected);
});

test("Writer renderer isolates source/output and retains unresolved mapping", async () => {
  const result = await promisify(execFile)("python", ["-B", "-m", "unittest", "discover", "-s", "test", "-p", "document_renderer_test.py"]);
  const environment = await promisify(execFile)("python", ["-B", "test/office_renderer_environment_test.py", "-v"]);
  assert.ok(Number(environment.stderr.match(/Ran (\d+) tests/)?.[1]) >= 5, environment.stderr);
  assert.match(environment.stderr, /test_inventory_keeps_the_full_identity_of_each_regular_file.*\.\.\. ok/);
  assert.match(environment.stderr, /OK/);
  assert.ok(Number(result.stderr.match(/Ran (\d+) tests/)?.[1]) >= 15, result.stderr);
  assert.match(result.stderr, /OK/);
});

test("DOCX inventory validators reject malformed identities in both languages", async () => {
  const exec = promisify(execFile);
  const generated = await exec("python", ["-B", "-c", `import sys,json,tempfile
from pathlib import Path
sys.path[:0]=['test','resources/project-shell/tools']
from docx_source_probe import build_fixture
from docx_source import inventory_docx
with tempfile.TemporaryDirectory() as d: print(json.dumps(inventory_docx(build_fixture(Path(d)))))`]);
  const inventory = JSON.parse(generated.stdout);
  const cases: any[] = [inventory, null, {}, { ...inventory, scanComplete: false }, { ...inventory, sourceSha256: "0".repeat(64) }];
  for (const mutate of [
    (v: any) => { v.inventoryVersion = 1; },
    (v: any) => { v.inventoryVersion = 2; },
    (v: any) => { v.inventoryVersion = 3; },
    (v: any) => { v.inventoryVersion = 4; },
    (v: any) => { delete v.sections; },
    (v: any) => { v.sections[0].variants.pop(); },
    (v: any) => { v.sections[0].variants[0].story = "body/section[99]/header[default]"; },
    (v: any) => { v.sections[0].variants[0].eligible = false; },
    (v: any) => { v.parts = [null]; },
    (v: any) => { delete v.packageParts; },
    (v: any) => { v.packageParts = []; },
    (v: any) => { v.packageParts.push(v.packageParts[0]); },
    (v: any) => { v.packageParts.find((p: any) => p.sourcePart === v.visuals[0].images[0].sourcePart).sha256 = '0'.repeat(64); },
    (v: any) => { v.packageParts[0].status = 'uninterpreted_part'; },
    (v: any) => v.visuals.push(v.visuals[0]),
    (v: any) => { v.paragraphs[0].visualParent = {}; },
    (v: any) => { v.visuals[0].parentElementId = []; },
    (v: any) => { v.paragraphs[0].sourcePart = "../outside.xml"; },
    (v: any) => { delete v.paragraphs[0].sourceLocation; },
  ]) { const copy = structuredClone(inventory); mutate(copy); cases.push(copy); }
  const expected = cases.map(v => validDocxInventory(v, inventory.sourceSha256));
  assert.deepEqual(expected, [true, ...Array(cases.length - 1).fill(false)]);
  // Keep the payload off the Windows command line.
  const { spawn } = await import("node:child_process");
  const child = spawn("python", ["-B", "-c", "import sys,json;sys.path.insert(0,'resources/project-shell/tools');from visual_source_contract import valid_docx_inventory;v=json.load(sys.stdin);print(json.dumps([valid_docx_inventory(c,v['sha']) for c in v['cases']]))"]);
  let output = "", error = "";
  child.stdout.on("data", data => { output += data; }); child.stderr.on("data", data => { error += data; });
  const completed = new Promise<number | null>((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  child.stdin.end(JSON.stringify({ sha: inventory.sourceSha256, cases }));
  assert.equal(await completed, 0, error);
  assert.deepEqual(JSON.parse(output), expected);
});

test("DOCX completeness requires the inventory binding for the current publication", () => {
  const sourceSha256 = "a".repeat(64), canonicalTextSha256 = "b".repeat(64), locationMapSha256 = "c".repeat(64);
  const coverage = { schemaVersion: 1, adapter: "docx:7", sourceSha256, canonicalTextSha256, locationMapSha256,
    scope: { kind: "whole", context: "fixture", description: "fixture" }, tool: { name: "fixture", version: "1" },
    domains: ["text", "structure", "objects", "presentation"].map(domain => ({ id: domain, domain, status: "reviewed", presence: "present", scanned: true, capabilities: ["verify"], basis: "fixture", note: "fixture" })) };
  const p: any = { sourceSha256, canonicalTextSha256, locationMapSha256, coverage };
  const record = { format: "docx", sourceSha256, lastProcessed: p };
  assert.equal(sourceCoverageComplete(record), false);
  p.docxInventoryBinding = { version: 5, sourceSha256, canonicalTextSha256, locationMapSha256 };
  assert.equal(sourceCoverageComplete(record), true);
  assert.equal(sourceCoverageComplete({ ...record, lastProcessed: { ...p, docxInventoryBinding: { ...p.docxInventoryBinding, version: 4 } } }), false);
  assert.equal(sourceCoverageComplete({ ...record, lastProcessed: { ...p, docxInventoryBinding: { ...p.docxInventoryBinding, version: 3 } } }), false);
  assert.equal(sourceCoverageComplete({ ...record, lastProcessed: { ...p, docxInventoryBinding: { ...p.docxInventoryBinding, version: 1 } } }), false);
  assert.equal(sourceCoverageComplete({ ...record, lastProcessed: { ...p, docxInventoryBinding: { ...p.docxInventoryBinding, version: 2 } } }), false);
  for (const key of ["sourceSha256", "canonicalTextSha256", "locationMapSha256"]) {
    const changed = structuredClone(record); changed.lastProcessed.docxInventoryBinding[key] = "d".repeat(64);
    assert.equal(sourceCoverageComplete(changed), false);
  }
});

test("DOCX source inventory fixtures preserve text, occurrences and dependency identities", async () => {
  const result = await promisify(execFile)("python", ["-B", "-m", "unittest", "discover", "-s", "test", "-p", "docx_source_*test.py"]);
  assert.match(result.stderr, /Ran 25 tests/);
  assert.match(result.stderr, /OK/);
});

test("DOCX automatic completion covers tables and stored fields without waiving images or unsupported content", async () => {
  const result = await promisify(execFile)("python", ["-B", "-m", "unittest", "discover", "-s", "test", "-p", "docx_auto_completion_test.py"]);
  assert.match(result.stderr, /Ran 3 tests/); assert.match(result.stderr, /OK/);
});
