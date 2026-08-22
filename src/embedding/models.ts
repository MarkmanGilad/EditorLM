export const embeddingModel = "text-embedding-3-large";
export const embeddingIndexSchemaVersion = 2;

export interface SourceLocation {
  sourceLocation: string;
  kind?: string;
  parsedTextLineStart: number;
  parsedTextLineEnd: number;
}

export interface EmbeddableSource {
  relativePath: string;
  format: string;
  canonicalTextPath: string;
  text: string;
  sourceFingerprint: string;
  modifiedAtMs: number;
  sizeBytes: number;
  locations: SourceLocation[];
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
  estimatedTokens: number;
}

export interface AccountAllowanceSnapshot {
  schemaVersion: 1;
  fetchedAt: string;
  expiresAt: string;
  accountStatus: "active" | "pending";
  allowanceTokens: number;
  usedTokens: number;
  reservedTokens: number;
  model: string;
  pricingVersion: string;
  inputMicrousdPerMillionTokens?: number;
}

export interface EmbeddingQuote {
  quoteId: string;
  createdAt: string;
  expiresAt: string;
  sourcePaths: string[];
  sourceSetFingerprint: string;
  chunkCount: number;
  changedChunkCount: number;
  reusedChunkCount: number;
  estimatedTokens: number;
  allowanceRemainingBefore: number;
  allowanceRemainingAfterMaximum: number;
  model: string;
  pricingVersion: string;
  estimatedProviderMicrousd?: number;
  queryAuthorizationHours: number;
}

export interface EmbeddingStatus {
  model: string;
  indexedSources: number;
  indexedChunks: number;
  staleSources: string[];
  queryAuthorizedUntil?: string;
  accountSnapshot?: AccountAllowanceSnapshot;
}

export interface SemanticSearchResult {
  sourcePath: string;
  sourceFingerprint: string;
  lineStart: number;
  lineEnd: number;
  sourceLocations: string[];
  excerpt: string;
  score: number;
  stale: boolean;
}
