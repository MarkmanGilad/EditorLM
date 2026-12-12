from pdf_inventory_contract import valid_pdf_inventory
from visual_source_contract import DOCX_INVENTORY_VERSION
"""Versioned capability inventory. Pending means unknown, unsupported or failed, never absent."""
import re
import zipfile
import xml.etree.ElementTree as ET

DOMAINS = {
    'text': ['text'], 'code': ['text'], 'structured-text': ['text'], 'markdown': ['text', 'linked-content'],
    'csv': ['cells'], 'excel': ['cells', 'objects', 'presentation', 'external-content', 'structure'],
    'html': ['text', 'objects', 'presentation', 'external-content'], 'rtf': ['text', 'objects', 'presentation'],
    'email': ['text', 'attachments', 'objects'],
    'pdf': ['text', 'appearance', 'attachments'], 'image': ['appearance'],
    'docx': ['text', 'structure', 'objects', 'presentation'], 'pptx': ['text', 'visuals'],
    'notebook': ['text', 'visuals'], 'media': ['speech'], 'opaque': ['structure', 'content'],
}

def coverage_adapter(fmt):
    return fmt + (':7' if fmt == 'docx' else ':5' if fmt == 'pdf' else ':4' if fmt in ('html', 'rtf') else ':2' if fmt == 'csv' else ':1')


def coverage_domain_complete(domain, fmt):
    if fmt == 'pdf' and domain.get('id') == 'pdf-inventory-incomplete': return False
    if domain.get('status') in ('reviewed', 'not_material'): return True
    return (fmt == 'pdf' and domain.get('id') == 'attachments' and domain.get('domain') == 'attachments'
            and domain.get('status') == 'pending' and domain.get('presence') == 'unknown'
            and domain.get('occurrenceCount') == 0 and domain.get('completionRequired') is False
            and domain.get('inventoryBasis') in ('catalog_scan_no_findings', 'attachment_scan_limit_no_findings'))

def valid_coverage(c, fmt):
    digest = lambda v: isinstance(v, str) and re.fullmatch(r'[a-f0-9]{64}', v) is not None
    text = lambda v: isinstance(v, str) and bool(v.strip()) and len(v) <= 4000
    if not isinstance(c, dict) or not isinstance(fmt, str): return False
    scope, tool, rows = c.get('scope'), c.get('tool'), c.get('domains')
    if (c.get('invalidated') is True or isinstance(c.get('schemaVersion'), bool) or c.get('schemaVersion') != 1 or c.get('adapter') != coverage_adapter(fmt)
        or not digest(c.get('sourceSha256')) or 'canonicalTextSha256' not in c or not (c['canonicalTextSha256'] is None or digest(c['canonicalTextSha256']))
        or 'locationMapSha256' not in c or not (c.get('locationMapSha256') is None or digest(c.get('locationMapSha256')))
        or not isinstance(scope, dict) or scope.get('kind') not in ('whole', 'partial')
        or not text(scope.get('context')) or not text(scope.get('description'))
        or not isinstance(tool, dict) or not text(tool.get('name')) or not text(tool.get('version'))
        or not isinstance(rows, list) or not 0 < len(rows) <= 1000): return False
    ids = set()
    for d in rows:
        if not isinstance(d, dict): return False
        if (not text(d.get('id')) or d['id'] in ids or not text(d.get('domain')) or not text(d.get('note'))
            or d.get('status') not in ('reviewed', 'not_material', 'pending', 'unresolved')
            or d.get('presence') not in ('present', 'absent', 'unknown') or not isinstance(d.get('scanned'), bool)
            or not isinstance(d.get('capabilities'), list) or any(x not in ('detect', 'extract', 'render', 'verify') for x in d['capabilities'])
            or d.get('status') in ('reviewed', 'not_material') and (not d['scanned'] or d['presence'] == 'unknown' or not text(d.get('basis')))
            or d['presence'] == 'absent' and not d['scanned']): return False
        ids.add(d['id'])
    return all(any(d['domain'] == domain for d in rows) for domain in DOMAINS.get(fmt, DOMAINS['opaque']))

def current_xlsx_inventory_binding(record, source=''):
    p = record.get('lastProcessed') or {}
    if not source.lower().endswith('.xlsx') and p.get('sourceContainer') != 'xlsx': return True
    binding = p.get('xlsxInventoryBinding') or {}
    return bool(record.get('format') == 'excel' and p.get('sourceContainer') == 'xlsx'
                and type(p.get('processorVersion')) is int and p['processorVersion'] == 2
                and type(binding.get('version')) is int and binding['version'] == 1
                and binding.get('sourceSha256') == record.get('sourceSha256')
                and binding.get('canonicalTextSha256') == p.get('canonicalTextSha256')
                and isinstance(binding.get('locationMapSha256'), str)
                and re.fullmatch(r'[a-f0-9]{64}', binding['locationMapSha256'])
                and binding['locationMapSha256'] == p.get('locationMapSha256'))


def source_coverage_complete(record, source=''):
    p = record.get('lastProcessed') or {}
    if record.get('format') == 'markdown':
        inventory = p.get('markdownImageInventory') or {}
        domains = (p.get('coverage') or {}).get('domains') or []
        if (inventory.get('version') != 1 or inventory.get('sourceSha256') != record.get('sourceSha256')
                or not isinstance(inventory.get('domains'), list)
                or any(not any(d.get('id') == image.get('id') and d.get('domain') == 'linked-content'
                               and d.get('presence') == 'present' for d in domains) for image in inventory['domains'])):
            return False
    c = p.get('coverage')
    if record.get('format') in ('markdown', 'html', 'rtf', 'email') and any(
            (d.get('visualKind') == 'linked-image' or d.get('objectType') in ('img', 'image', 'input'))
            and d.get('status') in ('reviewed', 'not_material')
            and not any(e.get('sourceSha256') == record.get('sourceSha256') and d.get('id') in e.get('imageDomainIds', [])
                        for e in p.get('derivatives', [])) for d in (c or {}).get('domains', [])):
        return False
    required = {'csv': 2, 'rtf': 4}.get(record.get('format'))
    if required is not None and (type(p.get('processorVersion')) is not int or p['processorVersion'] != required): return False
    if not current_xlsx_inventory_binding(record, source): return False
    if record.get('format') == 'docx':
        binding = p.get('docxInventoryBinding') or {}
        if (type(binding.get('version')) is not int or binding['version'] != 5
            or binding.get('sourceSha256') != record.get('sourceSha256')
            or binding.get('canonicalTextSha256') != p.get('canonicalTextSha256')
            or not isinstance(binding.get('locationMapSha256'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', binding['locationMapSha256'])
            or binding['locationMapSha256'] != p.get('locationMapSha256')): return False
    return bool(valid_coverage(c, record.get('format', 'opaque')) and c['canonicalTextSha256'] is not None
                and c['sourceSha256'] == record.get('sourceSha256') == p.get('sourceSha256')
                and c['canonicalTextSha256'] == p.get('canonicalTextSha256')
                and c.get('locationMapSha256') == p.get('locationMapSha256')
                and c['scope']['kind'] == 'whole'
                and all(coverage_domain_complete(d, record['format']) for d in c['domains']))

def obsolete_ocr_text_hold(domain, ocr_review_status):
    return (domain.get('id') == 'text' and domain.get('status') == 'pending'
            and 'pendingOcrPages' in domain and ocr_review_status == 'complete')


def extraction_coverage(original, record, location_map):
    fmt, p = record['format'], record['lastProcessed']
    rows = [dict(id=d, domain=d, status='pending', presence='unknown', scanned=False,
                 capabilities=[], note='This extractor does not verify this domain; inspect with an available local tool.')
            for d in DOMAINS.get(fmt, DOMAINS['opaque'])]
    def resolved(domain, basis, presence='present'):
        row = next(d for d in rows if d['id'] == domain)
        row.update(status='reviewed', presence=presence, scanned=True, capabilities=['detect', 'extract'], basis=basis, note=basis)
    text_basis = {
        'text': 'Literal local text retained without executing its contents.',
        'code': 'Literal source code retained without execution.',
        'structured-text': 'Literal structured text retained without evaluating its contents.',
        'markdown': 'Literal Markdown retained; linked content requires separate review.',
        'pdf': 'Page text from selectable text or OCR retained; appearance and attachments require separate review.',
        'pptx': 'Slide text from the visual-source extractor retained; visual occurrences require separate review.',
        'notebook': 'Cell source and supported stored text outputs retained; visual outputs and truncations are tracked separately.',
    }
    if fmt in text_basis:
        resolved('text', text_basis[fmt])
    if fmt == 'email':
        mail = location_map.get('emailInventory') or {}
        if mail.get('version') == 1:
            if mail.get('warnings'):
                rows[0].update(capabilities=['extract'], note='MIME text is incomplete or uncertain. Check emailInventory.warnings and the original message.')
            else:
                resolved('text', 'Message headers and selected body text retained with MIME locations. Alternate renderings are not independent messages.')
            for domain, label in [('attachments', 'Attached files and nested messages'), ('objects', 'Inline images, HTML formatting and external content')]:
                items = mail.get(domain, [])
                if items:
                    next(d for d in rows if d['id'] == domain).update(scanned=True, presence='present', capabilities=['detect'],
                        inventoryLocation='emailInventory.' + domain, occurrenceCount=len(items),
                        note=label + ' require separate inspection. No attached files or remote resources were opened.')
                elif mail.get('scanComplete'):
                    resolved(domain, 'The MIME scan found no ' + label.lower() + '.', 'absent')
            for i, item in enumerate(mail.get('attachments', []), 1):
                rows.append(dict(id=f'email:attachment:{i}', domain='attachments', status='pending', presence='present',
                                 scanned=True, capabilities=['detect'], sourceLocation=item['sourceLocation'],
                                 note='The attachment label is available. Its content has not been processed.'))
            rows.extend(mail.get('images', []))
    text_limits = {
        'docx': 'Only body paragraphs and table-cell text are extracted. VML/DrawingML text boxes, headers, footers, notes and other text-bearing parts are not fully covered; inspect the original and publish missing text before resolving this domain.',
        'rtf': 'RTF body, notes, headers, footers and field results have logical locations. Unsupported destinations and font-specific encodings still require inspection; publish missing text before resolving this domain.',
    }
    if fmt in text_limits:
        next(d for d in rows if d['id'] == 'text').update(capabilities=['extract'], note=text_limits[fmt])
    if fmt == 'docx':
        inventory = location_map.get('docxInventory') or {}
        if inventory.get('inventoryVersion') == DOCX_INVENTORY_VERSION and inventory.get('scanComplete') is True and inventory.get('sourceSha256') == record['sourceSha256']:
            next(d for d in rows if d['id'] == 'text').update(inventoryLocation='docxInventory',
                note='Body, table, textbox, referenced story text and stored visual labels retained with logical locations. Inventory gaps, fields, revision view and renderer agreement still require inspection; publish missing text before resolving this domain.')
            next(d for d in rows if d['id'] == 'structure').update(inventoryLocation='docxInventory',
                note='OOXML logical structure and explicit gaps retained; inventory scan completion is not source completeness.')
            visuals = inventory.get('visuals', [])
            next(d for d in rows if d['id'] == 'objects').update(inventoryLocation='docxInventory.visuals',
                occurrenceCount=len(visuals), presence='present' if visuals else 'unknown',
                capabilities=['detect'], note='Detected visual occurrences require mapping and review; zero detected occurrences does not prove absence of unsupported components.')
            next(d for d in rows if d['id'] == 'presentation')['note'] = 'Resolve detected extraction gaps or attached-image obligations; ordinary Word formatting does not require visual review. Logical source locations are not physical page numbers.'
            if not inventory.get('gaps') and not visuals and isinstance(inventory.get('gaps'), list):
                resolved('text', 'Current-view text and stored page fields extracted with logical locations; no detected content gaps. Automatic extraction, not agent verification.')
                resolved('structure', 'OOXML stories, table cells and relationships scanned without detected unsupported components.')
                resolved('objects', 'Complete source inventory found no visual occurrences or unsupported-content gaps.', 'absent')
                resolved('presentation', 'No detected visual or semantic-formatting obligations. Ordinary formatting does not require agent review; physical pagination is resolved separately.', 'absent')

    if fmt == 'html':
        inventory = location_map.get('htmlInventory') or {}
        if inventory.get('version') == 4 and inventory.get('scanComplete') is True:
            summaries = inventory.get('summaries', {})
            dynamic = bool(summaries.get('presentation', {}).get('count'))
            unknown_objects = dynamic or bool(summaries.get('external-content', {}).get('count'))
            if inventory.get('textComplete') is True and not summaries.get('text', {}).get('count'):
                resolved('text', 'Body text retained in document order with occurrence offsets; contracted attributes follow their block or reference matching descendant text. Hyperlinks remain map references. Code and DOM comments are inventoried as non-body text; rendered appearance is not verified.',
                         'present' if any('canonicalStart' in n for n in inventory.get('nodes', [])) else 'absent')
            objects = inventory.get('objects', [])
            if objects:
                next(d for d in rows if d['id'] == 'objects').update(scanned=True, presence='present', capabilities=['detect'],
                    note='Object occurrences inventoried; each requires explicit review independently of page presentation.')
                rows.extend(objects)
            elif not unknown_objects:
                resolved('objects', 'Complete DOM scan found no supported object occurrences and no uninterpreted CSS/code.', 'absent')
            if not summaries.get('external-content', {}).get('count') and not dynamic:
                resolved('external-content', 'DOM resource attributes scanned; CSS and code resource dependencies remain subject to presentation review. No direct resource dependencies found.', 'absent')
            for domain, summary in summaries.items():
                next(d for d in rows if d['id'] == domain).update(status='pending', presence='present', scanned=True,
                    capabilities=['detect'], inventoryLocation='htmlInventory.summaries.' + domain,
                    occurrenceCount=summary['count'], uniqueCount=summary['uniqueCount'])
            if unknown_objects:
                next(d for d in rows if d['id'] == 'objects')['note'] = 'Uninterpreted CSS/code or resource dependencies may contain additional objects; detected occurrences and generated content require review.'
            next(d for d in rows if d['id'] == 'presentation')['note'] = 'Static text is not rendered appearance. Inspect CSS, generated content, layout and conditional template/noscript meaning; no scripts or resources were executed or loaded.'
        else:
            next(d for d in rows if d['id'] == 'text')['note'] = 'Current HTML DOM inventory is missing or incomplete; rerun the current extractor.'
    if fmt == 'csv': resolved('cells', 'CSV parser traversed every record; no rendering or formula execution.')
    if fmt == 'image' and p.get('ocrReviewStatus') == 'complete' and not p.get('ocrUnresolvedCount'):
        resolved('appearance', 'No outstanding required OCR/vision review items; actual visual verification is recorded in page provenance.')
    if fmt == 'pdf':
        appearance = next(d for d in rows if d['id'] == 'appearance')
        appearance['note'] = 'Review detected independent raster images. Page scans use the OCR review reasons; vector drawings are optional visible suggestions.'
        inventory = location_map.get('pdfInventory') or {}
        if valid_pdf_inventory(inventory, record['sourceSha256']):
            required_pages = [page for page in inventory['pages'] if page['appearanceRequired']]
            appearance.update(presence='present' if required_pages else 'absent' if inventory['scanComplete'] else 'unknown', capabilities=['detect'],
                scanned=inventory['scanComplete'], inventoryLocation='pdfInventory.pages', occurrenceCount=len(required_pages))
            attachments = inventory.get('attachments') or {}
            attachment_scan_complete = attachments.get('coverage') == 'reachable_structural_holders' and attachments.get('scanComplete') is True
            next(d for d in rows if d['id'] == 'attachments').update(
                presence='present' if attachments.get('items') else 'unknown', capabilities=['detect'],
                scanned=attachment_scan_complete,
                inventoryLocation='pdfInventory.attachments', occurrenceCount=len(attachments.get('items', [])),
                note='Catalog-reachable structural holders are scanned for attachment declarations; payloads and external resources are not opened. Scan limits and unreadable holders remain explicit gaps.')
            attachment_domain = next(d for d in rows if d['id'] == 'attachments')
            if attachment_scan_complete and not attachments.get('items'):
                resolved('attachments', 'No attachment declarations in the bounded catalog-reachable holder scan; embedded payloads and unreachable objects are outside scope.', 'absent')
                attachment_domain['status'] = 'not_material'
                attachment_domain['inventoryBasis'] = 'reachable_structural_holders_no_findings'
            elif not attachments.get('items') and not attachments.get('gaps'):
                attachment_domain.update(completionRequired=False, inventoryBasis='catalog_scan_no_findings')
            attachment_limits = {'attachment_scan_node_limit', 'attachment_scan_depth_limit'}
            scan_limits = [gap for gap in attachments.get('gaps', []) if gap.get('reason') in attachment_limits]
            if scan_limits:
                attachment_domain['scanLimits'] = scan_limits
                if not attachments.get('items') and len(scan_limits) == len(attachments.get('gaps', [])):
                    attachment_domain.update(completionRequired=False, inventoryBasis='attachment_scan_limit_no_findings',
                        note='The bounded attachment scan reached its node/depth limit without finding an attachment declaration. Attachment presence remains unknown; this limit alone does not block completion and does not certify absence.')
            scan_detection_limits = [dict(pageNumber=page['pageNumber'], sourceLocation=page['sourceLocation'],
                                         note=page['scanDetectionLimit'])
                                     for page in inventory['pages'] if page.get('scanDetectionLimit')]
            if scan_detection_limits:
                appearance['scanDetectionLimits'] = scan_detection_limits
            reviews = location_map.get('pdfAppearanceReviews') or {}
            if not required_pages and inventory['scanComplete']:
                resolved('appearance', 'No independent raster image review obligations; page-scan classification is not visual verification.', 'absent')
                appearance['status'] = 'not_material'
            elif inventory['scanComplete'] and all(not page.get('reviewNeedsRefresh') and reviews.get(page['elementId'], {}).get('status') in ('reviewed', 'not_material') for page in required_pages):
                resolved('appearance', 'Explicit same-source whole-page decisions cover the required independent images.')
            suggestions = [{'pageNumber': page['pageNumber'], 'sourceLocation': page['sourceLocation'],
                            'deferred': reviews.get(page['elementId'], {}).get('status') == 'deferred',
                            'note': f"Page {page['pageNumber']}: vector drawing, not reviewed"}
                           for page in inventory['pages'] if page['vectorReviewSuggested']
                           and reviews.get(page['elementId'], {}).get('status') not in ('reviewed', 'not_material')]
            if suggestions:
                appearance.update(reviewSuggestions=suggestions[:20], reviewSuggestionCount=len(suggestions), reviewSuggestionsTruncated=len(suggestions) > 20)
            technical_reasons = {'inventory_resource_limit', 'inventory_worker_error', 'attachment_scan_time_limit'}
            if not inventory['scanComplete'] or any(g.get('reason') in technical_reasons for g in inventory['gaps']):
                rows.append(dict(id='pdf-inventory-incomplete', domain='appearance', status='pending', presence='unknown',
                    scanned=False, capabilities=['detect'], inventoryLocation='pdfInventory',
                    note='Technical PDF mapping is incomplete. Usable text remains available; an agent review cannot certify the missing structural scan.'))
            unsupported = [gap for gap in inventory.get('gaps', [])
                           if gap.get('reason') not in ('appearance_requires_visual_review', 'attachment_not_processed')
                           and gap.get('reason') not in attachment_limits | technical_reasons]
            if unsupported:
                rows.append(dict(id='pdf-uninterpreted-content', domain='appearance', status='pending', presence='unknown',
                    scanned=False, capabilities=['detect'], occurrenceCount=len(unsupported), inventoryLocation='pdfInventory.gaps',
                    note='Uninterpreted PDF content remains independent of page appearance: inspect annotations, failed resources or incomplete attachment trees and publish material contents before resolving this gap.'))
        count = location_map.get('pageCount')
        locations = {e.get('sourceLocation') for e in location_map.get('entries', [])}
        if type(count) is int and count > 0:
            missing = [number for number in range(1, count + 1) if f'page[{number}]' not in locations]
            if missing:
                row = next(d for d in rows if d['id'] == 'text')
                row.pop('basis', None)
                row.update(status='pending', scanned=False, missingPhysicalPages=missing,
                    note='No canonical text was published for these physical pages. Inspect them and use OCR or agent vision where needed; empty extraction does not prove an empty page.')
        if p.get('ocrReviewStatus') and p['ocrReviewStatus'] != 'complete':
            row = next(d for d in rows if d['id'] == 'text')
            row.pop('basis', None)
            row.update(status='unresolved' if p.get('ocrUnresolvedCount') else 'pending',
                pendingOcrPages=p.get('ocrReviewPendingCount', 0),
                note='Canonical OCR text is available independently of review. Mandatory transcription review or final review publication is still outstanding; valid text remains usable with these qualifications.')
    if fmt in ('pptx', 'notebook'):
        items = [i for a in location_map.get('visualAssets', []) for i in a['occurrences']]
        if all(i.get('review', {}).get('status') in ('reviewed', 'not_material') for i in items):
            resolved('visuals', 'Versioned visual inventory and occurrence review.', 'present' if items else 'absent')
    if location_map.get('outputTruncations'):
        next(d for d in rows if d['id'] == 'text').update(status='unresolved',
            note='Stored outputs were truncated; expand extraction or explicitly review their scope.', truncations=location_map['outputTruncations'])
    if location_map.get('extractionWarnings'):
        rows.append(dict(id='extractor-warnings', domain=rows[0]['domain'], status='unresolved', presence='unknown',
                         scanned=False, capabilities=[], note='; '.join(location_map['extractionWarnings'])[:4000]))
    if fmt == 'excel' and original.suffix.lower() == '.xlsx':
        try:
            with zipfile.ZipFile(original) as z:
                names = z.namelist()
                workbook = ET.fromstring(z.read('xl/workbook.xml'))
                sheets = [dict(e.attrib) for e in workbook.iter() if e.tag.endswith('}sheet')]
                details = []
                for name in names:
                    if name.startswith('xl/worksheets/') and name.endswith('.xml'):
                        tree = ET.fromstring(z.read(name))
                        cells = [e for e in tree.iter() if e.tag.endswith('}c')]
                        formula_cells = [e for e in cells if any(x.tag.endswith('}f') for x in e)]
                        details.append({'part': name, 'cells': len(cells), 'formulas': len(formula_cells),
                                        'firstCell': cells[0].get('r') if cells else None,
                                        'lastCell': cells[-1].get('r') if cells else None,
                                        'cachedFormulaResults': sum(any(x.tag.endswith('}v') and x.text is not None for x in e) for e in formula_cells)})
                resolved('cells', 'All worksheet rows including hidden sheets extracted. Formulas are expressions, not calculated results; cached values are not extracted.')
                next(d for d in rows if d['id'] == 'cells')['inventory'] = {'sheets': sheets, 'worksheets': details}
                objects = [n for n in names if re.match(r'xl/(charts|chartsheets|drawings|media|embeddings|comments|threadedComments)/?', n)]
                if not objects: resolved('objects', 'OOXML package inventory contains no chart, drawing, image, comment or embedded-object parts.', 'absent')
                else:
                    next(d for d in rows if d['id'] == 'objects').update(scanned=True, presence='present', capabilities=['detect'], parts=objects)
                    for part in objects:
                        rows.append(dict(id='part:' + part, domain='objects', sourceLocation=part, scanned=True,
                                         presence='present', status='pending', capabilities=['detect'],
                                         note='Detected OOXML object part; content not covered by cell extraction.'))
                external = [n for n in names if n.startswith('xl/externalLinks/')]
                for name in names:
                    if name.endswith('.rels'):
                        for rel in ET.fromstring(z.read(name)):
                            if rel.get('TargetMode') == 'External': external.append(name + ':' + str(rel.get('Target')))
                if not external: resolved('external-content', 'All package relationships checked; no external targets.', 'absent')
                else: next(d for d in rows if d['id'] == 'external-content').update(scanned=True, presence='present', capabilities=['detect'], parts=external)
                # Preserve every part: future extensions and failed interpretations must not disappear.
                next(d for d in rows if d['id'] == 'structure').update(scanned=True, presence='present', capabilities=['detect'], parts=names,
                    note='Package parts enumerated; validate unsupported relationships, extensions and workbook features with an available spreadsheet tool.')
                next(d for d in rows if d['id'] == 'presentation')['note'] = 'Formatting, units, filters, merged cells, legends and cached formula values need semantic review; no macros, links or formulas executed.'
        except Exception as error:
            next(d for d in rows if d['id'] == 'structure').update(status='unresolved', note='OOXML inventory failed: ' + str(error)[:1000])
    elif fmt == 'excel':
        next(d for d in rows if d['id'] == 'structure')['note'] = 'Legacy XLS: no reliable structural scan; OOXML capabilities do not apply.'
    if fmt == 'rtf':
        inventory = location_map.get('rtfInventory') or {}
        destinations = inventory.get('destinations', [])
        rows.extend(inventory.get('images', []))
        text_row = next(d for d in rows if d['id'] == 'text')
        text_row['inventoryLocation'] = 'rtfInventory'
        # No absence claim from a text parser: objects and uninterpreted groups
        # must be inspected, even when every known text fixture is preserved.
        detected = sorted(set(d['destination'] for d in destinations if d['destination'] in ('pict', 'object', 'binary')))
        if detected:
            next(d for d in rows if d['id'] == 'objects').update(scanned=True, presence='present', capabilities=['detect'],
                note='RTF embedded content requires review: ' + ', '.join(detected), inventoryLocation='rtfInventory.destinations')
    return dict(schemaVersion=1, adapter=coverage_adapter(fmt), sourceSha256=record['sourceSha256'],
                canonicalTextSha256=p['canonicalTextSha256'], locationMapSha256=p.get('locationMapSha256'),
                scope={'kind': 'whole', 'context': 'Approved local source processing', 'description': 'Full source; pending domains remain unresolved'},
                tool={'name': 'EditorLM local extractor', 'version': '1'}, domains=rows)
