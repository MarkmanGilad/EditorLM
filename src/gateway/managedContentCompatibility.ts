/** Minimum managed bodies accepted by this client tool contract. These are
 * compatibility floors, not a cache or an exact deployment/catalog pin. */
export const managedContentMinimumVersions: Readonly<Record<string, string>> = {
  workflow: "1.0.18",
  guide: "1.0.74",
  "guide-topic": "1.0.0",
  "editorlm-corpus": "1.0.14",
  "editorlm-draft": "1.0.17",
  "editorlm-embedding": "1.0.11",
  "editorlm-evidence-packet": "1.0.7",
  "editorlm-evidence-review": "1.0.18",
  "editorlm-finalize": "1.0.23",
  "editorlm-handwriting-transcription": "1.0.6",
  "editorlm-medical-committee-argument": "1.1.23",
  "editorlm-medical-evidence-classification": "1.1.27",
  "editorlm-plan": "1.0.17",
  "editorlm-project-subject": "1.0.7",
  "editorlm-research": "1.0.15",
  "editorlm-resolve-unclear-sources": "1.0.25",
  "editorlm-review": "1.0.23",
  "editorlm-source-processing": "1.0.95",
  "editorlm-github-projects": "1.0.0",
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
