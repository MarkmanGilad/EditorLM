import * as fs from "node:fs";
import * as path from "node:path";

type ScheduleNode = Record<string, unknown>;

export interface ImpairmentScheduleSearchOptions {
  query?: string;
  chapter?: string;
  provisionId?: string;
  limit?: number;
}

export interface ImpairmentScheduleResult {
  scope: string;
  currency: string;
  sourceFiles: Record<string, string>;
  results: Array<{
    provisionId: string;
    chapter: string;
    chapterDescription: string;
    title: string;
    path: string[];
    conditions: Array<{ provisionId: string; text: string; disability: string | number | null }>;
    provision?: ScheduleNode;
  }>;
}

interface Manifest {
  scope: string;
  currency: string;
  sourceFiles: Record<string, string>;
}

interface ScheduleData {
  manifest: Manifest;
  navigation: ScheduleNode;
  chapterDescriptions: Record<string, string>;
  full: ScheduleNode;
  provisionIds: Set<string>;
}

interface Candidate {
  provisionId: string;
  chapter: string;
  title: string;
  path: string[];
  text: string;
  score: number;
}

export function searchImpairmentSchedule(options: ImpairmentScheduleSearchOptions, dataDirectory = resolveDataDirectory()): ImpairmentScheduleResult {
  const query = options.query?.trim() ?? "";
  const provisionId = options.provisionId?.trim();
  if (!query && !provisionId) throw new Error("query or provision_id is required.");
  const limit = options.limit ?? 8;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("limit must be an integer from 1 through 20.");
  const data = loadScheduleData(dataDirectory);
  const chapter = options.chapter?.trim();
  if (chapter && !Object.hasOwn(data.navigation, chapter)) throw new Error("chapter must name a schedule chapter.");

  const results = provisionId
    ? [resultForId(data, provisionId)]
    : searchCandidates(data, query, chapter, limit).map((candidate) => resultForId(data, candidate.provisionId));
  return {
    scope: data.manifest.scope,
    currency: data.manifest.currency,
    sourceFiles: data.manifest.sourceFiles,
    results: uniqueResults(results),
  };
}

function loadScheduleData(directory: string): ScheduleData {
  return {
    manifest: readJson<Manifest>(path.join(directory, "editorlm_manifest.json")),
    navigation: readJson<ScheduleNode>(path.join(directory, "statute_no_disability.json")),
    chapterDescriptions: readJson<Record<string, string>>(path.join(directory, "chapter_description.json")),
    full: readJson<ScheduleNode>(path.join(directory, "statute_dict.json")),
    provisionIds: new Set(readJson<string[]>(path.join(directory, "para_ids.json"))),
  };
}

function searchCandidates(data: ScheduleData, query: string, chapterFilter: string | undefined, limit: number): Candidate[] {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) throw new Error("query must contain Hebrew or English letters or digits.");
  const candidates: Candidate[] = [];
  for (const [chapter, node] of Object.entries(data.navigation)) {
    if (chapterFilter && chapter !== chapterFilter) continue;
    visit(node, [chapter], (current, nodePath) => {
      const text = `${nodeTitle(current)} ${nodePath.join(" ")}`;
      const directScore = matchScore(normalizedQuery, normalize(text));
      const chapterScore = matchScore(normalizedQuery, normalize(data.chapterDescriptions[chapter] ?? ""));
      const score = directScore * 10 + chapterScore;
      if (score === 0) return;
      const resolvedId = nearestProvisionId(nodePath, data.provisionIds);
      if (!resolvedId) return;
      candidates.push({ provisionId: resolvedId, chapter, title: titleAt(data.full, resolvedId), path: resolvedId.split("-"), text, score });
    });
  }
  return candidates
    .sort((left, right) => right.score - left.score || left.text.localeCompare(right.text, "he"))
    .slice(0, limit);
}

function resultForId(data: ScheduleData, provisionId: string): ImpairmentScheduleResult["results"][number] {
  const node = nodeAt(data.full, provisionId);
  if (!node) throw new Error("provision_id does not identify a managed impairment provision.");
  const path = provisionId.split("-");
  const chapter = path[0];
  return {
    provisionId,
    chapter,
    chapterDescription: data.chapterDescriptions[chapter] ?? "",
    title: nodeTitle(node),
    path,
    conditions: flattenConditions(node, path),
    provision: node,
  };
}

function visit(node: unknown, nodePath: string[], callback: (node: ScheduleNode, nodePath: string[]) => void): void {
  if (!isRecord(node)) return;
  callback(node, nodePath);
  for (const [key, child] of Object.entries(node)) {
    if (key !== "שם הסעיף" && key !== "נכות" && key !== "הערה") visit(child, [...nodePath, key], callback);
  }
}

function flattenConditions(node: ScheduleNode, nodePath: string[]): Array<{ provisionId: string; text: string; disability: string | number | null }> {
  const values: Array<{ provisionId: string; text: string; disability: string | number | null }> = [];
  visit(node, nodePath, (current, currentPath) => {
    const disability = current["נכות"];
    if (disability !== undefined) {
      values.push({
        provisionId: currentPath.join("-"),
        text: nodeTitle(current),
        disability: typeof disability === "string" || typeof disability === "number" ? disability : null,
      });
    }
  });
  return values;
}

function nearestProvisionId(nodePath: string[], provisionIds: Set<string>): string | undefined {
  for (let length = nodePath.length; length > 0; length -= 1) {
    const candidate = nodePath.slice(0, length).join("-");
    if (provisionIds.has(candidate)) return candidate;
  }
  return undefined;
}

function nodeAt(tree: ScheduleNode, provisionId: string): ScheduleNode | undefined {
  let current: unknown = tree;
  for (const part of provisionId.split("-")) {
    if (!isRecord(current) || !Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return isRecord(current) ? current : undefined;
}

function titleAt(tree: ScheduleNode, provisionId: string): string {
  return nodeTitle(nodeAt(tree, provisionId) ?? {});
}

function nodeTitle(node: ScheduleNode): string {
  return typeof node["שם הסעיף"] === "string" ? node["שם הסעיף"] : "";
}

function matchScore(query: string, text: string): number {
  if (text === query) return 3;
  if (text.includes(query)) return 2;
  return text.split(" ").some((part) => part.startsWith(query)) ? 1 : 0;
}

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0591-\u05C7]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function uniqueResults(results: ImpairmentScheduleResult["results"]): ImpairmentScheduleResult["results"] {
  const seen = new Set<string>();
  return results.filter((result) => !seen.has(result.provisionId) && (seen.add(result.provisionId), true));
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function isRecord(value: unknown): value is ScheduleNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveDataDirectory(): string {
  const packaged = path.join(__dirname, "data");
  if (fs.existsSync(packaged)) return packaged;
  return path.resolve(process.cwd(), "resources", "Law");
}
