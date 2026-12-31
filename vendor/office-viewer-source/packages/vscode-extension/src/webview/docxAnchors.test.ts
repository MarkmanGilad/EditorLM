import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { prepareDocxPreview } from './docxAnchors';

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const dom = new JSDOM('');
beforeAll(() => {
  vi.stubGlobal('DOMParser', dom.window.DOMParser);
  vi.stubGlobal('XMLSerializer', dom.window.XMLSerializer);
});
afterAll(() => { vi.unstubAllGlobals(); dom.window.close(); });
async function fixture(body: string, target = '../sources/rules.html?x=1&amp;y=2') {
  const zip = new JSZip();
  zip.file('word/document.xml', `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="${rel}"><Relationship Id="r1" Type="${r}/hyperlink" TargetMode="External" Target="${target}"/></Relationships>`);
  zip.file('word/media/original.bin', new Uint8Array([0, 255, 17, 23]));
  return zip.generateAsync({ type: 'arraybuffer' });
}
const parse = (s: string) => new DOMParser().parseFromString(s, 'application/xml');

describe('external DOCX anchors in the viewer copy', () => {
  it('keeps separate anchors sharing a relationship and preserves the input and unrelated entries', async () => {
    const input = await fixture('<w:hyperlink r:id="r1" w:anchor="סעיף 9"><w:r><w:t>first</w:t></w:r></w:hyperlink><w:hyperlink r:id="r1" w:anchor="Seif10"/><w:hyperlink r:id="r1"/><w:hyperlink w:anchor="internal"/>');
    const before = new Uint8Array(input).slice();
    const result = await prepareDocxPreview(input);
    expect(new Uint8Array(input)).toEqual(before);
    const zip = await JSZip.loadAsync(result);
    expect(await zip.file('word/media/original.bin')!.async('uint8array')).toEqual(new Uint8Array([0, 255, 17, 23]));
    const xml = parse(await zip.file('word/document.xml')!.async('string'));
    const links = Array.from(xml.getElementsByTagNameNS(w, 'hyperlink'));
    const rels = parse(await zip.file('word/_rels/document.xml.rels')!.async('string'));
    const target = (i: number) => Array.from(rels.documentElement.children).find(n => n.getAttribute('Id') === links[i].getAttributeNS(r, 'id'))?.getAttribute('Target');
    expect(target(0)).toBe(`../sources/rules.html?x=1&y=2#${encodeURIComponent('סעיף 9')}`);
    expect(target(1)).toBe('../sources/rules.html?x=1&y=2#Seif10');
    expect(target(2)).toBe('../sources/rules.html?x=1&y=2');
    expect(links[0].hasAttributeNS(w, 'anchor')).toBe(false);
    expect(links[3].getAttributeNS(w, 'anchor')).toBe('internal');
    expect(xml.documentElement.textContent).toBe('first');
  });
  it('keeps an explicit address fragment and is idempotent', async () => {
    const input = await fixture('<w:hyperlink r:id="r1" w:anchor="separate"/>', 'file:///C:/a.html#existing');
    const result = await prepareDocxPreview(input);
    const zip = await JSZip.loadAsync(result);
    expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain('file:///C:/a.html#existing');
    expect(await prepareDocxPreview(result)).toBe(result);
  });
  it('leaves internal bookmarks and unanchored documents byte-identical', async () => {
    const input = await fixture('<w:hyperlink w:anchor="bookmark"/><w:hyperlink r:id="r1"/>');
    expect(await prepareDocxPreview(input)).toBe(input);
  });
});

describe('mixed Hebrew runs in the viewer copy', () => {
  const sentence = 'AI משולב במשפט עברי עם מספר 123.';
  const run = (text: string, props = '') =>
    '<w:r>' + props + '<w:t>' + text + '</w:t></w:r>';
  const paragraph = (content: string, pPr = '<w:bidi/>') =>
    '<w:p><w:pPr>' + pPr + '</w:pPr>' + content + '</w:p>';
  const body = async (bytes: ArrayBuffer) => parse(await (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string'));
  const runs = (xml: Document) => Array.from(xml.getElementsByTagNameNS(w, 'r'));

  it('keeps repeated text exactly once, its whitespace and formatting, and the original archive', async () => {
    const original = sentence + ' ' + sentence;
    const input = await fixture(paragraph(run(original, '<w:rPr><w:b/><w:color w:val="123456"/></w:rPr>')));
    const before = new Uint8Array(input).slice();
    const output = await prepareDocxPreview(input);
    const doc = await body(output);
    const pieces = runs(doc);
    expect(pieces.map(r => r.textContent)).toEqual([
      'AI', ' משולב במשפט עברי עם מספר ', '123', '. ', 'AI', ' משולב במשפט עברי עם מספר ', '123', '.',
    ]);
    expect(pieces.map(r => r.getElementsByTagNameNS(w, 'rtl').length)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    for (const piece of pieces) {
      expect(piece.getElementsByTagNameNS(w, 'b')).toHaveLength(1);
      expect(piece.getElementsByTagNameNS(w, 'color')[0].getAttributeNS(w, 'val')).toBe('123456');
      const t = piece.getElementsByTagNameNS(w, 't')[0];
      if (/^ | $/.test(t.textContent!)) expect(t.getAttribute('xml:space')).toBe('preserve');
    }
    expect(doc.documentElement.textContent).toBe(original);
    expect(new Uint8Array(input)).toEqual(before);
    expect(await prepareDocxPreview(output)).toBe(output);
  });

  it('respects explicit alignment and grid order and handles a document without relationships', async () => {
    const mixed = 'בדיקה (Office 365) ומחיר 24.5% ב־2026.';
    const left = paragraph(run(mixed), '<w:bidi w:val="on"/><w:jc w:val="left"/>');
    const center = paragraph(run('Table only'), '<w:jc w:val="center"/>');
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document xmlns:w="' + w + '"><w:body><w:tbl><w:tblPr><w:bidiVisual/></w:tblPr>' +
      '<w:tr><w:tc>' + left + '</w:tc><w:tc>' + center + '</w:tc></w:tr></w:tbl></w:body></w:document>');
    const doc = await body(await prepareDocxPreview(await zip.generateAsync({ type: 'arraybuffer' })));
    expect(Array.from(doc.getElementsByTagNameNS(w, 'tc'), c => c.textContent)).toEqual([mixed, 'Table only']);
    expect(Array.from(doc.getElementsByTagNameNS(w, 'jc'), v => v.getAttributeNS(w, 'val'))).toEqual(['left', 'center']);
    expect(doc.getElementsByTagNameNS(w, 'bidiVisual')).toHaveLength(1);
    expect(runs(doc).map(r => r.textContent)).toContain('(Office 365)');
    expect(runs(doc).map(r => r.textContent)).toContain('24.5%');
  });

  it('still binds external anchors without splitting the link label', async () => {
    const input = await fixture(paragraph(run(sentence) +
      '<w:hyperlink r:id="r1" w:anchor="Here">' + run(sentence) + '</w:hyperlink>'));
    const output = await prepareDocxPreview(input);
    const doc = await body(output);
    expect(runs(doc)).toHaveLength(5);
    expect(doc.getElementsByTagNameNS(w, 'hyperlink')[0].textContent).toBe(sentence);
    expect(await (await JSZip.loadAsync(output)).file('word/_rels/document.xml.rels')!.async('string')).toContain('#Here');
  });

  it.each([
    ['הופקד ₪1,234.50 בחשבון.', ['הופקד ', '₪1,234.50', ' בחשבון.']],
    ['מחיר 325.20$ לאחר הנחה.', ['מחיר ', '325.20$', ' לאחר הנחה.']],
    ['שער USD -3.5% וסכום €2.', ['שער ', 'USD -3.5%', ' וסכום ', '€2', '.']],
    ['כך נכתב USD +3.5% בתיק.', ['כך נכתב ', 'USD +3.5%', ' בתיק.']],
    ['ההפרש −42 ש״ח.', ['ההפרש −', '42', ' ש״ח.']],
    ['חוב של -42 ש״ח.', ['חוב של -', '42', ' ש״ח.']],
    ['ראו סעיף 16(2) לחוק.', ['ראו סעיף ', '16', '(', '2', ') לחוק.']],
    ['לפי ס׳ 5(א)(2) בתיק 123-04-26.', ['לפי ס׳ ', '5', '(א)(', '2', ') בתיק ', '123-04-26', '.']],
    ['טווח 15/04/2026–28/04/2026.', ['טווח ', '15/04/2026', '–', '28/04/2026', '.']],
    ['שיעור הריבית 5%–7% בשנה.', ['שיעור הריבית ', '5%', '–', '7%', ' בשנה.']],
    ['Office 0.92.1 הוצגה.', ['Office 0.92.1', ' הוצגה.']],
    ['הפער הוא \u200e-5.6% לעומת אשתקד.', ['הפער הוא ', '\u200e-5.6%', ' לעומת אשתקד.']],
    ['מבחן AI ושיעור \u200e-5.5%\u200e רצוי.', ['מבחן ', 'AI', ' ושיעור ', '\u200e-5.5%\u200e', ' רצוי.']],
    ['שער USD \u200e-3.50%\u200e להיום.', ['שער ', 'USD \u200e-3.50%\u200e', ' להיום.']],
    ['סעיף \u200e+99,111.33₪ בעניין.', ['סעיף ', '\u200e+99,111.33₪', ' בעניין.']],
    ['הסכום \u200e$-45.12\u200e.', ['הסכום ', '\u200e$-45.12\u200e', '.']],
    ['החלטת U.S.A. בתיק.', ['החלטת ', 'U.S.A', '. בתיק.']],
  ] as const)('keeps numeric and punctuation boundaries in %s', async (value, expected) => {
    const input = await fixture(paragraph(run(value)));
    const output = await prepareDocxPreview(input);
    const doc = await body(output);
    expect(runs(doc).map(r => r.textContent)).toEqual(expected);
    expect(doc.documentElement.textContent).toBe(value);
  });

  it.each([
    ['only English', paragraph(run('An English paragraph with 42.'))],
    ['English amounts', paragraph(run('USD -3.5%, $321.00, 98£, 2026-01-01, +5, 7%–9%'))],
    ['leading LRM', paragraph(run('\u200e-3.5% בתיק.'))],
    ['embedded LRM', paragraph(run('גוף\u200e-3.5% בתיק.'))],
    ['LRM outside amount', paragraph(run('ההפרש \u200e-3.5% בתיק \u200eא.'))],
    ['RLM', paragraph(run('ההפרש \u200f-3.5% בתיק.'))],
    ['unrecognized LRM', paragraph(run('ההפרש \u200e-3.5%X בתיק.'))],
    ['explicit isolation', paragraph(run('ההפרש \u2066-3.5%\u2069 בתיק.'))],
    ['plain Hebrew', paragraph(run('משפט רגיל'))],
    ['implicit direction', paragraph(run(sentence), '')],
    ['LTR', paragraph(run(sentence), '<w:bidi w:val="0"/>')],
    ['explicit run direction', paragraph(run(sentence, '<w:rPr><w:rtl w:val="false"/></w:rPr>'))],
    ['styled run', paragraph(run(sentence, '<w:rPr><w:rStyle w:val="citation"/></w:rPr>'))],
    ['directional marks', paragraph(run('\u200e' + sentence))],
    ['tracked revision', paragraph('<w:ins>' + run(sentence) + '</w:ins>')],
    ['complex field', paragraph('<w:r><w:fldChar w:fldCharType="begin"/></w:r>' + run(sentence))],
    ['line break', paragraph('<w:r><w:t>' + sentence + '</w:t><w:br/></w:r>')],
    ['URL', paragraph(run('עבור אל https://example.invalid'))],
    ['long sequence', paragraph(run('AI חלון '.repeat(80)))],
  ])('leaves %s unchanged', async (_, xml) => {
    const input = await fixture(xml);
    expect(await prepareDocxPreview(input)).toBe(input);
  });
});
