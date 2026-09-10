import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { preserveExternalAnchors } from './docxAnchors';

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
    const result = await preserveExternalAnchors(input);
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
    const result = await preserveExternalAnchors(input);
    const zip = await JSZip.loadAsync(result);
    expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toContain('file:///C:/a.html#existing');
    expect(await preserveExternalAnchors(result)).toBe(result);
  });
  it('leaves internal bookmarks and unanchored documents byte-identical', async () => {
    const input = await fixture('<w:hyperlink w:anchor="bookmark"/><w:hyperlink r:id="r1"/>');
    expect(await preserveExternalAnchors(input)).toBe(input);
  });
});
