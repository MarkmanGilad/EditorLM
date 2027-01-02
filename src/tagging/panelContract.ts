import type * as vscode from "vscode";
import type { InterfaceLocale } from "../core/languages.js";

/** A project-local, transient projection. Do not put text, filters, IDs or checks in getState/settings. */
export interface PanelTag {
  id: string;
  name: string;
  color: string;
  definition: string;
}

export interface PanelDocument {
  id: string;
  // Opaque, for comparing successive projections only. Never accepted as an action.
  selectionKey: string;
  path: string;
  tagIds: string[];
  issue?: string;
}

export type ContentKind = "text" | "row" | "description" | "alternative" | "uncertain";
export interface PanelPassage {
  id: string;
  // Verified selection, independent of tag links and their timestamps.
  selectionKey: string;
  documentId: string;
  tagIds: string[];
  kind: ContentKind;
  text: string;
  location: string;
  caveat?: string;
  canOpenOriginal?: boolean;
  before: string;
  after: string;
  note: string;
  // Each string is independently searchable. Never join across source units, speakers or annotation IDs.
  searchUnits: string[];
  review?: { reason: string; candidate?: string };
}

export interface PanelState {
  locale: InterfaceLocale;
  // Pass this back with actions. An out-of-date selection is never applied silently.
  token: string;
  scopeId: string; // transient per open window and project root, never a filesystem path
  tags: PanelTag[]; // recent first, otherwise alphabetical
  documents: PanelDocument[];
  passages: PanelPassage[]; // in reading order
  currentDocumentId?: string;
  quickTagName?: string;
  canUndo: boolean;
  undoBatchFor?: string; // previous panel token only while this exact batch is last
  canRedo: boolean;
  highlightsVisible: boolean;
  error?: string;
}

/** Never accept a path or a free-form command from the webview. */
export type PanelAction =
  | { type: "open" | "original" | "copy" | "note" | "deletePassage" | "approve" | "reselect"; id: string }
  | { type: "openDocument" | "editTag" | "deleteTag" | "purgeDocument" | "purgePassage"; id: string }
  | { type: "tagPassages" | "untagPassages" | "tagDocuments" | "untagDocuments"; ids: string[] }
  | { type: "quickTag" | "toggleHighlights" | "undo" | "redo" | "export" | "backups" | "restore" | "refresh" | "purgeProject" | "help" };

export interface PanelHost {
  state(): Promise<PanelState>;
  // false means cancelled/unchanged. Show a contextual failure if rejected. Clear checks only after success.
  perform(action: PanelAction, token: string): Promise<boolean>;
}

export interface PanelFocus {
  passageId?: string;
  documentIds?: string[];
  passageIds?: string[];
  review?: boolean;
}

// createTagView(context: vscode.ExtensionContext, host: PanelHost): TagView
// owns registration and UI for editorlm.tags under Explorer. No file IO, clipboard or commands other
// than focusing this view and reading its own packaged resources. Context disposes the returned view.
export interface TagView extends vscode.Disposable {
  refresh(): void;
  show(focus?: PanelFocus): Promise<void>;
}

export function tagSearchKey(text: string): string {
  return text.trim().normalize("NFC").replace(/[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().toLowerCase();
}

export function passageSearchKey(text: string): string {
  return text.trim().normalize("NFC").replace(/\s+/gu, " ").toLowerCase();
}
