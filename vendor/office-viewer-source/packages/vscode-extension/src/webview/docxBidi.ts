// A Word paragraph may be RTL while its single text run has no direction.
// In Silurus 0.92 a leading Latin word then moves beside the final number.
// Keep Latin phrases and numbers intact and leave their boundary spaces with
// the Hebrew text. A terminal period after an unmarked Hebrew sentence can
// otherwise jump to its beginning too. Only the transient viewer copy changes.
// Keep symbols immediately adjacent to digits with that amount. A sign
// following a Latin currency code belongs inside the Latin phrase. A Hebrew
// sentence's signs, section parentheses and range separators follow the RTL
// paragraph. Don't infer a sign or change any text in the original document.
// An LRM immediately before an amount is an authored direction, not a
// character to discard. Keep the entire amount (including a closing LRM)
// in a single LTR run. Other explicit direction controls stay untouched.
const markedAmount = /(?<= )\u200e(?:[₪$€£][+−-]?|[+−-][₪$€£]?)?\d+(?:[.,]\d+)*[%$₪€£]?\u200e?(?=$| |[.,;:!?](?:$| ))/g;
const ordinary = /[₪$€£]?[A-Za-z0-9]+(?:[.:/,-][A-Za-z0-9]+)*[%$₪€£]?/;
const token = new RegExp(markedAmount.source + '|' + ordinary.source, 'g');

function fragments(text: string) {
  if (!/[א-ת]/.test(text) || !/[A-Za-z0-9]|[.!?;:] *$/.test(text) ||
      /[^\x20-\x7e\u0590-\u05ff\u200e\u2010-\u201f₪€£−]/.test(text) || /@|:\/\/|\\/.test(text)) return;
  if (text.includes('\u200e') && text.replace(markedAmount, '').includes('\u200e')) return;
  const groups: { start: number; end: number; latin: boolean }[] = [];
  for (const match of text.matchAll(token)) {
    const start = match.index, end = start + match[0].length;
    const last = groups.at(-1);
    if (last?.latin && /^,? +[+−-]?$/.test(text.slice(last.end, start))) last.end = end;
    else groups.push({ start, end, latin: /[A-Za-z]/.test(match[0]) });
    // Bound the number of cloned formatting nodes per original run.
    if (groups.length > 64) return;
  }
  const parts: { text: string; rtl: boolean }[] = [];
  let offset = 0;
  for (const group of groups) {
    let { start, end } = group;
    if (group.latin && text[start - 1] === '(' && text[end] === ')') { start--; end++; }
    if (start > offset) parts.push({ text: text.slice(offset, start), rtl: true });
    parts.push({ text: text.slice(start, end), rtl: false });
    offset = end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), rtl: true });
  return parts;
}

export function separateHebrewRuns(part: Document, ns: string): boolean {
  let changed = false;
  const is = (node: Element | null, name: string) => node?.namespaceURI === ns && node.localName === name;
  const child = (parent: Element, name: string) => Array.from(parent.children).find(c => is(c, name));
  for (const bidi of Array.from(part.getElementsByTagNameNS(ns, 'bidi'))) {
    const p = bidi.parentElement?.parentElement;
    if (!p || !is(p, 'p') || !is(bidi.parentElement, 'pPr') ||
        !['1', 'true', 'on'].includes(bidi.getAttributeNS(ns, 'val') ?? '1') ||
        p.getElementsByTagNameNS(ns, 'fldChar').length) continue;
    // Restrict the fix to plain text children. Never split a field, link,
    // tracked revision, picture, styled direction override, break or tab.
    for (const run of Array.from(p.children)) {
      if (!is(run, 'r')) continue;
      const props = child(run, 'rPr'), text = child(run, 't');
      if (!text || run.childElementCount !== (props ? 2 : 1) || text.childNodes.length !== 1 ||
          text.firstChild?.nodeType !== 3 || (props && ['rtl', 'rStyle', 'rPrChange', 'cs'].some(k => child(props, k)))) continue;
      const pieces = fragments(text.textContent || '');
      if (!pieces) continue;
      const group = part.createDocumentFragment();
      for (const piece of pieces) {
        const clone = run.cloneNode(true) as Element;
        const t = child(clone, 't')!;
        t.textContent = piece.text;
        if (/^ | $/.test(piece.text)) t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        if (piece.rtl) {
          const rPr = child(clone, 'rPr') ?? clone.insertBefore(part.createElementNS(ns, 'w:rPr'), t);
          rPr.insertBefore(part.createElementNS(ns, 'w:rtl'), child(rPr, 'lang') || null);
        }
        group.appendChild(clone);
      }
      run.replaceWith(group);
      changed = true;
    }
  }
  return changed;
}
