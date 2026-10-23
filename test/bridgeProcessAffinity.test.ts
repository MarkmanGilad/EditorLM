import assert from "node:assert/strict";
import test from "node:test";
import { bridgeAncestorPids } from "../src/mcp/bridgeProcessAffinity.js";

test("Linux ancestry handles process names with spaces and parentheses", async () => {
  const values: Record<number, string> = { 30: "30 (MCP (agent)) S 20 0", 20: "20 (extension host) S 1 0" };
  assert.deepEqual(await bridgeAncestorPids("linux", 30, async pid => values[pid]), [30, 20]);
});
test("ancestry stops at missing, malformed or cyclic kernel records", async () => {
  assert.deepEqual(await bridgeAncestorPids("linux", 30, async () => { throw Error("gone"); }), [30]);
  assert.deepEqual(await bridgeAncestorPids("linux", 30, async () => "31 (foreign) S 20"), [30]);
  assert.deepEqual(await bridgeAncestorPids("linux", 30, async () => "30 (agent) S invalid"), [30]);
  assert.deepEqual(await bridgeAncestorPids("linux", 30, async () => "30 (agent) S 30"), [30]);
  assert.equal((await bridgeAncestorPids("linux", 1000, async pid => `${pid} (agent) S ${pid - 1}`)).length, 64);
});
test("non-Linux and invalid roots do not inspect process files", async () => {
  const fail = async () => { assert.fail("unexpected read"); return ""; };
  assert.deepEqual(await bridgeAncestorPids("win32", 30, fail), []);
  assert.deepEqual(await bridgeAncestorPids("linux", 1, fail), []);
  assert.deepEqual(await bridgeAncestorPids("linux", NaN, fail), []);
});
test("native Linux ancestry starts at the actual MCP parent", { skip: process.platform !== "linux" }, async () => {
  const chain = await bridgeAncestorPids();
  assert.equal(chain[0], process.ppid);
  assert.equal(new Set(chain).size, chain.length);
});
