/** Structural validation only; an inventory is never a visual-review approval. */
import { validDocxMapping } from './visualSourceContract.js';
const object = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const digest = (v: any): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const part = (v: any): v is string => typeof v === 'string' && !!v && !v.startsWith('/') && !v.includes('\\')
  && !v.split('/').some(p => !p || p === '.' || p === '..');
const text = (v: any): v is string => typeof v === 'string' && v.length > 0;
const integer = (v: any, min: number) => Number.isSafeInteger(v) && v >= min;

export function validXlsxInventory(v: any, sourceSha256: string): boolean {
  if (!object(v) || v.inventoryVersion !== 1 || v.scanComplete !== true || !digest(sourceSha256) || v.sourceSha256 !== sourceSha256
    || !Array.isArray(v.packageParts) || !v.packageParts.length || v.packageParts.length > 10000
    || !Array.isArray(v.sheets) || !v.sheets.length || !Array.isArray(v.visuals)
    || !Array.isArray(v.gaps) || !Array.isArray(v.externalRelationships) || !Array.isArray(v.alternateChoices)) return false;
  const parts = new Map<string, string>();
  for (const p of v.packageParts) {
    if (!object(p) || !part(p.sourcePart) || parts.has(p.sourcePart) || !digest(p.sha256) || !integer(p.sizeBytes, 0)
      || !['referenced_visual_or_sheet', 'enumerated_not_interpreted', 'media_without_occurrence'].includes(p.status)) return false;
    parts.set(p.sourcePart, p.sha256);
  }
  if (!parts.has('xl/workbook.xml')) return false;
  for (const [i, s] of v.sheets.entries()) {
    if (!object(s) || s.sheetIndex !== i + 1 || !text(s.sheetName) || !['visible', 'hidden', 'veryHidden'].includes(s.sheetState)
      || (s.sourcePart !== undefined && !parts.has(s.sourcePart))) return false;
    if (!s.sourcePart && !v.gaps.some((g: any) => object(g) && g.sheetIndex === s.sheetIndex && g.reason === 'unsupported_sheet_relationship')) return false;
  }
  if (new Set(v.sheets.map((s: any) => s.sheetName)).size !== v.sheets.length) return false;
  const ids = new Set<string>();
  for (const item of v.visuals) {
    if (!object(item) || !integer(item.sheetIndex, 1)) return false;
    const sheet = v.sheets[item.sheetIndex - 1];
    if (!sheet || item.sourcePart !== sheet.sourcePart || item.sheetName !== sheet.sheetName || item.sheetState !== sheet.sheetState
      || !parts.has(item.drawingPart) || !text(item.drawingRelationshipId) || !text(item.structuralPath)
      || !/^xlsx-[a-f0-9]{64}$/.test(item.elementId ?? '') || ids.has(item.elementId)
      || !digest(item.candidateSha256) || item.mappingStatus !== 'unresolved' || !text(item.anchorXml)
      || typeof item.embeddedImageReviewEligible !== 'boolean'
      || item.embeddedImageReviewEligible && (item.kind !== 'image' || item.locationStatus !== 'cell-anchor' || item.images?.length !== 1)
      || !['image', 'chart', 'unsupported'].includes(item.kind) || !object(item.dependencies)
      || !Array.isArray(item.images) || !Array.isArray(item.charts) || !Array.isArray(item.labels)) return false;
    ids.add(item.elementId);
    if (item.locationStatus === 'cell-anchor') {
      if (typeof item.cell !== 'string' || !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(item.cell)) return false;
      const match = /^([A-Z]+)([0-9]+)$/.exec(item.cell)!;
      const col = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
      if (col > 16384 || Number(match[2]) > 1048576 || item.sourceLocation !== `${item.sheetName}!${item.cell}`) return false;
    } else if (item.locationStatus !== 'uncertain' || item.cell !== null || item.sourceLocation !== `sheet[${item.sheetIndex}]`
      || !v.gaps.some((g: any) => object(g) && g.reason === 'visual_anchor_location_uncertain' && g.drawingPart === item.drawingPart
        && item.structuralPath.startsWith(g.structuralPath + '/'))) return false;
    for (const [name, hash] of Object.entries(item.dependencies)) if (!parts.has(name) || hash !== parts.get(name)) return false;
    for (const name of [item.sourcePart, item.drawingPart, ...item.images, ...item.charts]) if (!parts.has(name) || item.dependencies[name] !== parts.get(name)) return false;
    if (item.kind === 'image' && !item.images.length || item.kind === 'chart' && !item.charts.length) return false;
    if (!item.labels.every((label: any) => object(label) && parts.has(label.sourcePart)
      && item.dependencies[label.sourcePart] === parts.get(label.sourcePart) && text(label.structuralPath) && text(label.text)
      && label.visualParent === item.elementId && label.basis === 'OOXML stored label/value; visual interpretation pending')) return false;
  }
  return v.alternateChoices.every((c: any) => object(c) && parts.has(c.sourcePart) && text(c.structuralPath) && c.selected === 'Fallback')
    && v.gaps.every((g: any) => object(g) && text(g.reason))
    && v.externalRelationships.every((r: any) => object(r) && part(r.sourcePart) && parts.has(r.sourcePart)
      && text(r.relationshipId) && text(r.target) && text(r.type) && r.external === true);
}

/** Initial extraction map. Resolved review requires a separate evidence contract. */
export function validXlsxExtractionMap(v: any, allowUnresolved = false): boolean {
  if (!object(v) || v.schemaVersion !== 7 || v.format !== 'excel' || !validXlsxInventory(v.xlsxInventory, v.sourceSha256)
    || !Array.isArray(v.entries) || !Array.isArray(v.visualAssets)) return false;
  const inventory = v.xlsxInventory;
  const visuals = new Map<string, any>(inventory.visuals.map((x: any) => [x.elementId, x]));
  const location = (item: any, visual: any) => object(item) && !!visual && item.unitKind === 'xlsx-element'
    && ['sourcePart', 'drawingPart', 'drawingRelationshipId', 'structuralPath', 'elementId', 'sheetIndex',
      'sheetName', 'sheetState', 'cell', 'sourceLocation', 'locationStatus'].every(k => item[k] === visual[k])
    && item.contextSha256 === visual.candidateSha256;
  const markers = new Set<string>(), labels = new Set<string>(), reviewed = new Set<string>();
  for (const entry of v.entries) {
    if (!object(entry) || !integer(entry.parsedTextLineStart, 1) || !integer(entry.parsedTextLineEnd, entry.parsedTextLineStart)) return false;
    if (entry.kind === 'alternative-result') {
      if (!object(entry.provenance) || entry.textOrigin !== 'agent_alternative'
        || entry.sourceLocation !== 'document' && !v.entries.some((e: any) => object(e) && e.kind !== 'alternative-result' && e.sourceLocation === entry.sourceLocation)) return false;
    } else if (entry.kind === 'visual-review') {
      if (!allowUnresolved || !location(entry, visuals.get(entry.elementId)) || reviewed.has(entry.elementId)
        || !['visual_description', 'visual_transcription'].includes(entry.textOrigin)) return false;
      reviewed.add(entry.elementId);
    } else if (entry.kind === 'visual-marker') {
      if (!location(entry, visuals.get(entry.elementId)) || markers.has(entry.elementId)) return false;
      markers.add(entry.elementId);
    } else if (entry.kind === 'stored-visual-label') {
      const parent = visuals.get(entry.visualParent);
      if (!parent || labels.has(entry.elementId) || entry.unitKind !== 'xlsx-label' || entry.sheetIndex !== parent.sheetIndex || entry.sheetName !== parent.sheetName
        || !parent.labels.some((l: any, i: number) => ['sourcePart', 'structuralPath', 'visualParent', 'basis'].every(k => l[k] === entry[k])
          && entry.elementId === `${parent.elementId}/label[${i + 1}]` && entry.sourceLocation === `${parent.sourceLocation}/label[${i + 1}]`)) return false;
      labels.add(entry.elementId);
    } else {
      if (!['worksheet', 'worksheet-row', 'cell'].includes(entry.kind) || entry.unitKind !== undefined
        || !inventory.sheets.some((s: any) => entry.kind === 'worksheet' ? entry.sourceLocation === `sheet[${s.sheetName}]`
          : typeof entry.sourceLocation === 'string' && entry.sourceLocation.startsWith(s.sheetName + '!')
            && /^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(entry.sourceLocation.slice(s.sheetName.length + 1)))) return false;
    }
  }
  const assets = new Set<string>(), seen = new Set<string>();
  for (const asset of v.visualAssets) {
    if (!object(asset) || !digest(asset.sha256) || asset.id !== `asset-${asset.sha256}` || assets.has(asset.id)
      || !integer(asset.sizeBytes, 1) || !Array.isArray(asset.occurrences) || !asset.occurrences.length) return false;
    assets.add(asset.id);
    const ext = asset.mimeType === 'image/png' ? 'png' : asset.mimeType === 'image/jpeg' ? 'jpg' : null;
    if (asset.renderOnly === true ? asset.mimeType !== 'application/xml' || asset.path !== undefined
      : !ext || asset.path !== `images/${asset.sha256}.${ext}`) return false;
    for (const item of asset.occurrences) {
      const visual = object(item) ? visuals.get(item.elementId) : undefined;
      if (!location(item, visual) || seen.has(item.elementId)) return false;
      if (item.review !== undefined) {
        const r = item.review, m = r?.mapping;
        if (!allowUnresolved || !object(r) || !text(r.note)
          || !['pending', 'unresolved', 'reviewed', 'not_material'].includes(r.status)) return false;
        if (['reviewed', 'not_material'].includes(r.status)) {
          if (!['image', 'chart'].includes(visual.kind) || !validDocxMapping(m, item, v.sourceSha256)) return false;
          if (m.method === 'embedded_image' && (!visual.embeddedImageReviewEligible || asset.renderOnly === true
            || m.assetId !== asset.id || m.assetSha256 !== asset.sha256)) return false;
        } else if (m !== undefined) return false;
        if (r.status === 'reviewed' && (!text(r.text) || !['visual_description', 'visual_transcription'].includes(r.textOrigin)
          || !reviewed.has(item.elementId) || !v.entries.some((e: any) => e.kind === 'visual-review' && e.elementId === item.elementId && e.textOrigin === r.textOrigin))) return false;
      }
      if (reviewed.has(item.elementId) && item.review?.status !== 'reviewed') return false;
      if (asset.renderOnly !== true && (visual.kind !== 'image' || visual.images.length !== 1
        || visual.dependencies[visual.images[0]] !== asset.sha256)) return false;
      seen.add(item.elementId);
    }
  }
  return seen.size === visuals.size && markers.size === visuals.size
    && labels.size === inventory.visuals.reduce((sum: number, item: any) => sum + item.labels.length, 0);
}
