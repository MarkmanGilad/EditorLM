import { coverageAdapter, coverageDomains } from "../src/shared/sourceCoverage.js";
/** Explicit synthetic publication for tests that hand-author canonical artifacts. */
export function publishFixtureCoverage(record: any): void {
  const p = record.lastProcessed;
  p.sourceSha256 = record.sourceSha256;
  p.coverage = { schemaVersion: 1, adapter: coverageAdapter(record.format), sourceSha256: record.sourceSha256,
    canonicalTextSha256: p.canonicalTextSha256, locationMapSha256: p.locationMapSha256 ?? null,
    scope: { kind: "whole", context: "Synthetic fixture", description: "Entire constructed fixture" },
    tool: { name: "Test fixture publisher", version: "1" },
    domains: coverageDomains[record.format]!.map(domain => ({ id: domain, domain, status: "reviewed", scanned: true,
      presence: "present", capabilities: ["detect", "extract"], note: "Constructed fixture fully known", basis: "Test author supplied every fixture unit" })) };
}
