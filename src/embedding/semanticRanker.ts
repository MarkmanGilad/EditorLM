export interface RankedVector<T> {
  item: T;
  score: number;
}

export function rankByCosine<T>(
  query: readonly number[],
  candidates: ReadonlyArray<{ item: T; vector: readonly number[] }>,
  limit: number,
): RankedVector<T>[] {
  if (query.length === 0 || !query.every(Number.isFinite)) throw new Error("Query vector is invalid.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Semantic result limit must be between 1 and 50.");
  const queryNorm = vectorNorm(query);
  if (queryNorm === 0) throw new Error("Query vector has zero magnitude.");
  return candidates
    .map(({ item, vector }) => {
      if (vector.length !== query.length || !vector.every(Number.isFinite)) throw new Error("Stored vector is incompatible.");
      const denominator = queryNorm * vectorNorm(vector);
      const score = denominator === 0 ? -1 : dot(query, vector) / denominator;
      return { item, score };
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
}

export function serializeVector(vector: readonly number[]): Buffer {
  if (vector.length === 0 || !vector.every(Number.isFinite)) throw new Error("Embedding vector is invalid.");
  const values = new Float32Array(vector);
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength);
}

export function deserializeVector(value: Uint8Array): number[] {
  if (value.byteLength === 0 || value.byteLength % 4 !== 0) throw new Error("Stored embedding vector is invalid.");
  const bytes = Buffer.from(value);
  const aligned = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return [...new Float32Array(aligned)];
}

function dot(left: readonly number[], right: readonly number[]): number {
  return left.reduce((total, value, index) => total + value * right[index]!, 0);
}

function vectorNorm(vector: readonly number[]): number {
  return Math.sqrt(vector.reduce((total, value) => total + value * value, 0));
}
