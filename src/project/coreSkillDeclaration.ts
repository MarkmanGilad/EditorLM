import * as fs from "node:fs/promises";
import { join } from "node:path";

/** Shared by setup preflight and managed refresh; never writes project state. */
export async function validateCoreSkillDeclaration(names: readonly string[]): Promise<void> {
  const entries = await fs.readdir(join(__dirname, "../../../resources/project-shell/skills/stubs"), { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return fs.readdir(join(__dirname, "../resources/project-shell/skills/stubs"), { withFileTypes: true });
  });
  const bundled = new Set(entries.filter(entry => entry.isDirectory() && !entry.name.startsWith("medical-"))
    .map(entry => `editorlm-${entry.name}`));
  const declared = new Set(names);
  // These envelopes are deliberately prebundled for separately published service features;
  // each installs only after a signed core release declares it.
  const deferred = new Set(["editorlm-source-acquisition", "editorlm-report-issue"]);
  if ([...bundled].some(name => !deferred.has(name) && !declared.has(name))
    || [...declared].some(name => !bundled.has(name))) {
    throw new Error("capability_skill_declaration_mismatch");
  }
}
