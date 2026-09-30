import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import test from "node:test";
import { isSystemSource } from "../src/sources/regulationsDescription.js";
import { renderCorpus } from "../src/sources/sourceRegistry.js";

test("system-source display and corpus rendering agree in TypeScript and Python on shared cases", async () => {
  const fixture = "test/fixtures/systemSourceDisplay.json";
  const cases = JSON.parse(await readFile(fixture, "utf8"));
  const python = await promisify(execFile)("python", ["-B", "-c", [
    "import json,sys",
    "sys.path.insert(0,'resources/project-shell/tools')",
    "from registry_state import is_system_source,render_corpus",
    "cases=json.load(open(sys.argv[1],encoding='utf-8'))",
    "print(json.dumps([{'marker':is_system_source(c['source'],c['record']),'corpus':render_corpus({'sources':{c['source']:{**c['record'],'format':'html'}}})} for c in cases]))"
  ].join(";"), fixture]);
  const results = JSON.parse(python.stdout);
  cases.forEach((row: any, i: number) => {
    assert.equal(isSystemSource(row.source, row.record), row.expected, row.name);
    assert.equal(results[i].marker, row.expected, row.name);
    const corpus = renderCorpus({ sources: { [row.source]: { ...row.record, format: "html" } } });
    assert.equal(corpus, results[i].corpus, row.name);
    assert.ok(corpus.includes(`- System source: ${row.expected ? "yes" : "no"}`), row.name);
  });
});
