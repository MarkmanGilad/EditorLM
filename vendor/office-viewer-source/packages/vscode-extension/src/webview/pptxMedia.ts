import JSZip from 'jszip';

type Media = { id?: string; mediaPath: string; mediaKind: string };
type Reference = { target: string; path: string; parserPath: string; external: boolean; present: boolean; relationshipId: string; elementIds: string[] };
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MEDIA_TYPES = new Set([`${REL}/video`, `${REL}/audio`, 'http://schemas.microsoft.com/office/2007/relationships/media',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/video', 'http://purl.oclc.org/ooxml/officeDocument/relationships/audio']);
const references = new Map<number, Reference[]>();
const reported = new Set<string>();

function externalPath(target: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(target) || target.includes('\\');
}
function partPath(part: string, target: string): string {
  // URL normalizes package paths only; no network request is made.
  return decodeURIComponent(new URL(target, `https://package.invalid/${part}`).pathname).slice(1);
}
function parserPath(part: string, target: string): string {
  // The pinned parser joins even External targets to the slide folder, then
  // removes empty segments (file:///C:/... becomes ppt/slides/file:/C:/...).
  const segments: string[] = [];
  for (const segment of (part.slice(0, part.lastIndexOf('/') + 1) + target).split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') segments.pop(); else segments.push(segment);
  }
  return segments.join('/');
}
function xml(text: string): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(text.replace(/\0/g, ''))) throw new Error('Active PPTX XML is unsupported');
  const result = new DOMParser().parseFromString(text, 'application/xml');
  if (result.querySelector('parsererror')) throw new Error('Invalid PPTX relationship XML');
  return result;
}

/** Read only bounded relationship metadata. Source bytes are never rewritten. */
export async function preparePptxMedia(buffer: ArrayBuffer): Promise<void> {
  references.clear();
  reported.clear();
  const zip = await JSZip.loadAsync(buffer);
  const files = Object.values(zip.files);
  // Declared sizes on loaded JSZip entries bound metadata inflation.
  const size = (file: JSZip.JSZipObject) =>
    (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  if (files.length > 100000 || files.reduce((sum, file) => sum + size(file), 0) > 512000000) {
    throw new Error('PPTX metadata resource limit exceeded');
  }
  let xmlBytes = 0;
  const read = async (name: string) => {
    const file = zip.file(name);
    if (!file) throw new Error(`Missing PPTX part: ${name}`);
    xmlBytes += size(file);
    if (size(file) > 16000000 || xmlBytes > 64000000) throw new Error('PPTX metadata resource limit exceeded');
    return xml(await file.async('string'));
  };
  const presentation = await read('ppt/presentation.xml');
  const rels = await read('ppt/_rels/presentation.xml.rels');
  const byId = new Map(Array.from(rels.documentElement.children).map(r => [r.getAttribute('Id'), r]));
  const slides = Array.from(presentation.getElementsByTagNameNS('*', 'sldId'));
  for (const [index, slide] of slides.entries()) {
    const relation = byId.get(slide.getAttributeNS(REL, 'id') ||
      slide.getAttributeNS('http://purl.oclc.org/ooxml/officeDocument/relationships', 'id'));
    if (!relation || relation.getAttribute('TargetMode')?.toLowerCase() === 'external' ||
        externalPath(relation.getAttribute('Target') || '')) throw new Error('Invalid PPTX slide relationship');
    const part = partPath('ppt/presentation.xml', relation.getAttribute('Target')!);
    const slash = part.lastIndexOf('/');
    const relPart = `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
    if (!zip.file(relPart)) continue;
    const slideXml = await read(part);
    const result: Reference[] = [];
    for (const r of Array.from((await read(relPart)).documentElement.children)) {
      if (!MEDIA_TYPES.has(r.getAttribute('Type') || '')) continue;
      const target = r.getAttribute('Target') || '';
      const external = r.getAttribute('TargetMode')?.toLowerCase() === 'external' || externalPath(target);
      const path = external ? target : partPath(part, target);
      const relationshipId = r.getAttribute('Id') || '';
      const elementIds = new Set<string>();
      for (const node of Array.from(slideXml.getElementsByTagName('*'))) {
        if (!['videoFile', 'audioFile', 'quickTimeFile', 'media'].includes(node.localName)) continue;
        if (!Array.from(node.attributes).some(attr => [REL, 'http://purl.oclc.org/ooxml/officeDocument/relationships'].includes(attr.namespaceURI || '') && attr.value === relationshipId)) continue;
        let shape = node.parentElement;
        while (shape && !['pic', 'sp', 'graphicFrame'].includes(shape.localName)) shape = shape.parentElement;
        const id = shape?.getElementsByTagNameNS('*', 'cNvPr')[0]?.getAttribute('id');
        if (id) elementIds.add(id);
      }
      result.push({ target, path, parserPath: parserPath(part, target), external, present: !external && !!zip.file(path),
        relationshipId, elementIds: [...elementIds] });
    }
    references.set(index, result);
  }
}

function reference(slideIndex: number, media: Media): Reference | undefined {
  const path = media.mediaPath.replace(/^\/+/, '');
  return references.get(slideIndex)?.find(r => r.path === path || r.parserPath === path || r.target === media.mediaPath);
}

export class PptxMediaUnavailable extends Error {
  constructor(readonly kind: 'external' | 'missing' | 'unresolved') { super(`PPTX media ${kind}`); }
}

export function checkedMediaPath(slideIndex: number, media: Media): string {
  const ref = reference(slideIndex, media);
  if (ref?.external || externalPath(media.mediaPath)) throw new PptxMediaUnavailable('external');
  if (!ref) throw new PptxMediaUnavailable('unresolved');
  if (!ref.present) throw new PptxMediaUnavailable('missing');
  return ref.path;
}

/** Only known missing/external media is recoverable at the archive boundary.
 * Resource, parser, corrupt-package and unexpected fetch errors retain identity. */
export function reportPptxMediaFailure(slideIndex: number, media: Media, kind: string, cause: unknown): void {
  const ref = reference(slideIndex, media);
  const key = JSON.stringify([slideIndex, media.id, media.mediaPath, kind]);
  if (reported.has(key)) return;
  reported.add(key);
  console.warn('[EditorLM PPTX media]', {
    slideNumber: slideIndex + 1, elementId: media.id ?? (ref?.elementIds.length === 1 ? ref.elementIds[0] : null),
    elementIds: ref?.elementIds ?? [],
    mediaPath: media.mediaPath, target: ref?.target ?? media.mediaPath,
    relationshipId: ref?.relationshipId ?? null,
    referenceKind: ref?.external || externalPath(media.mediaPath) ? 'external' : ref ? 'internal' : 'unknown',
    mediaKind: media.mediaKind, failureKind: kind, cause,
    causeDetails: cause && typeof cause === 'object' ? {
      name: 'name' in cause ? cause.name : undefined,
      message: 'message' in cause ? cause.message : undefined,
      code: 'code' in cause ? cause.code : undefined,
    } : { message: String(cause) },
  });
}
