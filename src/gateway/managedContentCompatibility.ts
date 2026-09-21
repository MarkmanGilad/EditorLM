/** Minimum managed bodies accepted by this client tool contract. These are
 * compatibility floors, not a cache or an exact deployment/catalog pin. */
export const managedContentMinimumVersions: Readonly<Record<string, string>> = {
  workflow: "1.0.24",
  "editorlm-corpus": "1.0.20",
  "editorlm-draft": "1.0.20",
  "editorlm-embedding": "1.0.17",
  "editorlm-evidence-packet": "1.0.9",
  "editorlm-evidence-assessment": "1.0.22",
  "editorlm-finalize": "1.0.26",
  "editorlm-medical-committee-argument": "1.1.26",
  "editorlm-medical-evidence-classification": "1.1.31",
  "editorlm-plan": "1.0.21",
  "editorlm-project-subject": "1.0.9",
  "editorlm-document-review": "1.0.26",
  "editorlm-source-summary": "1.0.0",
  "editorlm-source-processing": "1.0.111",
  "editorlm-source-acquisition": "1.0.2",
};

export function requireCompatibleManagedContent(name: string, version: string): void {
  const floor = managedContentMinimumVersions[name];
  // Future independent capabilities retain their server/client compatibility
  // contract; this list only covers bodies tied to our known tool surface.
  if (!floor) return;
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (match) {
    const required = floor.split('.').map(BigInt);
    for (let i = 0; i < 3; i++) {
      const actual = BigInt(match[i + 1]!);
      if (actual > required[i]!) return;
      if (actual < required[i]!) throw new Error("managed_service_update_required");
    }
    if (!match[4]) return;
  }
  throw new Error("managed_service_update_required");
}
