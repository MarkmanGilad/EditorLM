import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";

export interface RenderedImage {
  imageBase64: string;
  imageId: string;
  source: string;
  sourceSha256: string;
  page: number | null;
  mimeType: "image/png" | "image/jpeg";
  [key: string]: unknown;
}
export interface RenderedSourcePage { images: RenderedImage[] }

export function renderedToolArguments(args: Record<string, unknown>): Record<string, unknown> {
  const { workspace_root, ...request } = args;
  const kind = request.view_kind ?? "page";
  if (kind !== "page" && kind !== "sheet") throw Object.assign(new Error("Use page or sheet for view_kind."), { code: "invalid_tool_request", publicMessage: true });
  const sheet = kind === "sheet";
  const allowed = sheet ? ["source", "source_sha256", "page_start", "page_end"]
    : ["source", "source_sha256", "page", "asset_id", "review_element_id", "location_map_sha256", "mode", "rotation", "long_edge_px", "crop", "crops"];
  if (Object.keys(request).some(key => key !== "view_kind" && !allowed.includes(key))) {
    throw Object.assign(new Error("Unknown source-viewing argument."), { code: "invalid_tool_request", publicMessage: true });
  }
  return request;
}

/** Strip bridge routing fields before sending the strict Python request. */
export function dispatchRenderedRequest(service: {
  getRenderedPage(source: string, page: number | undefined, options: Record<string, unknown>): Promise<RenderedSourcePage>;
  getSourceContactSheet(source: string, start: number, end: number, options: Record<string, unknown>): Promise<RenderedSourcePage>;
}, params: Record<string, unknown>): Promise<RenderedSourcePage> {
  const { operation, ...args } = params;
  if (operation !== "get_rendered_source_page") throw new Error("Unknown render operation.");
  const { source, view_kind = "page", ...request } = renderedToolArguments(args);
  if (typeof source !== "string" || !source) throw new Error("source is required.");
  const pageNumber = (value: unknown) => {
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error("A positive physical page number is required.");
    return value as number;
  };
  if (view_kind === "page") {
    const { page, ...options } = request;
    if (Object.hasOwn(options, "review_element_id")) {
      if (Object.hasOwn(options, "asset_id") || options.mode !== "review"
        || typeof options.review_element_id !== "string" || !/^(docx|xlsx)-[a-f0-9]{64}$/.test(options.review_element_id)
        || ![options.source_sha256, options.location_map_sha256].every(v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v))) {
        throw new Error("Retained review viewing requires one review_element_id, review mode, source SHA-256 and location-map SHA-256.");
      }
      return service.getRenderedPage(source, page === undefined ? undefined : pageNumber(page), options);
    }
    if (Object.hasOwn(options, "location_map_sha256")) throw new Error("location_map_sha256 requires review_element_id.");
    if (Object.hasOwn(options, "asset_id")) {
      if (page !== undefined || typeof options.asset_id !== "string" || !/^asset-[a-f0-9]{64}$/.test(options.asset_id)) throw new Error("Use either page or one registered asset_id.");
      return service.getRenderedPage(source, undefined, options);
    }
    return service.getRenderedPage(source, pageNumber(page), options);
  }
  if (view_kind === "sheet") {
    const { page_start, page_end, ...options } = request;
    return service.getSourceContactSheet(source, pageNumber(page_start), pageNumber(page_end), options);
  }
  throw new Error("Unknown render operation.");
}

export function renderedMcpResult(result: RenderedSourcePage) {
  const metadata = result.images.map(({ imageBase64, ...meta }) => meta);
  const content = result.images.flatMap(({ imageBase64, ...meta }) => [
    { type: "text", text: JSON.stringify(meta) },
    { type: "image", data: imageBase64, mimeType: meta.mimeType },
  ]);
  const response = { content, structuredContent: { images: metadata } };
  if (Buffer.byteLength(JSON.stringify(response)) > 10_000_000) {
    throw Object.assign(new Error("Rendered response exceeds the transfer limit. Request fewer crops."), { code: "render_payload_limit", publicMessage: true });
  }
  return response;
}

/** Read only validated cache outputs while the caller's lease protects them. */
export async function readRenderedImages(root: string, output: string): Promise<RenderedSourcePage> {
  const data = JSON.parse(output) as { images?: Array<Record<string, unknown>> };
  if (!Array.isArray(data.images) || data.images.length < 1 || data.images.length > 6) throw new Error("Invalid rendered output.");
  const cache = await fs.realpath(path.join(root, ".editorlm", "tmp", "render"));
  const images: RenderedImage[] = [];
  let total = 0;
  for (const item of data.images) {
    const { imagePath, imageSha256, ...meta } = item;
    if (typeof imagePath !== "string" || !/^\.editorlm\/tmp\/render\/[a-f0-9]{12}\/[a-f0-9]{64}\/[1-6]\.(png|jpg)$/.test(imagePath)) throw new Error("Invalid rendered image path.");
    const file = await fs.realpath(path.join(root, ...imagePath.split("/")));
    const relative = path.relative(cache, file);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Rendered image escapes its cache.");
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 4_000_000) throw new Error("Rendered image exceeds its byte limit.");
    const bytes = await fs.readFile(file);
    total += bytes.byteLength;
    if (bytes.byteLength > 4_000_000 || total > 7_000_000 || createHash("sha256").update(bytes).digest("hex") !== imageSha256) throw new Error("Rendered image changed or exceeds the transfer limit.");
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (!((meta.mimeType === "image/png" && png) || (meta.mimeType === "image/jpeg" && jpeg))) throw new Error("Rendered image MIME mismatch.");
    images.push({ ...meta, imageBase64: bytes.toString("base64") } as RenderedImage);
  }
  const result = { images };
  renderedMcpResult(result); // Includes base64 and duplicated structured metadata.
  return result;
}
