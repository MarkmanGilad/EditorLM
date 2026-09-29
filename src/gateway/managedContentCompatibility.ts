/** Minimum managed bodies accepted by this client tool contract. These are
 * compatibility floors, not a cache or an exact deployment/catalog pin. */
export const managedContentMinimumVersions: Readonly<Record<string, string>> = {
  workflow: "1.0.34",
  "editorlm-corpus": "1.0.26",
  "editorlm-draft": "1.0.28",
  "editorlm-embedding": "1.0.22",
  "editorlm-evidence-packet": "1.0.18",
  "editorlm-evidence-assessment": "1.0.29",
  "editorlm-finalize": "1.0.34",
  "editorlm-medical-committee-argument": "1.1.36",
  "editorlm-medical-evidence-classification": "1.1.39",
  "editorlm-plan": "1.0.29",
  "editorlm-project-subject": "1.0.12",
  "editorlm-document-review": "1.0.33",
  "editorlm-source-processing": "1.0.117",
  "editorlm-source-acquisition": "1.0.4",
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
