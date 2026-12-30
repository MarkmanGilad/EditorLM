import * as fs from "node:fs/promises";
import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import * as path from "node:path";
import { TextDecoder } from "node:util";
import { existingProjectPath, withProjectPathCache } from "../shared/projectPaths.js";
import { sourceRevision, type SourceLifecycle } from "../shared/sourceState.js";
import { inspectCanonicalTextReadiness } from "../sources/canonicalTextReadiness.js";
import { fileSha256, readSourceRegistry, registryRelative, type SourceRegistry } from "../sources/sourceRegistry.js";
import { canonicalTranscript, isTranscriptionProvider, segmentPrefix, type Transcript, type TextCorrections } from "../transcription/transcriptModel.js";
import { recordingId, transcriptionDirectory } from "../transcription/transcriptionWork.js";
import { visibleTranscriptPath, sourceOfTranscriptPath, readRecordingMarker, renderVisibleTranscript } from "../transcription/visibleTranscript.js";
import { anchorFor, Positions, type Content, type Span } from "./anchors.js";
import { canonicalContent, directContent, type Canonical, type TranscriptParts } from "./content.js";
import { ProjectBoundary, nestedProjectFolder } from "../shared/projectBoundary.js";
import { checkedTarget, markdown, pathKey, sha, TagError, type DocumentIdentity } from "./model.js";

const decode = (bytes: Buffer) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const missing = (e: unknown) => ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException)?.code ?? "");
const relativeTo = (root: string, file: string) => path.relative(root, file).split(path.sep).join("/").normalize("NFC");

export interface TagDocument {
  identity: DocumentIdentity;
  physical: string;
  content?: Content;
  canonical?: Canonical;
  error?: TagError;
}

function exposedPath(relative: string) {
  return relative.startsWith("sources/") || markdown(relative);
}

export function eligibility(relative: string) {
  if (!relative.startsWith("sources/")) return "working";
  return /^sources\/(?:starter|examples|templates)\//i.test(relative) ? "protected" : "source";
}

export function problem(error: unknown): TagError {
  return error instanceof TagError ? error : new TagError(missing(error) ? "missing" : "unavailable");
}

async function internal(root: string, relative: string) {
  if (/[\\:\0]/.test(relative) || relative.split("/").some(s => !s || /[ .]$/.test(s))) throw new TagError("outside_project");
  const actual = await existingProjectPath(root, relative);
  if (pathKey(relativeTo(await fs.realpath(root), actual)) !== pathKey(relative)) throw new TagError("outside_project");
  return actual;
}

function stamp(st: BigIntStats) {
  if (!st.isFile() || st.nlink !== 1n) throw new TagError("outside_project");
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.birthtimeNs].join("/");
}

async function track(root: string, relative: string) {
  const physical = await internal(root, relative);
  const st = await fs.lstat(physical, { bigint: true });
  return { physical, stamp: stamp(st) };
}

/** One operation, never a cache across UI choices, saves, pagination or MCP calls. */
export class TagFiles {
  private readonly checked = new Map<string, Awaited<ReturnType<typeof track>> | undefined>();
  private readonly loaded = new Map<string, Promise<TagDocument>>();
  private registryRead?: Promise<SourceRegistry>;
  private readonly snapshots = new Map<string, { transcript: Transcript; corrections?: TextCorrections }>();

  // A missing original can still have a saved quote. Track its ownership even when
  // there is no file stamp or the source has already left the registry.
  private readonly targets = new Set<string>();
  private readonly boundary: ProjectBoundary;
  constructor(readonly root: string) { this.boundary = new ProjectBoundary(root); }

  private async own(relative: string) {
    if (this.targets.has(relative)) return;
    if (await this.boundary.excludes(relative)) throw new TagError("outside_project");
    this.targets.add(relative);
  }

  private async observe(relative: string, optional = false) {
    if (!relative.startsWith(".editorlm/")) await this.own(relative);
    let observed;
    try { observed = await track(this.root, relative); }
    catch (error) { if (!optional || !missing(error)) throw error; }
    if (this.checked.has(relative) && this.checked.get(relative)?.stamp !== observed?.stamp) throw new TagError("changed");
    this.checked.set(relative, observed);
    return observed?.physical;
  }

  // Recheck the same file identities after waiting for the writer and immediately before commit.
  // The content, registry and mappings were already verified asynchronously in this operation.
  confirm = () => {
    try {
      for (const [relative, expected] of this.checked) {
        const file = expected?.physical ?? path.join(this.root, relative);
        const current = lstatSync(file, { bigint: true, throwIfNoEntry: false });
        if (expected?.stamp !== (current && stamp(current)) ||
          current && pathKey(realpathSync.native(file)) !== pathKey(file)) throw new TagError("changed");
      }
    } catch { throw new TagError("changed"); }
  };

  private async readRegistry() {
    await this.observe(registryRelative, true);
    return readSourceRegistry(this.root);
  }

  private get records() { return this.registryRead ??= this.readRegistry(); }

  /** The registry and every input examined must still be the same files at the point of use. */
  async validate(): Promise<void> {
    return withProjectPathCache(async () => {
      try {
        const entries = [...this.checked];
        const boundary = new ProjectBoundary(this.root);
        for (const file of this.targets) if (await boundary.excludes(file)) throw new TagError("changed");
        for (let i = 0; i < entries.length; i += 12)
          await Promise.all(entries.slice(i, i + 12).map(([file, stamp]) => this.observe(file, stamp === undefined)));
        if (this.registryRead) {
          const old = await this.registryRead;
          const next = await readSourceRegistry(this.root);
          for (const [file] of this.checked) {
            if (file.startsWith("sources/") && JSON.stringify(old.sources[file]) !== JSON.stringify(next.sources[file])) throw new TagError("changed");
          }
        }
      } catch { throw new TagError("changed"); }
    });
  }

  private async forTranscript(canonical: Canonical, source: string): Promise<TranscriptParts> {
    const record = canonical.record, info = record.lastProcessed.transcription;
    if (!isTranscriptionProvider(info?.provider)) throw new TagError("unmapped");
    const marker = { provider: info.provider, mediaSha256: canonical.version.sourceSha256, sourceId: record.sourceId };
    const stem = relativeTo(this.root, transcriptionDirectory(this.root, recordingId(marker)));
    const saved = await this.observe(stem + "/transcript.json");
    const edited = await this.observe(stem + "/corrections.json", true);
    const transcript: Transcript = JSON.parse(await fs.readFile(saved!, "utf8"));
    const corrections: TextCorrections | undefined = edited ? JSON.parse(await fs.readFile(edited, "utf8")) : undefined;
    if (transcript.schemaVersion !== 1 || transcript.mediaSha256 !== marker.mediaSha256 || transcript.sourceId !== marker.sourceId
      || transcript.provider !== marker.provider || corrections && (corrections.mediaSha256 !== transcript.mediaSha256
       || corrections.provider !== transcript.provider)) throw new TagError("changed");
    const publication = canonicalTranscript(transcript, corrections);
    if (publication.text !== canonical.text || sha(JSON.stringify(publication.entries)) !== info.entriesSha256 ||
        publication.entries.length !== canonical.entries.length || publication.entries.some((item, i) => {
          const e = canonical.entries[i]!;
          return e.segmentId !== item.segmentId || e.textOrigin !== item.textOrigin || e.sourceLocation !== item.sourceLocation
            || e.parsedTextLineStart !== item.parsedTextLineStart || e.parsedTextLineEnd !== item.parsedTextLineEnd;
        })) throw new TagError("changed");

    const parts: TranscriptParts = new Map();
    const gaps = new Set(transcript.pieces.filter(p => !["transcribed", "silence"].includes(p.status)).map(p => p.index));
    let last = -1;
    for (const s of transcript.segments) {
      if (parts.has(s.id) || !Number.isSafeInteger(s.pieceIndex) || s.pieceIndex < 0 || s.pieceIndex < last ||
        gaps.has(s.pieceIndex) || !Number.isSafeInteger(s.startMs) || !Number.isSafeInteger(s.endMs)
        || s.endMs <= s.startMs || s.startMs < 0 || s.endMs > transcript.durationMs) throw new TagError("unmapped");
      const segment = { id: s.id, piece: s.pieceIndex, startMs: s.startMs, endMs: s.endMs, provider: transcript.provider,
        ...(s.speaker ? { speaker: s.speaker } : {}) };
      const gap = (n: number) => n > last && n < s.pieceIndex;
      parts.set(s.id, { segment, prefix: segmentPrefix(s) + " " + (s.speaker ? s.speaker + ": " : ""),
        continues: last >= 0 && ![...gaps].some(gap) && !info.gaps.some((g: { piece: number }) => gap(g.piece)) });
      last = s.pieceIndex;
    }
    this.snapshots.set(source, { transcript, corrections });
    return parts;
  }

  private async inspect(relative: string, wantContent: boolean): Promise<TagDocument> {
    const physical = (await this.observe(relative))!;
    const registered = relative.startsWith("sources/") ? (await this.records).sources[relative] : undefined;
    const directMd = markdown(relative);
    let canonical: Canonical | undefined, content: Content | undefined, error: TagError | undefined;
    const processed = registered?.lastProcessed;
    if (wantContent && registered && processed?.canonicalTextSha256 && (!directMd || !processed.parsedTextPath || processed.parsedTextPath === relative)) {
      try {
        for (const file of [processed.parsedTextPath, processed.locationMapPath]) if (file && file !== relative) {
          if (typeof file !== "string" || !file.startsWith(".editorlm/processed/")) throw new TagError("unmapped");
          await this.observe(file);
        }
        canonical = await inspectCanonicalTextReadiness(this.root, relative, registered);
        content = canonicalContent(canonical, relative, registered.format === "media" ? await this.forTranscript(canonical, relative) : undefined);
      } catch (e) { error = problem(e); }
    }
    let hash = canonical?.version.sourceSha256;
    if (wantContent && directMd && !content) {
      const bytes = await fs.readFile(physical);
      hash = sha(bytes);
      try {
        const version = { ...(registered ? sourceRevision(registered as SourceLifecycle) : {}), sourceSha256: hash, canonicalTextSha256: hash };
        content = directContent(decode(bytes), version, !registered);
        error = undefined;
      } catch { error = new TagError("unavailable"); }
    }
    hash ??= await fileSha256(physical);
    if (registered && (registered.sourceSha256 !== hash || registered.observedSourceSha256 && registered.observedSourceSha256 !== hash)) {
      throw new TagError("changed");
    }
    if (wantContent && !content && !error) error = new TagError("unavailable");
    const identity: DocumentIdentity = { path: relative, hash,
      ...(registered ? { sourceId: registered.sourceId, versionId: registered.currentVersion } : {}) };
    return { physical, identity, ...(canonical ? { canonical } : {}), ...(content ? { content } : {}), ...(error ? { error } : {}) };
  }

  async absent(relative: string) {
    if (await this.observe(checkedTarget(relative), true)) throw new TagError("conflict");
  }

  async read(relative: string, wantContent = true): Promise<TagDocument> {
    const file = checkedTarget(relative);
    const key = pathKey(file), cached = this.loaded.get(key) ?? (!wantContent && this.loaded.get("metadata:" + key));
    if (cached) return cached;
    const pending = withProjectPathCache(() => this.inspect(file, wantContent)).catch(e => { throw problem(e); });
    this.loaded.set(wantContent ? key : "metadata:" + key, pending);
    return pending;
  }

  async resolve(saved: DocumentIdentity, wantContent = true) {
    await this.own(checkedTarget(saved.path));
    let relative = saved.path;
    if (saved.sourceId) {
      const { sources } = await this.records;
      const found = Object.keys(sources).find(s => sources[s]!.sourceId === saved.sourceId);
      if (!found) throw new TagError("missing");
      relative = found;
    }
    const doc = await this.read(relative, wantContent);
    if (saved.sourceId && doc.identity.sourceId !== saved.sourceId ||
      !saved.sourceId && doc.identity.sourceId && saved.hash !== doc.identity.hash) throw new TagError("conflict");
    return doc;
  }

  /** A visible transcript is an alias only if the active recording and the complete rendered content agree. */
  async opened(relative: string, wantContent = true): Promise<OpenedText> {
    const source = sourceOfTranscriptPath(relative);
    if (!source || visibleTranscriptPath(source) !== relative) return { doc: await this.read(relative, wantContent) };
    const visible = new Positions(decode(await fs.readFile((await this.observe(checkedTarget(relative)))!)));
    const marker = readRecordingMarker(visible.text);
    if (!marker) return { doc: await this.read(relative, wantContent) };
    const doc = await this.read(source);
    const data = this.snapshots.get(source);
    if (!data || !doc.content || marker.sourceId !== doc.identity.sourceId || marker.mediaSha256 !== doc.identity.hash ||
      marker.provider !== data.transcript.provider || !["he", "en"].some(locale =>
        renderVisibleTranscript(data.transcript, data.corrections, locale as "he" | "en") === visible.text)) throw new TagError("changed");
    const lines = new Map<number, number>();
    const body = visible.text.split("\n");
    for (const unit of doc.content.units) {
      const n = doc.content.positions.point(unit.start).line;
      const label = doc.content.text.slice(doc.content.positions.line(n), doc.content.positions.endLine(n));
      const i = body.indexOf(label);
      if (i < 0 || body.lastIndexOf(label) !== i) throw new TagError("unmapped");
      lines.set(n, i + 1);
    }
    return { doc, visible, lines };
  }
}

export interface OpenedText { doc: TagDocument; visible?: Positions; lines?: Map<number, number> }

function translate(from: Positions, into: Positions, lines: Map<number, number>, n: number) {
  const { line, column } = from.point(n);
  const target = lines.get(line);
  if (!target) throw new TagError("unmapped");
  return into.line(target) + column - 1;
}

export function selectOpened(opened: OpenedText, range: Span) {
  const { doc, visible, lines } = opened;
  if (!doc.content) throw doc.error ?? new TagError("unavailable");
  if (!visible || !lines) return anchorFor(doc.content, range.start, range.end);
  const reverse = new Map([...lines].map(([i, j]) => [j, i]));
  return anchorFor(doc.content, translate(visible, doc.content.positions, reverse, range.start),
    translate(visible, doc.content.positions, reverse, range.end));
}

export function openedRange({ doc, visible, lines }: OpenedText, range: Span): Span {
  if (!visible || !lines) return range;
  if (!doc.content) throw new TagError("unavailable");
  return { start: translate(doc.content.positions, visible, lines, range.start), end: translate(doc.content.positions, visible, lines, range.end) };
}

/** Only list names. No file content, processing, provider calls or following links when choosing a folder. */
export async function listTargets(root: string, folders: string[], recursive: boolean, selected: string[] = []) {
  const files = new Map<string, string>();
  function add(file: string) {
    const target = checkedTarget(file);
    files.set(pathKey(target), target);
  }
  const boundary = new ProjectBoundary(root);
  for (const file of selected) {
    if (await boundary.excludes(file)) throw new TagError("outside_project");
    add(file);
  }

  const visited = new Set<string>();
  async function visit(parent: string) {
    if (visited.has(pathKey(parent))) return;
    visited.add(pathKey(parent));
    if (parent.split("/").some(s => /^(?:\.git|\.editorlm|\.codex|\.claude|\.vscode|node_modules)$/i.test(s))) throw new TagError("outside_project");
    const file = parent ? await internal(root, parent) : await fs.realpath(root);
    const names = new Set<string>();
    const entries = await fs.readdir(file, { withFileTypes: true });
    if (parent && await nestedProjectFolder(file, entries)) return;
    for (const item of entries) {
      const name = item.name.normalize("NFC");
      if (/^(?:\.|~\$|node_modules$|desktop\.ini$|thumbs\.db$)/i.test(name) || item.isSymbolicLink()) continue;
      if (names.has(pathKey(name))) throw new TagError("conflict");
      names.add(pathKey(name));
      const child = parent ? parent + "/" + name : name;
      if (item.isDirectory() && recursive) await visit(child);
      if (item.isFile() && exposedPath(child)) add(child);
    }
  }
  for (const folder of folders) {
    if (folder && await boundary.excludes(folder)) throw new TagError("outside_project");
    await visit(folder);
  }
  return [...files.values()].sort((a, b) => a.localeCompare(b, "he"));
}
