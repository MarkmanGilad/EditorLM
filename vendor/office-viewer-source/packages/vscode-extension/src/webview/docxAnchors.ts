import JSZip from 'jszip';

const WORD = ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'];
const REL = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'];

function parseXml(value: string): Document {
  const parsed = new DOMParser().parseFromString(value, 'application/xml');
  if (parsed.getElementsByTagName('parsererror').length) throw new Error('Invalid DOCX hyperlink XML.');
  return parsed;
}

/** Normalize only the viewer's in-memory copy. A shared relationship can have
 * different w:anchor values, so each anchored link needs its own relationship. */
export async function preserveExternalAnchors(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(buffer);
  let changed = false;
  for (const name of Object.keys(zip.files)) {
    if (!/^word\/(?:[^/]+\/)*[^/]+\.xml$/.test(name)) continue;
    const slash = name.lastIndexOf('/');
    const relName = `${name.slice(0, slash + 1)}_rels/${name.slice(slash + 1)}.rels`;
    const relFile = zip.file(relName);
    if (!relFile) continue;
    const xml = await zip.file(name)!.async('string');
    if (!xml.includes('hyperlink')) continue;
    const part = parseXml(xml);
    const rels = parseXml(await relFile.async('string'));
    const relationships = Array.from(rels.documentElement.children);
    const ids = new Set(relationships.map(r => r.getAttribute('Id')));
    let serial = 0, partChanged = false;
    for (const ns of WORD) {
      for (const link of Array.from(part.getElementsByTagNameNS(ns, 'hyperlink'))) {
        const anchor = link.getAttributeNS(ns, 'anchor');
        const relNs = REL.find(n => link.hasAttributeNS(n, 'id'));
        if (!anchor || !relNs) continue; // Internal bookmarks stay internal.
        const original = relationships.find(r => r.getAttribute('Id') === link.getAttributeNS(relNs, 'id'));
        if (!original || original.getAttribute('TargetMode') !== 'External' || !original.getAttribute('Type')?.endsWith('/hyperlink')) continue;
        const target = original.getAttribute('Target');
        if (!target) continue;
        let id: string;
        do { id = `editorlmAnchor${++serial}`; } while (ids.has(id));
        ids.add(id);
        const clone = original.cloneNode(true) as Element;
        clone.setAttribute('Id', id);
        clone.setAttribute('Target', target.includes('#') ? target : `${target}#${encodeURIComponent(anchor)}`);
        rels.documentElement.appendChild(clone);
        const attr = link.getAttributeNodeNS(relNs, 'id')!;
        link.setAttributeNS(relNs, attr.name, id);
        link.removeAttributeNS(ns, 'anchor');
        partChanged = true;
      }
    }
    if (partChanged) {
      const serializer = new XMLSerializer();
      zip.file(name, serializer.serializeToString(part));
      zip.file(relName, serializer.serializeToString(rels));
      changed = true;
    }
  }
  return changed ? zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }) : buffer;
}
