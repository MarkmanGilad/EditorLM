export const embeddingModel = "text-embedding-3-large";
export const embeddingIndexSchemaVersion = 8;
export const embeddingChunkerVersion = "page-1500-v1";

export interface PageSpan {
  pageNumber: number;
  lineStart: number;
  lineEnd: number;
}

export interface SourceLocation {
  sourcePath?: string;
  pageNumber?: number;
  sourceLocation: string;
  kind?: string;
  parsedTextLineStart: number;
  parsedTextLineEnd: number;
  pdfTextExtraction?: { version: number; method: string; tables?: unknown[]; warnings?: unknown[] };
}

export interface EmbeddableSource {
  sourceRevision?: import("../shared/sourceState.js").SourceRevision;
  reviewState?: CanonicalReviewState;
  relativePath: string;
  format: string;
  canonicalTextPath: string;
  text: string;
  sourceFingerprint: string;
  modifiedAtMs: number;
  sizeBytes: number;
  locations: SourceLocation[];
  reviewSuggestions?: ReviewSuggestion[];
}

export interface CanonicalReviewState {
  verification: "not_assessed";
  ocrReviewStatus: string | null;
  pendingOcrPages: number;
  unresolvedOcrPages: number;
  pendingVisualItems: number | null;
  pendingDomains: string[];
}

export interface ReviewSuggestion {
  pageNumber: number;
  sourceLocation: string;
  note: string;
  deferred: boolean;
}

export interface EmbeddingChunk {
  id: string;
  sourcePath: string;
  sourceFingerprint: string;
  ordinal: number;
  text: string;
  textFingerprint: string;
  lineStart: number;
  lineEnd: number;
  sourceLocations: string[];
  pageStart?: number;
  pageEnd?: number;
  pages?: number[];
  pageSpans?: PageSpan[];
  inputTokens: number;
}

export type AccountAllowanceSnapshot = import("../gateway/accountSnapshot.js").EditorLmAllowanceSnapshot;

export type EmbeddingScope = import("../shared/sourceState.js").SourceApproval["scope"];

export interface EmbeddingQuote {
  excludedSources?: import("./projectCorpus.js").SearchSourceExclusion[];
  sourceScopes?: Record<string, EmbeddingScope>;
  quoteId: string;
  createdAt: string;
  expiresAt: string;
  sourcePaths: string[];
  sourceSetFingerprint: string;
  chunkCount: number;
  changedChunkCount: number;
  reusedChunkCount: number;
  inputTokens: number;
  allowanceRemainingBefore?: number;
  allowanceRemainingAfterMaximum?: number;
  balanceUnit?: "microcredits";
  availableCreditUnits?: string;
  model: string;
  pricingVersion: string;
  estimatedProviderMicrousd?: number;
}

export interface EmbeddingStatus {
  model: string;
  indexedSources: number;
  indexedChunks: number;
  staleSources: string[];
  accountSnapshot?: AccountAllowanceSnapshot;
}

export interface SemanticSearchResult {
  sourceRevision: import("../shared/sourceState.js").SourceRevision;
  reviewState?: CanonicalReviewState;
  reviewSuggestions?: ReviewSuggestion[];
  sourcePath: string;
  sourceFingerprint: string;
  lineStart: number;
  lineEnd: number;
  sourceLocations: string[];
  pageStart?: number;
  pageEnd?: number;
  pages?: number[];
  pageSpans?: PageSpan[];
  excerpt: string;
  excerptWithheld?: true;
  excerptFromCurrentText?: true;
  readingOrderWarnings?: import("../shared/pdfReview.js").ReadingOrderWarning[];
  readingOrderNote?: string;
  tableCells?: import("../shared/pdfReview.js").PdfTableCell[];
  tableCellsTruncated?: true;
  score: number;
  stale?: true;
}
