import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { preparePptxMedia, checkedMediaPath, PptxMediaUnavailable, reportPptxMediaFailure } from './pptxMedia';
import { patchPptxMedia } from '../../../../../office-viewer-build/pptx-media-patch.mjs';

const dom = new JSDOM('');
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const warn = vi.fn();
let media: HTMLMediaElement[] = [];
let frame: FrameRequestCallback;
let labels: string[] = [];
const original = readFileSync('node_modules/@silurus/ooxml/dist/pptx-BxJ_RBSY.js', 'utf8');
const patched = patchPptxMedia(original);
const handleSource = patched.slice(patched.indexOf('async function $e('), patched.indexOf('\nfunction et('));
const present = new Function('checkedMediaPath', 'PptxMediaUnavailable', 'reportPptxMediaFailure', 'et', 'tt',
  `const M = 914400; return (${handleSource});`)(checkedMediaPath, PptxMediaUnavailable, reportPptxMediaFailure,
    () => ({ x: 0, y: 0, w: 100, h: 100 }), (_: unknown, __: unknown, label: string) => labels.push(label));
beforeAll(() => {
  vi.stubGlobal('DOMParser', dom.window.DOMParser);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(console, 'warn').mockImplementation(warn);
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {}, setTransform() {} } as never);
  vi.spyOn(dom.window.HTMLMediaElement.prototype, 'load').mockImplementation(function(this: HTMLMediaElement) { media.push(this); });
  vi.spyOn(dom.window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); dom.window.close(); });
beforeEach(async () => {
  media = []; labels = []; warn.mockClear();
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', `<p:presentation xmlns:p="urn:p" xmlns:r="${rel}"><p:sldIdLst><p:sldId r:id="slide"/></p:sldIdLst></p:presentation>`);
  zip.file('ppt/slides/slide9.xml', `<p:sld xmlns:p="urn:p"/>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<Relationships xmlns="${packageRel}"><Relationship Id="slide" Target="slides/slide9.xml"/></Relationships>`);
  zip.file('ppt/slides/_rels/slide9.xml.rels', `<Relationships xmlns="${packageRel}">
    <Relationship Id="good" Type="${rel}/video" Target="../media/good.mp4"/>
    <Relationship Id="missing" Type="${rel}/video" Target="../media/missing.mp4"/>
    <Relationship Id="external" Type="${rel}/video" Target="airport.avi" TargetMode="External"/>
    </Relationships>`);
  zip.file('ppt/media/good.mp4', new Uint8Array([1]));
  const buffer = await zip.generateAsync({ type: 'arraybuffer' });
  const before = new Uint8Array(buffer).slice();
  await preparePptxMedia(buffer);
  expect(new Uint8Array(buffer)).toEqual(before);
});
const element = (path: string) => ({ id: 'shape-7', mediaPath: path, mediaKind: 'video', mimeType: 'video/mp4' });
const options = (fetchMedia = vi.fn(async () => new Blob())) => ({ slideIndex: 0, width: 100, height: 100,
  slideWidthEmu: 914400, drawBase: vi.fn(), fetchMedia, onError: vi.fn() });

describe('PPTX media failure boundary', () => {
  it('uses relationship mode and package presence, not r:link or slide filename numbering', () => {
    expect(checkedMediaPath(0, element('ppt/media/good.mp4'))).toBe('ppt/media/good.mp4');
    for (const path of ['ppt/media/missing.mp4', 'airport.avi', 'file:///C:/author/video.avi']) {
      expect(() => checkedMediaPath(0, element(path))).toThrow(PptxMediaUnavailable);
    }
  });
  it('retains a failed poster, skips external fetch, and initializes the later healthy video', async () => {
    const opts = options();
    const handle = await present(document.createElement('canvas'), [element('ppt/media/missing.mp4'), element('airport.avi'), element('ppt/media/good.mp4')], opts);
    expect(opts.drawBase).toHaveBeenCalledOnce();
    expect(opts.fetchMedia).toHaveBeenCalledExactlyOnceWith('ppt/media/good.mp4');
    expect(labels).toEqual(['Media unavailable', 'Media unavailable']);
    expect(opts.onError).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][1]).toMatchObject({ slideNumber: 1, elementId: 'shape-7', referenceKind: 'internal', failureKind: 'missing' });
    handle.destroy();
  });
  it('keeps decode errors local and removes listeners on disposal', async () => {
    const opts = options();
    const handle = await present(document.createElement('canvas'), [element('ppt/media/good.mp4')], opts);
    media[0].dispatchEvent(new dom.window.Event('error'));
    frame(0);
    expect(labels).toContain('Media unavailable');
    expect(opts.onError).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][1]).toMatchObject({ failureKind: 'decode', referenceKind: 'internal' });
    handle.destroy();
    warn.mockClear();
    media[0].dispatchEvent(new dom.window.Event('error'));
    expect(warn).not.toHaveBeenCalled();
  });
  it.each(['ooxml-resource-limit', 'parser-crashed', 'corrupt-package'])('preserves fatal %s fetch failures and releases previous resources', async (code) => {
    const fatal = Object.assign(new Error(code), { code });
    const fetch = vi.fn().mockResolvedValueOnce(new Blob()).mockRejectedValueOnce(fatal);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await expect(present(document.createElement('canvas'), [element('ppt/media/good.mp4'), element('ppt/media/good.mp4')], options(fetch))).rejects.toBe(fatal);
    expect(revoke).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    revoke.mockRestore();
  });
  it('isolates a synchronous unsupported load and an asynchronous play rejection', async () => {
    const opts = options();
    vi.mocked(dom.window.HTMLMediaElement.prototype.load).mockImplementationOnce(() => { throw new DOMException('codec', 'NotSupportedError'); });
    const first = await present(document.createElement('canvas'), [element('ppt/media/good.mp4')], opts);
    expect(labels).toContain('Media unavailable');
    expect(opts.onError).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][1]).toMatchObject({ failureKind: 'load', causeDetails: { name: 'NotSupportedError', message: 'codec' } });
    first.destroy(); warn.mockClear(); labels = [];
    const play = vi.spyOn(dom.window.HTMLMediaElement.prototype, 'play').mockRejectedValue(new DOMException('codec', 'NotSupportedError'));
    const second = await present(document.createElement('canvas'), [element('ppt/media/good.mp4')], opts);
    second.play(); await Promise.resolve(); frame(0);
    expect(labels).toContain('Media unavailable');
    expect(opts.onError).not.toHaveBeenCalled();
    expect(warn.mock.calls[0][1]).toMatchObject({ failureKind: 'play' });
    second.destroy(); play.mockRestore();
  });
  it('refuses an unrecognized pinned renderer instead of silently omitting the fix', () => {
    expect(() => patchPptxMedia(original.replace('throw u(), nt(e, t);', 'throw t;'))).toThrow('patch drift');
  });
});
