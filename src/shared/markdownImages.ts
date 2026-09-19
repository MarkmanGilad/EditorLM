import { createHash } from "node:crypto";
import { activeMarkdown } from "./markdownReferences.js";

export interface MarkdownImage {
  id: string;
  sourceLocation: string;
  line: number;
  column: number;
  references: Array<{ attribute: string; value: string; sha256: string; truncated: boolean }>;
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const mask = (value: string) => value.replace(/[^\r\n]/g, " ");
const escaped = (text: string, position: number) => {
  let count = 0; while (position > 0 && text[--position] === "\\") count++;
  return count % 2 === 1;
};
const unescape = (value: string) => value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, "$1");
const label = (value: string) => unescape(value).trim().replace(/\s+/g, " ").toLowerCase();

function bracket(text: string, start: number): number {
  let depth = 1;
  for (let i = start + 1; i < text.length; i++) {
    if (escaped(text, i)) continue;
    if (text[i] === "[") depth++;
    if (text[i] === "]" && --depth === 0) return i;
  }
  return -1;
}

function destination(text: string, start: number): { value: string; end: number } | undefined {
  let i = start;
  while (/\s/.test(text[i] ?? "")) i++;
  if (text[i] === "<") {
    const begin = ++i;
    while (i < text.length && !(text[i] === ">" && !escaped(text, i))) {
      if (/[\r\n<]/.test(text[i]!)) return;
      i++;
    }
    return i < text.length ? { value: unescape(text.slice(begin, i)), end: i + 1 } : undefined;
  }
  const begin = i; let depth = 0;
  while (i < text.length) {
    if (!escaped(text, i)) {
      if (/\s/.test(text[i]!)) break;
      if (text[i] === "(") depth++;
      if (text[i] === ")") { if (!depth) break; depth--; }
    }
    i++;
  }
  if (depth || i === begin) return;
  return { value: unescape(text.slice(begin, i)), end: i };
}

function inlineEnd(text: string, end: number): number | undefined {
  let i = end; while (/\s/.test(text[i] ?? "")) i++;
  if (text[i] === ")") return i;
  if (i === end || !["\"", "'", "("].includes(text[i] ?? "")) return;
  const close = text[i] === "(" ? ")" : text[i]!; i++;
  while (i < text.length && !(text[i] === close && !escaped(text, i))) i++;
  if (i === text.length) return;
  i++; while (/\s/.test(text[i] ?? "")) i++;
  return text[i] === ")" ? i : undefined;
}

function entities(value: string): string {
  const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (whole, key: string) => {
    if (key[0] !== "#") return named[key.toLowerCase()]!;
    const number = key[1]!.toLowerCase() === "x" ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : whole;
  });
}

/** Syntax inventory only: never opens referenced files, evaluates HTML or fetches a URL. */
export function scanMarkdownImages(text: string, sourceSha256: string) {
  let active = activeMarkdown(text).replace(/<!--[\s\S]*?(?:-->|$)/g, mask)
    .replace(/<(script|style|pre|textarea)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, mask);
  // Indented code outside list/quote containers is literal, not an image occurrence.
  let indented = false, containerIndent = 0, previousBlank = true;
  active = active.split(/(?<=\n)/).map((line, index) => {
    const content = line.replace(/^(?: {0,3}> ?)+/, "");
    const indentation = (content.match(/^[ \t]*/)?.[0] ?? "").replace(/\t/g, "    ").length;
    const list = /^( *)(?:[-+*]|\d+[.)])[ \t]+/.exec(content);
    if (list) containerIndent = list[0].replace(/\t/g, "    ").length;
    else if (content.trim() && indentation < containerIndent) containerIndent = 0;
    const code = indentation - containerIndent >= 4 && (indented || index === 0 || previousBlank);
    previousBlank = !content.trim();
    indented = code || indented && !line.trim(); return code ? mask(line) : line;
  }).join("");
  const definitions = new Map<string, string>();
  for (const match of active.matchAll(/^ {0,3}\[((?:\\.|[^\]\\\r\n])+)\]:[ \t]*(?:\r?\n[ \t]*)?/gm)) {
    const target = destination(active, match.index! + match[0].length);
    const key = label(match[1]!);
    const rest = target ? active.slice(target.end).split(/\r?\n/, 1)[0]!.trim() : "";
    if (target && key && (!rest || /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))$/.test(rest))
      && !definitions.has(key)) definitions.set(key, target.value);
  }
  const images: MarkdownImage[] = [];
  const excluded: Array<[number, number]> = [];
  const add = (offset: number, end: number, references: Array<{ attribute: string; value: string }>) => {
    const prefix = text.slice(0, offset), line = prefix.split("\n").length;
    images.push({ id: `markdown-image-${hash(JSON.stringify([sourceSha256, offset, text.slice(offset, end)]))}`,
      sourceLocation: `line[${line}]/image[${images.length + 1}]`, line, column: offset - prefix.lastIndexOf("\n"),
      references: references.map(ref => ({ attribute: ref.attribute, value: ref.value.slice(0, 1000), sha256: hash(ref.value), truncated: ref.value.length > 1000 })) });
  };
  for (let i = 0; i < active.length - 1; i++) {
    if (active[i] !== "!" || active[i + 1] !== "[" || escaped(active, i)) continue;
    const end = bracket(active, i + 1); if (end < 0) continue;
    let target: string | undefined, finish = end;
    if (active[end + 1] === "(") {
      const parsed = active[end + 2] === ")" ? { value: "", end: end + 2 } : destination(active, end + 2);
      const close = parsed && inlineEnd(active, parsed.end);
      if (parsed && close !== undefined) { target = parsed.value; finish = close; }
    } else {
      let key = active.slice(i + 2, end);
      if (active[end + 1] === "[") {
        const close = bracket(active, end + 1);
        if (close < 0) continue;
        key = active.slice(end + 2, close) || key; finish = close;
      }
      target = definitions.get(label(key));
    }
    if (target !== undefined) { add(i, finish + 1, [{ attribute: "src", value: entities(target) }]); excluded.push([i, finish + 1]); i = finish; }
  }
  const html = active.replace(/<([a-z][a-z0-9:-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, (tag, name: string, offset: number) => {
    if (escaped(active, offset) || excluded.some(([start, end]) => offset >= start && offset < end)) return mask(tag);
    if (!["img", "image", "input", "source"].includes(name.toLowerCase())) return tag;
    const attrs = new Map<string, string>();
    for (const attr of tag.matchAll(/\s+([a-z_:][a-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s'"=<>`]+))/gi)) {
      if (!attrs.has(attr[1]!.toLowerCase())) attrs.set(attr[1]!.toLowerCase(), entities(attr[2] ?? attr[3] ?? attr[4] ?? ""));
    }
    if (name.toLowerCase() === "input" && attrs.get("type")?.toLowerCase() !== "image") return tag;
    if (name.toLowerCase() === "source" && !attrs.has("srcset")) return tag;
    add(offset, offset + tag.length, ["src", "srcset", "href", "xlink:href"].filter(key => attrs.has(key)).map(attribute => ({ attribute, value: attrs.get(attribute)! })));
    return mask(tag);
  });
  images.sort((a, b) => a.line - b.line || a.column - b.column);
  images.forEach((item, i) => { item.sourceLocation = `line[${item.line}]/image[${i + 1}]`; });
  return { images, otherEmbeddedContent: /<(?:object|iframe|svg|video|audio|canvas|embed|picture)\b/i.test(html) };
}

export function markdownImageDomains(text: string, sourceSha256: string) {
  const inventory = scanMarkdownImages(text, sourceSha256);
  const domains: any[] = inventory.images.slice(0, 900).map(image => ({ ...image, domain: "linked-content", status: "pending",
    presence: "present", scanned: true, capabilities: ["detect"], completionRequired: true, visualKind: "linked-image",
    note: "Independent image requires visual review at this occurrence. Alt text and surrounding text do not describe or verify it; referenced resources were not opened." }));
  if (inventory.images.length > domains.length) domains.push({ id: "markdown-image-inventory-limit", domain: "linked-content", status: "unresolved", presence: "present", scanned: true,
    capabilities: ["detect"], completionRequired: true, note: `${inventory.images.length - domains.length} additional image occurrences exceed the bounded queue. Keep their coverage open.` });
  return { ...inventory, domains };
}
