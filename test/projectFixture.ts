import { ManagedToolService } from "../src/tools/managedToolService.js";
import { readSourceRegistry } from "../src/sources/sourceRegistry.js";
import { sourceContentBinding, type SourceLifecycle } from "../src/shared/sourceState.js";
import { initializeProject } from "../src/project/projectInitializer.js";
import { writeProjectCapabilities } from "../src/capabilities/projectState.js";

const coreSkills = [
  "corpus", "project-subject", "source-processing", "resolve-unclear-sources", "research", "evidence-review",
  "embedding", "plan", "draft", "review", "finalize", "evidence-packet",
];

export async function initializeTestProject(root: string, languages: Parameters<typeof initializeProject>[1] = { conversation: "English", artifact: "English" }): Promise<void> {
  await writeProjectCapabilities(root, {
    schemaVersion: 1,
    hosts: ["codex"],
    enabled: { "editorlm.core": { version: "1.4.0", enabledAt: new Date().toISOString(), skills: coreSkills.map(name => ({ name: `editorlm-${name}`, description: `Test declaration for ${name}.` })) } },
    pendingReload: false,
  });
  await initializeProject(root, languages);
}

/** Submit through the public queue contract, including its current optimistic-lock token. */
export async function submitFixturePageReview(service: ManagedToolService, ...args: Parameters<ManagedToolService["submitSourcePageReview"]>) {
  const queue = await service.getSourceReviewQueue(args[0], "all");
  return service.submitSourcePageReview(args[0], args[1], args[2], args[3], args[4], args[5], queue.version);
}

export async function fixtureSourceBinding(root: string, source: string) {
  const record = (await readSourceRegistry(root)).sources[source]!;
  return sourceContentBinding(record as typeof record & SourceLifecycle);
}
