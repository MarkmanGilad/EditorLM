import type * as vscode from "vscode";
import type { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";

// Canonical offsets are half-open UTF-16 positions in the original text (including CRLF).
// The snapshot stays in the trusted extension host. Only the visible range may reach a webview.
export interface ViewerSnapshot {
  uri: vscode.Uri;
  root: string;
  source: string;
  annotationToken: string;
  canonical: Awaited<ReturnType<typeof inspectCanonicalTextReadiness>>;
  // Colors are #rrggbb. Only concise tag labels are exposed, never private notes.
  highlights: { id: string; start: number; end: number; quote: string; color: string; label?: string }[];
}

// Raw canonical UTF-16 range, half-open. PDF coordinates are unrotated and zoom independent.
// Structural Word offsets refer to the matched text unit in the original source part.
export type ViewerFragment = { start: number; end: number } & (
  | { kind: "pdf"; page: number; basis: "pdf-user-space"; quads: number[][] }
  | { kind: "docx"; sourcePart: string; elementId: string; structuralPath: string; from: number; to: number }
);

// Host-only publication identity. Never take a version or a map hash from the viewer.
export type ViewerSelection = ViewerSnapshot["canonical"]["version"] & {
  uri: vscode.Uri;
  locationMapSha256: string;
  start: number;
  end: number;
  quote: string;
  fragments?: ViewerFragment[];
};

export interface ViewerHooks {
  snapshot(uri: vscode.Uri): Promise<ViewerSnapshot | undefined>;
  tag(selection: ViewerSelection, isCurrent: () => boolean): Promise<void>;
  openText(uri: vscode.Uri, page?: number): Promise<void>;
  details(id: string): Promise<void>;
}

export interface TagViewers extends vscode.Disposable {
  refresh(uri?: vscode.Uri): void;
  reveal(uri: vscode.Uri, id: string, accepts: (snapshot: ViewerSnapshot) => boolean): Promise<boolean>;
  tagActive(): Promise<boolean>;
}
