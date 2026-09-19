import assert from "node:assert/strict";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";

/** Wait for the persisted request and worker ownership to settle, not merely
 * for a tool's queued/started response or the first canonical publication. */
export async function waitForSourceProcessing(root: string, source: string) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const record = (await readSourceRegistry(root)).sources[source];
    assert.ok(record, `Missing registered source: ${source}`);
    if (!record.extractionRequest && !record.activeOperations?.extraction) return record;
    assert.ok(Date.now() < deadline, `Source processing did not settle: ${source}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
