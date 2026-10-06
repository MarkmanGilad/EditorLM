"""Shared slide/cell location and visual-asset contract (no rendering or execution)."""
import hashlib
import re

SCHEMA_VERSION = 5
DOCX_INVENTORY_VERSION = 5
HEX = re.compile(r"^[0-9a-f]{64}$")
MIMES = {"image/png": "png", "image/jpeg": "jpg", "image/svg+xml": "svg"}


def positive(value):
    return type(value) is int and 0 < value <= 9007199254740991


def valid_docx_mapping(m, item, source_sha256):
    digest = lambda v: isinstance(v, str) and HEX.fullmatch(v) is not None
    if isinstance(m, dict) and m.get('method') == 'embedded_image':
        image_path = m.get('assetPath')
        return (m.get('status') == 'verified' and m.get('sourceSha256') == source_sha256 and digest(source_sha256)
            and m.get('elementId') == item.get('elementId') and m.get('contextSha256') == item.get('contextSha256') and digest(m.get('contextSha256'))
            and digest(m.get('assetSha256')) and m.get('assetId') == 'asset-' + m['assetSha256']
            and isinstance(image_path, str) and re.fullmatch(r'\.editorlm/processed/[^/]+/images/[a-f0-9]{64}\.(png|jpg)', image_path) is not None
            and '\\' not in image_path and not any(p in ('.', '..') for p in image_path.split('/'))
            and image_path.rsplit('/', 1)[-1].split('.')[0] == m['assetSha256']
            and all(isinstance(m.get(k), str) and bool(m[k].strip()) and len(m[k]) <= 4000 for k in ('basis', 'contextBasis'))
            and set(m) <= {'status', 'method', 'sourceSha256', 'elementId', 'contextSha256', 'assetId', 'assetSha256', 'assetPath', 'basis', 'contextBasis'})
    if (not isinstance(m, dict) or m.get('status') != 'verified' or m.get('method') != 'agent_visual'
        or m.get('sourceSha256') != source_sha256 or not digest(m.get('sourceSha256'))
        or m.get('elementId') != item.get('elementId') or m.get('contextSha256') != item.get('contextSha256')
        or not all(digest(m.get(k)) for k in ('contextSha256', 'derivativeId', 'derivativeSha256', 'manifestSha256'))
        or not positive(m.get('pageStart')) or not positive(m.get('pageEnd')) or m['pageEnd'] < m['pageStart']
        or not isinstance(m.get('basis'), str) or not m['basis'].strip() or len(m['basis']) > 4000
        or not isinstance(m.get('derivativePath'), str)
        or not re.fullmatch(r'\.editorlm/processed/[^/]+/review-derivative-[a-f0-9]{64}\.pdf', m['derivativePath'])
        or '\\' in m['derivativePath'] or '..' in m['derivativePath'].split('/')
        or not m['derivativePath'].endswith('/review-derivative-' + m['derivativeId'] + '.pdf')
        or m.get('manifestPath') != m['derivativePath'][:-4] + '.json'): return False
    if 'crop' in m:
        c = m['crop']
        if (not isinstance(c, dict) or set(c) != {'left', 'top', 'right', 'bottom'} or m['pageStart'] != m['pageEnd']
            or any(type(v) not in (float, int) or not 0 <= v <= 1 for v in c.values())
            or c['left'] >= c['right'] or c['top'] >= c['bottom']): return False
    return True


def valid_docx_inventory(value, source_sha256):
    """Structural validation only; no claim of rendering or coverage."""
    text = lambda v: isinstance(v, str) and bool(v)
    digest = lambda v: isinstance(v, str) and HEX.fullmatch(v) is not None
    if (not isinstance(value, dict) or type(value.get('inventoryVersion')) is not int or value['inventoryVersion'] != DOCX_INVENTORY_VERSION
        or value.get('scanComplete') is not True or not digest(source_sha256) or value.get('sourceSha256') != source_sha256
        or value.get('targetView') != 'current-text-without-deletions'
        or any(not isinstance(value.get(k), list) for k in ('parts', 'paragraphs', 'visuals', 'gaps', 'excluded', 'alternateChoices'))): return False
    parts = value.get('packageParts')
    if not isinstance(parts, list) or not 0 < len(parts) <= 10000: return False
    dispositions = {'scanned_story_or_visual_labels', 'visual_dependency', 'excluded_from_selected_view', 'package_relationship_metadata',
                    'presentation_support_requires_review', 'document_metadata_not_body_evidence', 'media_without_selected_occurrence', 'uninterpreted_part'}
    package_parts, total = {}, 0
    for part in parts:
        if (not isinstance(part, dict) or not text(part.get('sourcePart')) or '\\' in part['sourcePart']
            or any(c in ('', '.', '..') for c in part['sourcePart'].split('/')) or part['sourcePart'] in package_parts
            or not digest(part.get('sha256')) or type(part.get('sizeBytes')) is not int or not 0 <= part['sizeBytes'] <= 9007199254740991
            or not isinstance(part.get('status'), str) or part['status'] not in dispositions): return False
        package_parts[part['sourcePart']] = part; total += part['sizeBytes']
        if part['status'] == 'uninterpreted_part' and not any(isinstance(g, dict) and g.get('sourcePart') == part['sourcePart'] and g.get('reason') == 'uninterpreted_package_part' for g in value['gaps']): return False
    if total > 128 * 1024 * 1024 or package_parts.get('word/document.xml', {}).get('status') != 'scanned_story_or_visual_labels': return False
    ids, visual_ids = set(), set()
    def parent(v): return v is None or isinstance(v, str) and v in visual_ids
    def location(v):
        return (isinstance(v, dict) and text(v.get('sourcePart')) and v['sourcePart'] in package_parts and not v['sourcePart'].startswith('/')
                and '\\' not in v['sourcePart'] and '..' not in v['sourcePart'].split('/')
                and all(text(v.get(k)) for k in ('structuralPath', 'story', 'sourceLocation'))
                and isinstance(v.get('elementId'), str) and re.fullmatch(r'docx-[a-f0-9]{64}', v['elementId']) is not None)
    def unique(v):
        if not location(v) or v['elementId'] in ids: return False
        ids.add(v['elementId']); return True
    sections = value.get('sections')
    if not isinstance(sections, list) or len(sections) > 10000: return False
    for index, section in enumerate(sections, 1):
        if (not unique(section) or section['sourcePart'] != 'word/document.xml'
            or type(section.get('index')) is not int or section['index'] != index
            or any(type(section.get(k)) is not bool for k in ('differentFirstPage', 'evenAndOddHeaders'))
            or section.get('mappingStatus') != 'unresolved' or not isinstance(section.get('variants'), list) or len(section['variants']) != 6): return False
        slots = set()
        for variant in section['variants']:
            if not isinstance(variant, dict) or variant.get('kind') not in ('header', 'footer') or variant.get('type') not in ('default', 'first', 'even'): return False
            slot = variant['kind'] + '[' + variant['type'] + ']'
            eligible = variant['type'] == 'default' or (section['differentFirstPage'] if variant['type'] == 'first' else section['evenAndOddHeaders'])
            target = variant.get('sourcePart')
            if (slot in slots or variant.get('story') != 'body/section[' + str(index) + ']/' + slot
                or type(variant.get('eligible')) is not bool or variant['eligible'] != eligible
                or type(variant.get('inherited')) is not bool or target is None and variant['inherited']
                or 'sourcePart' not in variant or not (target is None or isinstance(target, str) and target in package_parts)
                or not text(variant.get('displayCondition')) or not text(variant.get('pageMapping'))): return False
            if target is not None and eligible and not any(isinstance(p, dict) and p.get('sourcePart') == target and p.get('story') == variant['story'] for p in value['parts']): return False
            slots.add(slot)
    for visual in value['visuals']:
        if (not unique(visual) or not digest(visual.get('candidateSha256'))
            or any(not isinstance(visual.get(k), list) for k in ('images', 'labels'))
            or any(not isinstance(visual.get(k), dict) for k in ('dependencies', 'dependencyTypes'))
            or visual.get('mappingStatus') != 'unresolved'): return False
        visual_ids.add(visual['elementId'])
        if any(not isinstance(visual.get(k), list) for k in ('metadata', 'geometry')): return False
        for part, sha in visual['dependencies'].items():
            if sha != 'unresolved' and package_parts.get(part, {}).get('sha256') != sha: return False
        for image in visual['images']:
            if (not isinstance(image, dict) or not digest(image.get('sha256')) or not isinstance(image.get('sourcePart'), str)
                or package_parts.get(image['sourcePart'], {}).get('sha256') != image['sha256']): return False
    for paragraph in value['paragraphs']:
        if (not unique(paragraph) or not isinstance(paragraph.get('text'), str)
            or 'visualParent' not in paragraph or not parent(paragraph['visualParent'])): return False
    for visual in value['visuals']:
        if 'parentElementId' not in visual or not parent(visual['parentElementId']): return False
        for label in visual['labels']:
            if not unique(label) or not isinstance(label.get('text'), str) or label.get('visualParent') != visual['elementId']: return False
    return (all(isinstance(p, dict) and all(text(p.get(k)) for k in ('sourcePart', 'story', 'status')) and p['sourcePart'] in package_parts for p in value['parts'])
            and all(isinstance(g, dict) and text(g.get('reason')) for g in value['gaps']))


def valid_visual_map(value):
    if not isinstance(value, dict): return False
    if value.get('format') == 'excel' and value.get('schemaVersion') == 7:
        from xlsx_inventory_contract import valid_xlsx_extraction_map
        return valid_xlsx_extraction_map(value, allow_unresolved=True)
    docx = value.get('format') == 'docx' and value.get('schemaVersion') == 6
    if docx:
        if not valid_docx_inventory(value.get('docxInventory'), value.get('sourceSha256')): return False
    elif value.get('schemaVersion') != SCHEMA_VERSION: return False
    kind = 'docx-element' if docx else {"pptx": "slide", "notebook": "cell"}.get(value.get("format"))
    if kind is None:
        return False
    count = 0 if docx else value.get("slideCount" if kind == "slide" else "cellCount")
    if type(count) is not int or count < 0 or count > 9007199254740991:
        return False
    entries, assets = value.get("entries"), value.get("visualAssets")
    if not isinstance(entries, list) or not isinstance(assets, list):
        return False
    docx_locations = ([*value['docxInventory']['paragraphs'], *value['docxInventory']['visuals'],
                       *[label for v in value['docxInventory']['visuals'] for label in v['labels']]] if docx else [])
    def location(item):
        if docx:
            return (isinstance(item, dict) and item.get('unitKind') == kind
                    and any(all(v.get(k) == item.get(k) for k in ('elementId', 'sourceLocation', 'sourcePart', 'structuralPath', 'story')) for v in docx_locations))
        return (isinstance(item, dict) and item.get("unitKind") == kind
                and positive(item.get("unitIndex")) and item["unitIndex"] <= count
                and isinstance(item.get("elementId"), str) and 0 < len(item["elementId"]) <= 512
                and isinstance(item.get("sourceLocation"), str)
                and (item["sourceLocation"] == f"{kind}[{item['unitIndex']}]"
                     or item["sourceLocation"].startswith(f"{kind}[{item['unitIndex']}]/"))
                and ("outputIndex" not in item or positive(item["outputIndex"])))
    for entry in entries:
        document_alternative = (isinstance(entry, dict) and entry.get('kind') == 'alternative-result'
                                and entry.get('sourceLocation') == 'document' and 'unitKind' not in entry
                                and 'unitIndex' not in entry and isinstance(entry.get('provenance'), dict))
        if (not (location(entry) or document_alternative) or not positive(entry.get("parsedTextLineStart"))
                or not positive(entry.get("parsedTextLineEnd"))
                or entry["parsedTextLineEnd"] < entry["parsedTextLineStart"]):
            return False
    ids, occurrences = set(), set()
    for asset in assets:
        if not isinstance(asset, dict):
            return False
        digest = asset.get("sha256")
        if not isinstance(digest, str) or not HEX.fullmatch(digest):
            return False
        if asset.get("id") != "asset-" + digest or asset["id"] in ids:
            return False
        ids.add(asset["id"])
        mime = asset.get("mimeType")
        render_only = asset.get("renderOnly") is True
        if render_only:
            if mime != ("application/xml" if kind == "slide" or docx else "application/json") or "path" in asset:
                return False
        elif mime not in MIMES or asset.get("path") != f"images/{digest}.{MIMES[mime]}":
            return False
        if not positive(asset.get("sizeBytes")) or not isinstance(asset.get("occurrences"), list) or not asset["occurrences"]:
            return False
        for item in asset["occurrences"]:
            if not location(item) or item["elementId"] in occurrences:
                return False
            if docx and not any(v['elementId'] == item['elementId'] and v['candidateSha256'] == item.get('contextSha256') for v in value['docxInventory']['visuals']): return False
            if docx and not render_only and not any(v['elementId'] == item['elementId'] and v.get('imageOnly') is True and len(v['images']) == 1 and v['images'][0]['sha256'] == digest for v in value['docxInventory']['visuals']): return False
            if docx and 'review' in item:
                review = item['review']
                if not isinstance(review, dict) or review.get('status') not in ('pending', 'unresolved', 'reviewed', 'not_material'): return False
                if review['status'] in ('reviewed', 'not_material'):
                    if not valid_docx_mapping(review.get('mapping'), item, value.get('sourceSha256')): return False
                elif 'mapping' in review: return False
                mapping = review.get('mapping', {})
                if mapping.get('method') == 'embedded_image' and (render_only or mapping['assetId'] != asset['id']
                    or mapping['assetSha256'] != digest or not mapping['assetPath'].endswith('/' + asset['path'])
                    or not any(v['elementId'] == item['elementId'] and v.get('embeddedImageReviewEligible') is True for v in value['docxInventory']['visuals'])): return False
            occurrences.add(item["elementId"])
    return not docx or len(occurrences) == len(value['docxInventory']['visuals'])


class VisualAssets:
    """Deduplicate bytes, never occurrence-specific review decisions."""
    def __init__(self):
        self.records = {}
        self.files = {}

    def add(self, data, mime, location):
        if mime not in MIMES or not isinstance(data, bytes) or not data:
            raise ValueError("Invalid visual asset.")
        digest = hashlib.sha256(data).hexdigest()
        relative = f"images/{digest}.{MIMES[mime]}"
        existing = self.records.get(digest)
        if existing and existing["mimeType"] != mime:
            raise ValueError("Visual asset MIME conflict.")
        if not existing:
            self.records[digest] = {"id": "asset-" + digest, "sha256": digest,
                                    "mimeType": mime, "path": relative,
                                    "sizeBytes": len(data), "occurrences": []}
            self.files[relative] = data
        self.records[digest]["occurrences"].append(dict(location))
        return f"[image: {relative}]"

    def unsupported(self, payload, location, reason):
        """A bounded marker/queue entry, never active content or an image path."""
        import json
        data = json.dumps(payload, sort_keys=True, ensure_ascii=True).encode("utf-8")
        digest = hashlib.sha256(data).hexdigest()
        if digest not in self.records:
            self.records[digest] = {"id": "asset-" + digest, "sha256": digest,
                "mimeType": "application/json", "renderOnly": True, "sizeBytes": len(data), "occurrences": []}
        self.records[digest]["occurrences"].append({**location, "reason": reason,
            "review": {"status": "unresolved", "note": reason}})
        return "[unsupported output: " + reason + "; asset-" + digest + "]"

    def candidate(self, xml_bytes, location, reason):
        """A source XML element requiring slide rendering; no imaginary image file."""
        digest = hashlib.sha256(xml_bytes).hexdigest()
        if digest not in self.records:
            self.records[digest] = {"id": "asset-" + digest, "sha256": digest, "mimeType": "application/xml",
                                    "renderOnly": True, "sizeBytes": len(xml_bytes), "occurrences": []}
        self.records[digest]["occurrences"].append({**location, "reason": reason})
        return "[visual: asset-" + digest + "]"


def visual_coverage_complete(record, source=''):
    if record.get('format') == 'pdf' and not valid_pdf_inventory_binding(record):
        return False
    if record.get("format") not in ("pptx", "notebook", "docx") and record.get('format') != 'pdf' and (record.get('lastProcessed') or {}).get('sourceContainer') != 'xlsx' and not source.lower().endswith('.xlsx'):
        return True
    p = record.get("lastProcessed") or {}
    c = p.get("visualCoverage") or {}
    return bool(c and c.get("sourceSha256") == record.get("sourceSha256")
                and c.get("canonicalTextSha256") == p.get("canonicalTextSha256")
                and c.get("locationMapSha256") == p.get("locationMapSha256")
                and isinstance(c.get("locationMapSha256"), str) and HEX.fullmatch(c["locationMapSha256"])
                and type(c.get("occurrenceCount")) is int and 0 <= c["occurrenceCount"] <= 9007199254740991
                and type(c.get("resolvedCount")) is int and c["resolvedCount"] == c["occurrenceCount"]
                and type(c.get("pendingCount")) is int and c["pendingCount"] == 0
                and type(c.get("unresolvedCount")) is int and c["unresolvedCount"] == 0)


def valid_pdf_inventory_binding(record):
    p = record.get('lastProcessed') or {}
    c = p.get('visualCoverage') or {}
    return (type(p.get('pdfInventoryVersion')) is int and p['pdfInventoryVersion'] in (3, 4)
        and c.get('sourceSha256') == record.get('sourceSha256')
        and c.get('canonicalTextSha256') == p.get('canonicalTextSha256')
        and c.get('locationMapSha256') == p.get('locationMapSha256')
        and all(type(c.get(k)) is int and c[k] >= 0 for k in ('occurrenceCount', 'resolvedCount', 'pendingCount', 'unresolvedCount'))
        and c['resolvedCount'] + c['pendingCount'] + c['unresolvedCount'] == c['occurrenceCount']
        and (p['pdfInventoryVersion'] == 3 or c.get('inventoryScanComplete') is True))
