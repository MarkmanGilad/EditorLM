import type * as vscode from "vscode";
import type { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";

// Canonical offsets are half-open UTF-16 positions in the original text (including CRLF).
// The snapshot stays in the trusted extension host. Only the visible range may reach a webview.
export interface ViewerSnapshot {
  uri: vscode.Uri;
  root: string;
  source: string;
  canonical: Awaited<ReturnType<typeof inspectCanonicalTextReadiness>>;
  // Colors are #rrggbb. Only concise tag labels are exposed, never private notes.
  highlights: { id: string; start: number; end: number; quote: string; color: string; label?: string }[];
}

export interface ViewerSelection {
  uri: vscode.Uri;
  sourceSha256: string;
  canonicalTextSha256: string;
  start: number;
  end: number;
  quote: string;
}

export interface ViewerHooks {
  snapshot(uri: vscode.Uri): Promise<ViewerSnapshot | undefined>;
  tag(selection: ViewerSelection): Promise<void>;
  openText(uri: vscode.Uri, page?: number): Promise<void>;
  details(id: string): Promise<void>;
}

export interface TagViewers extends vscode.Disposable {
  refresh(uri?: vscode.Uri): void;
  reveal(uri: vscode.Uri, id: string): Promise<boolean>;
  tagActive(): Promise<boolean>;
}
