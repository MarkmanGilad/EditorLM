import assert from "node:assert/strict";
import test from "node:test";

import { searchImpairmentSchedule } from "../src/impairmentSchedule/schedule.js";

test("local impairment schedule search returns a complete diabetes provision with provenance", () => {
  const result = searchImpairmentSchedule({ query: "סוכרת", limit: 3 });
  const diabetes = result.results.find((entry) => entry.provisionId === "פרק ראשון-4");
  assert.ok(diabetes);
  assert.equal(diabetes.chapter, "פרק ראשון");
  assert.match(diabetes.chapterDescription, /סוכרת/);
  assert.equal(diabetes.title, "סוכרת");
  assert.ok(diabetes.conditions.length > 0);
  assert.ok(diabetes.provision);
  assert.equal(result.sourceFiles.fullProvisions, "statute_dict.json");
  assert.match(result.currency, /Not independently verified/);
});

test("local impairment schedule uses chapter descriptions to route broad terms", () => {
  const result = searchImpairmentSchedule({ query: "אורו גניטלית", limit: 3 });
  assert.ok(result.results.length > 0);
  assert.ok(result.results.every((entry) => entry.chapter === "פרק שני"));
  assert.ok(result.results.every((entry) => entry.chapterDescription.includes("אורו-גניטלית")));
});

test("local impairment schedule accepts a provision ID, bounds results, and does not invent matches", () => {
  const provision = searchImpairmentSchedule({ provisionId: "פרק ראשון-4" });
  assert.equal(provision.results.length, 1);
  assert.equal(provision.results[0].provisionId, "פרק ראשון-4");
  assert.deepEqual(searchImpairmentSchedule({ query: "not-a-real-impairment", limit: 1 }).results, []);
  assert.throws(() => searchImpairmentSchedule({ query: "סוכרת", limit: 21 }), /1 through 20/);
});
