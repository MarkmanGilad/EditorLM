import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { ImpairmentSourceLocator } from "../gateway/impairmentScheduleGatewayClient.js";

export interface LawSourceRequest extends ImpairmentSourceLocator {
  sourceVersion: string;
  sourceSha256: string;
}

export interface ExtractedLawProvision {
  sourceText: string;
  sourceLink: string;
  sourceLocator: {
    sourceProvisionId: string;
    startAnchor: string;
    endAnchor?: string;
    sourceVersion: string;
  };
}

export async function extractLawProvision(sourcePath: string, request: LawSourceRequest): Promise<ExtractedLawProvision> {
  const bytes = await readFile(sourcePath);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== request.sourceSha256) throw new Error("The local law source does not match the schedule release.");
  const html = bytes.toString("utf8");
  const start = anchorIndex(html, request.startAnchor, 0);
  if (start < 0) throw new Error("The requested law-source anchor is missing.");
  const end = request.endAnchor ? anchorIndex(html, request.endAnchor, start + 1) : html.length;
  if (end < 0 || end <= start) throw new Error("The requested law-source boundary is missing.");
  const fragment = html.slice(start, end);
  const fragmentDigest = createHash("sha256").update(fragment, "utf8").digest("hex");
  if (fragmentDigest !== request.fragmentSha256) throw new Error("The local law provision does not match the schedule release.");
  const sourceText = htmlToReadableText(fragment);
  if (!sourceText) throw new Error("The requested law provision contains no readable text.");
  return {
    sourceText,
    sourceLink: `.editorlm/law/impairment-schedule/DisabilityStatue.html#${request.startAnchor}`,
    sourceLocator: {
      sourceProvisionId: request.sourceProvisionId,
      startAnchor: request.startAnchor,
      ...(request.endAnchor ? { endAnchor: request.endAnchor } : {}),
      sourceVersion: request.sourceVersion,
    },
  };
}

function anchorIndex(html: string, anchor: string, fromIndex: number): number {
  if (!/^Seif\d+$/.test(anchor)) return -1;
  const pattern = new RegExp(`<a\\b[^>]*\\bname=["']${anchor}["'][^>]*>`, "i");
  const match = pattern.exec(html.slice(fromIndex));
  return match ? fromIndex + match.index : -1;
}

function htmlToReadableText(value: string): string {
  return decodeEntities(value
    .replace(/<\/?(?:p|div|h[1-6]|tr|table|ul|ol|li|br)\b[^>]*>/gi, "\n")
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, "\t")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return named[entity.toLowerCase()] ?? whole;
  });
}
