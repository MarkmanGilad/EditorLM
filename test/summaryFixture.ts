import { currentSourceVersion, readSourceRegistry, updateSourceNavigation } from "../src/sources/sourceRegistry.js";
/** Explicitly select summary work in fixtures that exercise summary publication. */
export async function selectFixtureSummary(root: string, source: string, contexts: string[] = []): Promise<void> {
  const record = (await readSourceRegistry(root)).sources[source]!;
  await updateSourceNavigation(root, source, await currentSourceVersion(root, source, record), { approval: {
    id: `fixture-${record.sourceId}-${contexts.join("-") || "combined"}`, domains: ["summary"],
    scope: { kind: "whole_source" }, contexts, maintainOnUpdate: true,
    requestQuote: "Create and maintain the selected fixture summary."
  } });
}
