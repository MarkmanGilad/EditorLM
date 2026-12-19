/** Keep source offsets while excluding fenced code and code spans; indentation alone remains active. Shared by reporting, checking and delivery. */
export function activeMarkdown(text: string): string {
  const chars = text.split("");
  const hide = (a: number, b: number) => { for (let i = a; i < b; i++) if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " "; };
  let fence: {char: string; length: number} | undefined;
  let comment = false;
  let offset = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const blockLine = line.replace(/^(?: {0,3}> ?)+/, "").replace(/^ {0,3}(?:[-+*]|\d+[.)]) +/, "");
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(blockLine);
    if (!fence && (comment || /^ {0,3}<!--/.test(line))) {
      comment = !line.includes("-->"); offset += line.length; continue;
    }
    if (fence) {
      hide(offset, offset + line.length);
      if (marker && marker[1]![0] === fence.char && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined;
    } else if (marker && !(marker[1]![0] === "`" && marker[2]!.includes("`"))) {
      fence = {char: marker[1]![0]!, length: marker[1]!.length}; hide(offset, offset + line.length);
    }
    offset += line.length;
  }
  let visible = chars.join("");
  const runs = [...visible.matchAll(/`+/g)];
  for (let i = 0; i < runs.length; i++) {
    const opening = runs[i]!;
    const closing = runs.findIndex((run, j) => j > i && run[0].length === opening[0].length && !/\n\s*\n/.test(visible.slice(opening.index, run.index)));
    if (closing < 0) continue;
    hide(opening.index!, runs[closing]!.index! + runs[closing]![0].length);
    i = closing;
  }
  visible = chars.join("");
  return visible;
}

export interface LineReference { offset: number; raw: string; source?: string; start?: number; end?: number; error?: string }
export function lineReferences(text: string): LineReference[] {
  // Reserved source-reference comments hide technical citations from readers,
  // while retaining the same bounds/version validation and source offsets.
  const active = activeMarkdown(text).replace(/<!--[\s\S]*?(?:-->|$)/g, value =>
    /^<!--\s*editorlm-source-ref:/.test(value) ? value : value.replace(/[^\r\n]/g, " "));
  const found: LineReference[] = [];
  for (const candidate of active.matchAll(/\[L(?=[0-9\-–—])|\[sources\/(?=[^\]\r\n]*#L[0-9\-–—])/g)) {
    const offset = candidate.index!;
    if (offset > 0 && active[offset - 1] === "\\") continue;
    const close = active.indexOf("]", offset);
    const raw = close < 0 ? active.slice(offset).split("\n")[0]! : active.slice(offset, close + 1);
    const match = /^\[(sources\/[^\[\]#]+)#L([0-9]+)(?:-L([0-9]+))?\]$/.exec(raw);
    const ref: LineReference = {offset, raw};
    if (!match) ref.error = "Invalid reference syntax; use [sources/path#L1] or [sources/path#L1-L2].";
    else {
      ref.start = Number(match[2]); ref.end = Number(match[3] ?? match[2]);
      if (!Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) || ref.start < 1 || ref.end < ref.start) ref.error = "Invalid or reversed line range.";
      if (match[1]) {
        try { ref.source = decodeURIComponent(match[1]).normalize("NFC"); }
        catch { ref.error = "Invalid URL encoding in source path."; }
      }
    }
    found.push(ref);
  }
  return found;
}

export interface MarkdownLink { offset: number; end: number; label: string; target: string }
export function markdownLinks(text: string): MarkdownLink[] {
  const active = activeMarkdown(text).replace(/<!--[\s\S]*?(?:-->|$)/g, value => value.replace(/[^\r\n]/g, " "));
  const links: MarkdownLink[] = [];
  const definitions = new Map<string, string>();
  const destinations = new Set<number>();
  const labelKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();
  for (const match of active.matchAll(/^ {0,3}\[([^\]\n]+)\]:\s*(?:<([^>]+)>|(\S+))/gm)) {
    definitions.set(labelKey(match[1]!), match[2] ?? match[3]!);
    if (match[2]) destinations.add(match.index! + match[0].lastIndexOf("<"));
  }
  let consumed = 0;
  for (const match of active.matchAll(/\[([^\]\n]*)\]/g)) {
    if (match.index! < consumed || match.index! > 0 && active[match.index! - 1] === "\\") continue;
    const after = match.index! + match[0].length;
    const add = (target: string, end: number) => {
      links.push({offset: match.index!, label: match[1]!, end, target});
      consumed = end;
    };
    if (active[after] === ":") continue;
    if (active[after] === "(") {
      let pos = after + 1; while (/\s/.test(active[pos] ?? "") && pos < active.length) pos++;
      const begin = pos;
      const finish = (target: string, stop: number) => {
        const close = /^(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/.exec(active.slice(stop));
        add(target, stop + (close?.[0].length ?? 0));
      };
      if (active[pos] === "<") {
        const end = active.indexOf(">", pos + 1);
        if (end >= 0) {
          destinations.add(pos);
          finish(active.slice(pos + 1, end), end + 1);
        }
      } else {
        let depth = 0;
        while (pos < active.length) {
          if (active[pos] === "\\" && pos + 1 < active.length) { pos += 2; continue; }
          if (active[pos] === "(") depth++;
          else if (active[pos] === ")") { if (!depth) break; depth--; }
          if (!depth && /\s/.test(active[pos]!)) break;
          pos++;
        }
        finish(active.slice(begin, pos).replace(/\\([()])/g, "$1"), pos);
      }
    } else {
      const explicit = /^\[([^\]\n]*)\]/.exec(active.slice(after));
      const target = definitions.get(labelKey(explicit?.[1] || match[1]!));
      if (target) add(target, after + (explicit?.[0].length ?? 0));
    }
  }
  for (const match of active.matchAll(/<((?:https?|editorlm|vscode(?:-insiders)?):\/\/[^<>\s]+)>/g)) {
    if (!destinations.has(match.index!)) links.push({offset: match.index!, end: match.index! + match[0].length, label: "", target: match[1]!});
  }
  return links;
}

export function assertDeliveryMarkdown(text: string): void {
  const active = activeMarkdown(text);
  if (lineReferences(text).length || /<!--\s*editorlm-source-versions\s*:/.test(active)) throw new Error("Prepare delivery Markdown: convert active source references and remove internal source-version metadata.");
  if (/<a\b[^>]*\bid\s*=|\]\(#editorlm-/i.test(active)) throw new Error("Convert or remove working-document anchors and internal links before delivery.");
}
