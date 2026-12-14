import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { disposeSourceProcessingQueues, sourceProcessingHasPendingWork } from "../src/tools/managedToolService.js";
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

/** The registry can publish completion before the worker's final scan releases
 * its lock. Do not race that scan or leave it writing into a deleted fixture. */
export async function removeSourceProcessingFixture(root: string): Promise<void> {
  disposeSourceProcessingQueues();
  const deadline = Date.now() + 10_000;
  while (sourceProcessingHasPendingWork()) {
    assert.ok(Date.now() < deadline, "Source processing did not stop before fixture cleanup");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
