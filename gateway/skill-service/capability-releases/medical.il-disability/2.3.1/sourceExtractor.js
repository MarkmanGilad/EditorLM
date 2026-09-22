"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractLawProvision = extractLawProvision;
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:fs/promises");
async function extractLawProvision(sourcePath, request) {
    const bytes = await (0, promises_1.readFile)(sourcePath);
    const digest = (0, node_crypto_1.createHash)("sha256").update(bytes).digest("hex");
    if (digest !== request.sourceSha256)
        throw new Error("The local law source does not match the schedule release.");
    const html = bytes.toString("utf8");
    const start = anchorIndex(html, request.startAnchor, 0);
    if (start < 0)
        throw new Error("The requested law-source anchor is missing.");
    const end = request.endAnchor ? anchorIndex(html, request.endAnchor, start + 1) : html.length;
    if (end < 0 || end <= start)
        throw new Error("The requested law-source boundary is missing.");
    const fragment = html.slice(start, end);
    const fragmentDigest = (0, node_crypto_1.createHash)("sha256").update(fragment, "utf8").digest("hex");
    if (fragmentDigest !== request.fragmentSha256)
        throw new Error("The local law provision does not match the schedule release.");
    const sourceText = htmlToReadableText(fragment);
    if (!sourceText)
        throw new Error("The requested law provision contains no readable text.");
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
function anchorIndex(html, anchor, fromIndex) {
    if (!/^Seif\d+$/.test(anchor))
        return -1;
    const pattern = new RegExp(`<a\\b[^>]*\\bname=["']${anchor}["'][^>]*>`, "i");
    const match = pattern.exec(html.slice(fromIndex));
    return match ? fromIndex + match.index : -1;
}
function htmlToReadableText(value) {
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
function decodeEntities(value) {
    const named = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
        if (entity.startsWith("#x"))
            return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
        if (entity.startsWith("#"))
            return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
        return named[entity.toLowerCase()] ?? whole;
    });
}
