"""Structural XLSX inventory contract, mirrored by shared/xlsxInventory.ts."""
import re


def valid_xlsx_extraction_map(v, allow_unresolved=False):
    from visual_source_contract import valid_docx_mapping
    if (not isinstance(v, dict) or v.get('schemaVersion') != 7 or v.get('format') != 'excel'
            or not valid_xlsx_inventory(v.get('xlsxInventory'), v.get('sourceSha256'))
            or not isinstance(v.get('entries'), list) or not isinstance(v.get('visualAssets'), list)): return False
    inventory = v['xlsxInventory']; visuals = {x['elementId']: x for x in inventory['visuals']}
    def location(item, visual):
        return (isinstance(item, dict) and isinstance(visual, dict) and item.get('unitKind') == 'xlsx-element'
                and all(item.get(k) == visual[k] for k in ('sourcePart', 'drawingPart', 'drawingRelationshipId', 'structuralPath',
                    'elementId', 'sheetIndex', 'sheetName', 'sheetState', 'cell', 'sourceLocation', 'locationStatus'))
                and item.get('contextSha256') == visual['candidateSha256'])
    markers, labels, reviewed = set(), set(), set()
    for entry in v['entries']:
        if (not isinstance(entry, dict) or type(entry.get('parsedTextLineStart')) is not int or type(entry.get('parsedTextLineEnd')) is not int
                or not 1 <= entry['parsedTextLineStart'] <= entry['parsedTextLineEnd'] <= 9007199254740991): return False
        if entry.get('kind') == 'alternative-result':
            if (not isinstance(entry.get('provenance'), dict) or entry.get('textOrigin') != 'agent_alternative'
                    or entry.get('sourceLocation') != 'document' and not any(isinstance(e, dict) and e.get('kind') != 'alternative-result'
                        and e.get('sourceLocation') == entry.get('sourceLocation') for e in v['entries'])): return False
        elif entry.get('kind') == 'visual-review':
            identity = entry.get('elementId')
            if (not allow_unresolved or not isinstance(identity, str) or not location(entry, visuals.get(identity))
                    or identity in reviewed or entry.get('textOrigin') not in ('visual_description', 'visual_transcription')): return False
            reviewed.add(identity)
        elif entry.get('kind') == 'visual-marker':
            if not isinstance(entry.get('elementId'), str) or not location(entry, visuals.get(entry['elementId'])) or entry['elementId'] in markers: return False
            markers.add(entry['elementId'])
        elif entry.get('kind') == 'stored-visual-label':
            parent = visuals.get(entry.get('visualParent')) if isinstance(entry.get('visualParent'), str) else None
            if (not parent or not isinstance(entry.get('elementId'), str) or entry['elementId'] in labels or entry.get('unitKind') != 'xlsx-label' or entry.get('sheetIndex') != parent['sheetIndex'] or entry.get('sheetName') != parent['sheetName']
                    or not any(all(label.get(k) == entry.get(k) for k in ('sourcePart', 'structuralPath', 'visualParent', 'basis'))
                               and entry.get('elementId') == parent['elementId'] + '/label[' + str(i) + ']'
                               and entry.get('sourceLocation') == parent['sourceLocation'] + '/label[' + str(i) + ']'
                               for i, label in enumerate(parent['labels'], 1))): return False
            labels.add(entry['elementId'])
        else:
            if entry.get('kind') not in ('worksheet', 'worksheet-row', 'cell') or 'unitKind' in entry: return False
            loc = entry.get('sourceLocation')
            if not isinstance(loc, str) or not any(loc == 'sheet[' + s['sheetName'] + ']' if entry['kind'] == 'worksheet'
                   else loc.startswith(s['sheetName'] + '!') and re.fullmatch(r'[A-Z]{1,3}[1-9][0-9]{0,6}', loc[len(s['sheetName']) + 1:])
                   for s in inventory['sheets']): return False
    assets, seen = set(), set()
    for asset in v['visualAssets']:
        if (not isinstance(asset, dict) or not isinstance(asset.get('sha256'), str) or not re.fullmatch(r'[a-f0-9]{64}', asset['sha256'])
                or asset.get('id') != 'asset-' + asset['sha256'] or asset['id'] in assets or type(asset.get('sizeBytes')) is not int
                or not 1 <= asset['sizeBytes'] <= 9007199254740991 or not isinstance(asset.get('occurrences'), list) or not asset['occurrences']): return False
        assets.add(asset['id'])
        ext = {'image/png': 'png', 'image/jpeg': 'jpg'}.get(asset.get('mimeType'))
        if asset.get('renderOnly') is True:
            if asset.get('mimeType') != 'application/xml' or 'path' in asset: return False
        elif not ext or asset.get('path') != 'images/' + asset['sha256'] + '.' + ext: return False
        for item in asset['occurrences']:
            if not isinstance(item, dict) or not isinstance(item.get('elementId'), str): return False
            visual = visuals.get(item['elementId'])
            if not location(item, visual) or item['elementId'] in seen: return False
            if 'review' in item:
                review = item['review']
                if (not allow_unresolved or not isinstance(review, dict) or review.get('status') not in ('pending', 'unresolved', 'reviewed', 'not_material')
                        or not isinstance(review.get('note'), str) or not review['note']): return False
                mapping = review.get('mapping')
                if review['status'] in ('reviewed', 'not_material'):
                    if (visual['kind'] not in ('image', 'chart') or not valid_docx_mapping(mapping, item, v['sourceSha256'])): return False
                    if mapping.get('method') == 'embedded_image' and (not visual['embeddedImageReviewEligible'] or asset.get('renderOnly') is True
                            or mapping.get('assetId') != asset['id'] or mapping.get('assetSha256') != asset['sha256']): return False
                elif 'mapping' in review: return False
                if review['status'] == 'reviewed' and (not isinstance(review.get('text'), str) or not review['text']
                        or review.get('textOrigin') not in ('visual_description', 'visual_transcription') or item['elementId'] not in reviewed
                        or not any(e.get('kind') == 'visual-review' and e.get('elementId') == item['elementId'] and e.get('textOrigin') == review['textOrigin'] for e in v['entries'])): return False
            if item['elementId'] in reviewed and item.get('review', {}).get('status') != 'reviewed': return False
            if asset.get('renderOnly') is not True and (visual['kind'] != 'image' or len(visual['images']) != 1
                    or visual['dependencies'][visual['images'][0]] != asset['sha256']): return False
            seen.add(item['elementId'])
    return len(seen) == len(visuals) == len(markers) and len(labels) == sum(len(item['labels']) for item in inventory['visuals'])


def valid_xlsx_inventory(v, source_sha256):
    def text(x): return isinstance(x, str) and bool(x)
    def digest(x): return isinstance(x, str) and re.fullmatch(r'[a-f0-9]{64}', x) is not None
    def part(x): return text(x) and not x.startswith('/') and '\\' not in x and not any(p in ('', '.', '..') for p in x.split('/'))
    def integer(x, minimum): return type(x) is int and minimum <= x <= 9007199254740991
    if (not isinstance(v, dict) or type(v.get('inventoryVersion')) is not int or v['inventoryVersion'] != 1
            or v.get('scanComplete') is not True or not digest(source_sha256) or v.get('sourceSha256') != source_sha256
            or not all(isinstance(v.get(k), list) for k in ('packageParts', 'sheets', 'visuals', 'gaps', 'externalRelationships', 'alternateChoices'))
            or not 1 <= len(v['packageParts']) <= 10000 or not v['sheets']): return False
    parts = {}
    for p in v['packageParts']:
        if (not isinstance(p, dict) or not part(p.get('sourcePart')) or p['sourcePart'] in parts or not digest(p.get('sha256'))
                or not integer(p.get('sizeBytes'), 0) or p.get('status') not in ('referenced_visual_or_sheet', 'enumerated_not_interpreted', 'media_without_occurrence')): return False
        parts[p['sourcePart']] = p['sha256']
    if 'xl/workbook.xml' not in parts: return False
    for i, s in enumerate(v['sheets'], 1):
        if (not isinstance(s, dict) or not integer(s.get('sheetIndex'), 1) or s['sheetIndex'] != i or not text(s.get('sheetName'))
                or s.get('sheetState') not in ('visible', 'hidden', 'veryHidden')
                or 'sourcePart' in s and (not part(s['sourcePart']) or s['sourcePart'] not in parts)): return False
        if 'sourcePart' not in s and not any(isinstance(g, dict) and g.get('sheetIndex') == i and g.get('reason') == 'unsupported_sheet_relationship' for g in v['gaps']): return False
    if len({s['sheetName'] for s in v['sheets']}) != len(v['sheets']): return False
    ids = set()
    for item in v['visuals']:
        if not isinstance(item, dict) or not integer(item.get('sheetIndex'), 1) or item['sheetIndex'] > len(v['sheets']): return False
        sheet = v['sheets'][item['sheetIndex'] - 1]
        if (any(item.get(k) != sheet.get(k) for k in ('sourcePart', 'sheetName', 'sheetState'))
                or not part(item.get('drawingPart')) or item['drawingPart'] not in parts
                or not text(item.get('drawingRelationshipId')) or not text(item.get('structuralPath'))
                or not isinstance(item.get('elementId'), str) or not re.fullmatch(r'xlsx-[a-f0-9]{64}', item['elementId']) or item['elementId'] in ids
                or not digest(item.get('candidateSha256')) or item.get('mappingStatus') != 'unresolved' or not text(item.get('anchorXml'))
                or type(item.get('embeddedImageReviewEligible')) is not bool
                or item['embeddedImageReviewEligible'] and (item.get('kind') != 'image' or item.get('locationStatus') != 'cell-anchor' or not isinstance(item.get('images'), list) or len(item['images']) != 1)
                or item.get('kind') not in ('image', 'chart', 'unsupported') or not isinstance(item.get('dependencies'), dict)
                or not isinstance(item.get('images'), list) or not isinstance(item.get('charts'), list) or not isinstance(item.get('labels'), list)): return False
        ids.add(item['elementId'])
        if item.get('locationStatus') == 'cell-anchor':
            coordinate = item.get('cell')
            if not isinstance(coordinate, str) or not re.fullmatch(r'[A-Z]{1,3}[1-9][0-9]{0,6}', coordinate): return False
            letters, row = re.fullmatch(r'([A-Z]+)([0-9]+)', coordinate).groups()
            col = 0
            for c in letters: col = col * 26 + ord(c) - 64
            if col > 16384 or int(row) > 1048576 or item.get('sourceLocation') != sheet['sheetName'] + '!' + coordinate: return False
        elif (item.get('locationStatus') != 'uncertain' or 'cell' not in item or item['cell'] is not None
              or item.get('sourceLocation') != 'sheet[' + str(item['sheetIndex']) + ']'
              or not any(isinstance(g, dict) and g.get('reason') == 'visual_anchor_location_uncertain'
                         and g.get('drawingPart') == item['drawingPart'] and isinstance(g.get('structuralPath'), str)
                         and item['structuralPath'].startswith(g['structuralPath'] + '/') for g in v['gaps'])): return False
        for name, value in item['dependencies'].items():
            if name not in parts or value != parts[name]: return False
        for name in [item.get('sourcePart'), item['drawingPart'], *item['images'], *item['charts']]:
            if not part(name) or name not in parts or item['dependencies'].get(name) != parts[name]: return False
        if item['kind'] == 'image' and not item['images'] or item['kind'] == 'chart' and not item['charts']: return False
        if not all(isinstance(label, dict) and part(label.get('sourcePart')) and label['sourcePart'] in parts
                   and item['dependencies'].get(label['sourcePart']) == parts[label['sourcePart']]
                   and text(label.get('structuralPath')) and text(label.get('text')) and label.get('visualParent') == item['elementId']
                   and label.get('basis') == 'OOXML stored label/value; visual interpretation pending' for label in item['labels']): return False
    return (all(isinstance(c, dict) and part(c.get('sourcePart')) and c['sourcePart'] in parts
                and text(c.get('structuralPath')) and c.get('selected') == 'Fallback' for c in v['alternateChoices'])
            and all(isinstance(g, dict) and text(g.get('reason')) for g in v['gaps'])
            and all(isinstance(r, dict) and part(r.get('sourcePart')) and r['sourcePart'] in parts
                    and all(text(r.get(k)) for k in ('relationshipId', 'target', 'type')) and r.get('external') is True
                    for r in v['externalRelationships']))
