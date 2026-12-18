import { parseMediaRangeQuery, resolveMediaRangeLink } from "../transcription/mediaLink.js";
import { splitDesktopEvidenceQuery } from "../integrations/pdfPageNavigation.js";
import { readProjectIdentity } from "../usage/projectIdentity.js";
import { readProjectSettings } from "../core/projectSettings.js";
import { workDocumentPaths } from "../core/workDocumentPaths.js";
import { withProjectPathCache } from "../shared/projectPaths.js";
import { resolvePdfEvidenceLink } from "./pdfEvidenceLink.js";
import { parseSlideFragment, parseSlideQuery, registeredPresentation, slideAtLine, slideLabelRange, type SlideCitation, type SlideEntry } from "./slideEvidenceLink.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { canonicalEvidenceSourcePath } from "../core/projectLayout.js";
import { activeMarkdown, lineReferences, markdownLinks, type MarkdownLink } from "../shared/markdownReferences.js";
import { textLines } from "../shared/textLines.js";
import { presentationSlideCount, validPageBounds } from "../shared/locationMap.js";
import { isDirectTextSourcePath } from "../shared/sourceFormats.js";
import { readSourceRegistry, safeProjectFile, fileSha256, sameVersion, type SourceVersion } from "./sourceRegistry.js";

type Status = "valid" | "broken" | "not_evidence" | "stale" | "unverifiable" | "not_checked";
interface Finding { document: string; line: number; column: number; reference: string; status: Status; reason: string }
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const validVersion = (value: any): value is SourceVersion => value && /^[a-f0-9]{64}$/.test(value.sourceSha256) && /^[a-f0-9]{64}$/.test(value.canonicalTextSha256);

export async function checkReferences(root: string, documents: string[]) {
  return withProjectPathCache(async () => {
  if (!Array.isArray(documents) || !documents.length || documents.length > 50 || documents.some(d => typeof d !== "string" || !d)) throw new Error("Provide 1–50 project-relative document paths.");
  const registry = await readSourceRegistry(root);
  const medicalEvidencePath = workDocumentPaths((await readProjectSettings(root))?.artifact).medicalEvidence;
  const findings: Finding[] = [];
  const cache = new Map<string, Promise<{source: string; version: SourceVersion; lines: number; map?: any; mapCurrent: boolean}>>();
  const snapshot = (source: string) => {
    if (!cache.has(source)) cache.set(source, (async () => {
      const record = registry.sources[source]!;
      const originalHash = await fileSha256(await safeProjectFile(root, source));
      const canonical = record.lastProcessed?.parsedTextPath ?? (isDirectTextSourcePath(source) ? source : undefined);
      if (!canonical) throw new Error("Canonical text is unavailable.");
      const text = await fs.readFile(await safeProjectFile(root, canonical));
      const version = {sourceSha256: originalHash, canonicalTextSha256: digest(text)};
      let map: any; let mapCurrent = false;
      if (record.lastProcessed?.locationMapPath) {
        try {
          const bytes = await fs.readFile(await safeProjectFile(root, record.lastProcessed.locationMapPath));
          map = JSON.parse(bytes.toString("utf8"));
          mapCurrent = validPageBounds(map) && map.sourcePath?.normalize("NFC") === source && sameVersion(map, version)
            && digest(bytes) === record.lastProcessed.locationMapSha256;
        } catch { /* Report the unavailable map; never open the PDF for page counts. */ }
      }
      return {source, version, lines: textLines(text.toString("utf8")).length, map, mapCurrent};
    })());
    return cache.get(source)!;
  };
  for (const input of documents) {
    const document = input.normalize("NFC");
    let text = "";
    const add = (offset: number, reference: string, status: Status, reason: string) => {
      const prefix = text.slice(0, offset);
      findings.push({document, line: prefix.split("\n").length, column: offset - prefix.lastIndexOf("\n"), reference, status, reason});
    };
    try {
      const file = await safeProjectFile(root, document);
      if (!/\.md$/i.test(document)) { add(0, document, "not_checked", "Only Markdown documents are supported."); continue; }
      text = await fs.readFile(file, "utf8");
    } catch (error) { add(0, document, "broken", String(error)); continue; }
    const versions = new Map<string, SourceVersion>();
    let metadataError: string | undefined;
    const metadata = [...activeMarkdown(text).matchAll(/<!--\s*editorlm-source-versions\s*:([\s\S]*?)(?:-->|$)/g)];
    if (metadata.length) {
      try {
        if (metadata.length !== 1) throw new Error("Duplicate source-version metadata.");
        const body = metadata[0]![1]!;
        const data = JSON.parse(body);
        if (data.schemaVersion !== 1 || !data.sources || Array.isArray(data.sources) || typeof data.sources !== "object") throw new Error("Invalid source-version metadata.");
        const names = [...body.matchAll(/("sources\/(?:[^"\\]|\\.)*")\s*:/g)].map(m => JSON.parse(m[1]!).normalize("NFC"));
        if (new Set(names).size !== names.length) throw new Error("Conflicting source identities in version metadata.");
        for (const [key, version] of Object.entries(data.sources)) {
          const source = key.normalize("NFC");
          if (!validVersion(version) || canonicalEvidenceSourcePath(source) !== source || versions.has(source)) throw new Error("Invalid or conflicting source version.");
          versions.set(source, version);
        }
      } catch (error) { metadataError = String(error); add(metadata[0]!.index!, "source versions", "unverifiable", metadataError); }
    }
    // Progress supplies citation provenance, never a declaration of coverage.
    // Keep this fallback local to the medical index; do not mutate its markers.
    const progressVersions = new Map<string, SourceVersion>();
    if (document === medicalEvidencePath) {
      const active = activeMarkdown(text);
      const scope = /^## Approved scope[^\S\r\n]*\r?\n[\s\S]*?(?=^#{1,2} |$(?![\s\S]))/m.exec(active);
      // activeMarkdown masks inline code, but scope paths are code spans.
      // Use original bytes at the active section's offsets, excluding fences.
      const scopeText = scope ? text.slice(scope.index, scope.index + scope[0].length) : "";
      const approved = new Set([...scopeText.matchAll(/^- `([^`]+)`[^\S\r\n]*$/gm)]
        .filter(m => active.slice(scope!.index + m.index!, scope!.index + m.index! + 2) === "- ")
        .map(m => m[1]!.normalize("NFC")));
      for (const marker of active.matchAll(/<!--\s*editorlm-medical-progress\s*:([\s\S]*?)(?:-->|$)/g)) {
        try {
          const data = JSON.parse(marker[1]!);
          const source = typeof data.source === "string" ? data.source.normalize("NFC") : "";
          if (!approved.has(source) || canonicalEvidenceSourcePath(source) !== source || !validVersion(data.version)
            || !Number.isSafeInteger(data.throughLine) || data.throughLine < 0 || progressVersions.has(source)) {
            throw new Error("Invalid or duplicate medical progress metadata.");
          }
          if (versions.has(source) && !sameVersion(versions.get(source)!, data.version)) {
            throw new Error("Conflicting medical progress and source versions.");
          }
          progressVersions.set(source, data.version);
        } catch (error) {
          metadataError = String(error);
          add(marker.index!, "medical progress", "unverifiable", metadataError);
        }
      }
    }
    const inspect = async (source: string, offset: number, raw: string, boundVersion?: SourceVersion) => {
      if (canonicalEvidenceSourcePath(source) !== source) { add(offset, raw, "not_evidence", "Path is not an allowed evidence source."); return; }
      const version = boundVersion ?? versions.get(source) ?? progressVersions.get(source);
      if (metadataError || !validVersion(version)) {
        add(offset, raw, "unverifiable", "Missing or conflicting source version."); return;
      }
      if (typeof version.sourceId !== "string" || !version.sourceId || !/^v[1-9]\d*$/.test(version.versionId ?? "")
        || !Number.isSafeInteger(version.canonicalRevision) || version.canonicalRevision! < 0) {
        add(offset, raw, "unverifiable", "Canonical reference metadata lacks a registered identity, content version or canonical revision."); return;
      }
      if (Object.values(registry.unresolvedIdentities).some(inquiry => Array.isArray(inquiry.candidateSourceIds) && inquiry.candidateSourceIds.includes(version.sourceId))) {
        add(offset, raw, "unverifiable", "Resolve the source identity before verifying this reference."); return;
      }
      const entry = Object.entries(registry.sources).find(([, record]) => record.sourceId === version.sourceId);
      if (!entry) { add(offset, raw, "unverifiable", Object.hasOwn(registry.deletedSources, version.sourceId) ? "The cited source was deleted." : "The cited source identity is not registered."); return; }
      const [currentPath, record] = entry;
      if (record.currentVersion !== version.versionId || record.versions[record.currentVersion].canonicalRevision !== version.canonicalRevision) {
        add(offset, raw, "stale", "The cited content version or canonical revision is no longer current."); return;
      }
      if (Object.hasOwn(registry.unresolvedIdentities, currentPath)) { add(offset, raw, "unverifiable", "Resolve the source identity before verifying this reference."); return; }
      try {
        const actual = await snapshot(currentPath);
        if (!sameVersion(version, actual.version)) { add(offset, raw, "stale", "The cited source version is no longer current; recheck before changing its version."); return; }
        return actual;
      } catch (error) { add(offset, raw, "unverifiable", String(error)); return; }
    };
    const references = lineReferences(text);
    const referenceAt = new Map(references.map(ref => [ref.offset, ref]));
    const checkSlide = async (link: MarkdownLink, source: string, slide: number, end: number, citation?: SlideCitation) => {
      const report = (status: Status, reason: string) => add(link.offset, link.target, status, reason);
      const record = registry.sources[source];
      if (!record) return report("not_checked", "Cannot verify slide bounds for an unregistered presentation.");
      if (!citation) registeredPresentation(registry, record.sourceId);
      const current = record.versions[record.currentVersion];
      const bound = { sourceId: record.sourceId, versionId: citation?.versionId ?? record.currentVersion,
        canonicalRevision: citation?.canonicalRevision ?? current.canonicalRevision,
        sourceSha256: current.sourceSha256, canonicalTextSha256: current.canonicalTextSha256 };
      const actual = await inspect(source, link.offset, link.target, bound);
      if (!actual) return;
      const count = presentationSlideCount(actual.map);
      if (!actual.mapCurrent || !count || actual.map.entries.some((e: SlideEntry) => e.parsedTextLineEnd > actual.lines)) {
        return report("stale", "A current, complete PowerPoint location map is required.");
      }
      const entries: SlideEntry[] = actual.map.entries;
      const label = slideLabelRange(link.label);
      if (end > count || (label && label.end > count)) return report("broken", "Slide number is outside the presentation (1–" + count + ").");
      if (label && (label.slide !== slide || (end !== slide && label.end !== end))) {
        return report("broken", "The slide label disagrees with the link target.");
      }
      if (citation && !slideAtLine(entries, slide, citation.line)) return report("broken", "The cited line does not map to this slide.");
      const prefix = /^\s*<!--\s*editorlm-source-ref:\s*/.exec(text.slice(link.end));
      if (prefix) {
        const ref = referenceAt.get(link.end + prefix[0].length);
        if (!ref?.source || ref.error || !ref.start || !ref.end) return report("broken", "Invalid slide source reference.");
        const id = versions.get(ref.source)?.sourceId ?? progressVersions.get(ref.source)?.sourceId ?? registry.sources[ref.source]?.sourceId;
        if (id !== record.sourceId || (citation && (citation.line < ref.start || citation.line > ref.end))) {
          return report("broken", "The link does not match the adjacent presentation or cited line range.");
        }
        const mapped = entries.filter(e => e.unitKind === "slide" && e.parsedTextLineStart <= ref.end! && e.parsedTextLineEnd >= ref.start!)
          .sort((a, b) => a.parsedTextLineStart - b.parsedTextLineStart);
        if (mapped[0]?.unitIndex !== slide || ((label || end !== slide) && mapped.at(-1)?.unitIndex !== (label?.end ?? end))) {
          return report("broken", "The visible slide or range disagrees with the original slides mapped to the cited lines.");
        }
      }
      if (!citation && !prefix) return report("not_checked", "The slide is in bounds. This file link has no source-line identity to verify.");
      report("valid", "Presentation, slide bounds and mapped source line checked. Claim support was not checked.");
    };
    for (const ref of references) {
      if (ref.error) { add(ref.offset, ref.raw, "broken", ref.error); continue; }
      const source = ref.source;
      if (!source) { add(ref.offset, ref.raw, "unverifiable", "No unambiguous registered source for this line reference."); continue; }
      const actual = await inspect(source, ref.offset, ref.raw);
      if (actual) {
        if (ref.end! > actual.lines) add(ref.offset, ref.raw, "broken", `Range exceeds totalLines=${actual.lines}.`);
        else if (["pptx", "notebook"].includes(registry.sources[actual.source]!.format)) {
          if (!actual.mapCurrent || actual.map?.schemaVersion !== 5 || actual.map.entries.some((e: any) => e.parsedTextLineEnd > actual.lines)) {
            add(ref.offset, ref.raw, "stale", "Current typed slide/cell locations are required.");
          } else {
            const units = [...new Set(actual.map.entries.filter((e: any) => e.parsedTextLineStart <= ref.end! && e.parsedTextLineEnd >= ref.start!)
              .map((e: any) => `${e.unitKind} ${e.unitIndex}`))];
            add(ref.offset, ref.raw, units.length ? "valid" : "not_checked", units.length
              ? `Canonical range maps to ${units.slice(0, 20).join(", ")}; claim support and the visible citation label were not checked.`
              : "The range contains no mapped slide/cell evidence.");
          }
        } else add(ref.offset, ref.raw, "valid", "Current canonical line range exists; claim support was not checked.");
      }
    }
    for (const link of markdownLinks(text)) {
      try {
        if (/^(?:editorlm|vscode(?:-insiders)?):/.test(link.target)) {
          if (/%(?![0-9a-fA-F]{2})/.test(link.target)) throw new Error("Invalid URL encoding.");
          const url = new URL(link.target);
          if (url.hostname !== "editorlm.editorlm" || !["/open-pdf", "/open-media", "/open-slide"].includes(url.pathname) || url.hash) throw new Error("Unsupported local source URL.");
          if (url.username || url.password || url.port) throw new Error("Unsupported local source URL.");
          let query = url.search;
          if (url.protocol === "editorlm:") {
            const local = splitDesktopEvidenceQuery(query, url.pathname === "/open-media" ? parseMediaRangeQuery : url.pathname === "/open-slide" ? parseSlideQuery : undefined);
            if (local.projectId !== readProjectIdentity(root).id) throw new Error("The citation belongs to another project.");
            query = local.evidence;
          }
          if (url.pathname === "/open-slide") {
            const citation = parseSlideQuery(query);
            const { source } = registeredPresentation(registry, citation.sourceId);
            await checkSlide(link, source, citation.slide, citation.slide, citation);
            continue;
          }
          if (url.pathname === "/open-media") {
            const media = await resolveMediaRangeLink(root, query, registry);
            if (media.status === "version_changed") add(link.offset, link.target, "stale", media.reason);
            else add(link.offset, link.target, "not_checked", "The recording identity and version match. Playback and the cited content still need checking.");
            continue;
          }
          const resolved = await resolvePdfEvidenceLink(root, query, registry);
          if (resolved.status === "version_changed") { add(link.offset, link.target, "stale", resolved.reason); continue; }
          const { relativePath: source, page } = resolved.target;
          if (resolved.status === "path_only") { add(link.offset, link.target, "unverifiable", "Path-only evidence link: source identity and replacement cannot be verified. No document was opened."); continue; }
          if (resolved.pageBasis === "retained_writer_render") {
            add(link.offset, link.target, "valid", "Retained Word view identity, publication, PDF hash and physical page bounds checked. Printed page labels, visual fidelity and claim support were not checked.");
            continue;
          }
          const record = registry.sources[source]!;
          const current = record.versions[record.currentVersion];
          const actual = await inspect(source, link.offset, link.target, { sourceId: record.sourceId, versionId: record.currentVersion, canonicalRevision: current.canonicalRevision, sourceSha256: current.sourceSha256, canonicalTextSha256: current.canonicalTextSha256 });
          if (!actual) continue;
          if (!actual.map) add(link.offset, link.target, "not_checked", "No location map; PDF pages were not opened.");
          else if (!actual.mapCurrent) add(link.offset, link.target, "stale", "Location map is stale or invalid.");
          else if (actual.map.pageCount !== undefined) add(link.offset, link.target, page <= actual.map.pageCount ? "valid" : "broken", `Physical page bounds: 1-${actual.map.pageCount}; text and claim support were not checked.`);
          else add(link.offset, link.target, actual.map.entries.some((e: any) => e.sourceLocation === `page[${page}]`) ? "valid" : "not_checked", "Map has no full page count; only listed pages can be checked.");
        } else if (/^[a-z][a-z0-9+.-]*:/i.test(link.target) || link.target.startsWith("//")) {
          add(link.offset, link.target, "not_checked", "External URLs and unsupported schemes are not opened.");
        } else {
          const [encodedPath, encodedAnchor, extra] = link.target.split("#");
          if (extra !== undefined) throw new Error("Encode # inside a file path.");
          const relative = decodeURIComponent(encodedPath!).normalize("NFC");
          if (relative.includes("\\") || path.posix.isAbsolute(relative)) throw new Error("Invalid local link path.");
          const target = relative ? path.posix.normalize(path.posix.join(path.posix.dirname(document), relative)) : document;
          const file = await safeProjectFile(root, target);
          if (/\.pptx$/i.test(target) && encodedAnchor !== undefined && /^slide=/i.test(decodeURIComponent(encodedAnchor))) {
            const { slide, end } = parseSlideFragment(decodeURIComponent(encodedAnchor));
            await checkSlide(link, target, slide, end);
          }
          else if (encodedAnchor === undefined && /\.pptx$/i.test(target) && canonicalEvidenceSourcePath(target) === target) {
            add(link.offset, link.target, "not_checked", "The presentation exists but this link has no slide target. Obtain a mapped slide link from source-line metadata.");
          }
          else if (encodedAnchor === undefined && /\.docx$/i.test(target) && canonicalEvidenceSourcePath(target) === target) {
            add(link.offset, link.target, "not_checked", "Word source exists, but this link has no exact page target. Obtain current source-line metadata for a mapped page link.");
          }
          else if (encodedAnchor === undefined) add(link.offset, link.target, "valid", "Local target exists; this is not evidence verification.");
          else if (/\.html?$/i.test(target)) {
            const anchor = decodeURIComponent(encodedAnchor).normalize("NFC");
            const html = (await fs.readFile(file, "utf8")).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
            const decode = (value: string) => value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, entity => {
              const named: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">" };
              if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
              const code = entity.toLowerCase().startsWith("&#x") ? parseInt(entity.slice(3, -1), 16) : parseInt(entity.slice(2, -1), 10);
              return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
            }).normalize("NFC");
            let count = 0;
            for (const tag of html.matchAll(/<([a-z][a-z0-9:-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
              const values = [...tag[0].matchAll(/\s(id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
                .filter(m => m[1]!.toLowerCase() === "id" || tag[1]!.toLowerCase() === "a")
                .map(m => decode(m[2] ?? m[3] ?? m[4]!));
              if (values.includes(anchor)) count++;
            }
            add(link.offset, link.target, count === 1 ? "valid" : "broken", count === 1
              ? "HTML anchor exists uniquely; viewer scrolling and legal applicability were not checked."
              : count ? "Duplicate HTML anchor." : "HTML anchor missing.");
          }
          else if (!target.toLowerCase().endsWith(".md")) add(link.offset, link.target, "not_checked", "Anchor format is not supported.");
          else {
            const anchor = decodeURIComponent(encodedAnchor).normalize("NFC");
            const body = activeMarkdown(await fs.readFile(file, "utf8")).replace(/<!--[\s\S]*?-->/g, "");
            const ids = [...body.matchAll(/<a\b[^>]*\bid\s*=\s*(["'])(.*?)\1[^>]*>/gi)].map(m => m[2]!.normalize("NFC"));
            const count = ids.filter(id => id === anchor).length;
            add(link.offset, link.target, count === 1 ? "valid" : count > 1 || anchor.startsWith("editorlm-") ? "broken" : "not_checked", count === 1 ? "Explicit anchor exists." : count > 1 ? "Duplicate anchor." : "Explicit anchor missing; automatic heading slugs are not supported.");
          }
        }
      } catch (error) { add(link.offset, link.target, "broken", String(error)); }
    }
  }
  return {documents, findings, contentVerified: false, limitation: "Technical reference checks only. No external requests or PDF page parsing."};
  });
}
