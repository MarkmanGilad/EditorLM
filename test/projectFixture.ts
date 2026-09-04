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
