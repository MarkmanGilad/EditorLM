"""Read-only OOXML visual inventory; no formula evaluation or external reads."""
import hashlib
from io import BytesIO
import json
import posixpath
import zipfile
from lxml import etree as XML

NS = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'd': 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing',
      'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
      'c': 'http://schemas.openxmlformats.org/drawingml/2006/chart'}
REL = '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship'


def sha(data): return hashlib.sha256(data).hexdigest()


def plain_embedded_image(anchor, picture):
    """Raw bytes can represent this image, not its sheet layout or neighbours.

    Accept only the exact plain-image subset we can inspect structurally.
    Unknown effects, clipping, transforms and extension markup need rendering.
    """
    def tags(node): return [child.tag for child in node]
    def d(name): return '{' + NS['d'] + '}' + name
    def a(name): return '{' + NS['a'] + '}' + name
    if (anchor.tag != d('oneCellAnchor') or anchor.attrib
            or tags(anchor) != [d('from'), d('ext'), d('pic'), d('clientData')]
            or picture is not anchor[2] or picture.attrib
            or tags(picture) != [d('nvPicPr'), d('blipFill'), d('spPr')]): return False
    origin, extent, _, client = anchor
    if (origin.attrib or tags(origin) != [d('col'), d('colOff'), d('row'), d('rowOff')]
            or any(child.attrib or len(child) for child in origin)
            or client.attrib or len(client)
            or set(extent.attrib) != {'cx', 'cy'} or len(extent)): return False
    try:
        if any(int(extent.get(k)) <= 0 for k in ('cx', 'cy')): return False
        if any(int(origin.find(d(k)).text) < 0 for k in ('colOff', 'rowOff')): return False
    except (TypeError, ValueError): return False
    nonvisual, fill, shape = picture
    if (nonvisual.attrib or tags(nonvisual) != [d('cNvPr'), d('cNvPicPr')]
            or len(nonvisual[0]) or set(nonvisual[0].attrib) - {'id', 'name', 'descr', 'title'}
            or len(nonvisual[1]) or nonvisual[1].attrib
            or fill.attrib or tags(fill) != [a('blip'), a('stretch')]
            or shape.attrib or tags(shape) != [a('prstGeom')]): return False
    blip, stretch = fill
    geometry = shape[0]
    return (set(blip.attrib) <= {'{' + NS['r'] + '}embed', 'cstate'}
            and bool(blip.get('{' + NS['r'] + '}embed')) and not len(blip)
            and not stretch.attrib and tags(stretch) == [a('fillRect')]
            and not stretch[0].attrib and not len(stretch[0])
            and dict(geometry.attrib) == {'prst': 'rect'} and not len(geometry))


def inventory_xlsx(source):
    original = source.read_bytes()
    result = {'inventoryVersion': 1, 'sourceSha256': sha(original), 'scanComplete': False,
              'sheets': [], 'visuals': [], 'gaps': [], 'externalRelationships': [], 'packageParts': [], 'alternateChoices': []}
    with zipfile.ZipFile(BytesIO(original)) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or len(names) > 10000 or sum(i.file_size for i in archive.infolist()) > 128 * 1024 * 1024:
            raise ValueError('Invalid or oversized XLSX package')
        if any(n.startswith('/') or '\\' in n or '..' in n.split('/') for n in names):
            raise ValueError('Unsafe XLSX part path')
        data = {n: archive.read(n) for n in names}
        hashes = {n: sha(value) for n, value in data.items()}
        parser = XML.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
        trees, relationships = {}, {}
        def xml(part):
            if part not in trees:
                value = data[part]
                if b'<!DOCTYPE' in value.upper() or b'<!ENTITY' in value.upper():
                    raise ValueError('XLSX XML entity declarations are not supported')
                trees[part] = XML.fromstring(value, parser)
            return trees[part]
        def rels(part):
            if part in relationships: return relationships[part]
            folder, name = posixpath.split(part)
            relfile = posixpath.join(folder, '_rels', name + '.rels')
            found = {}
            if relfile in data:
                for entry in xml(relfile).findall(REL):
                    identity, target = entry.get('Id'), entry.get('Target', '')
                    if not identity or identity in found or not target:
                        raise ValueError('Invalid XLSX relationship identity')
                    external = entry.get('TargetMode') == 'External'
                    if not external:
                        if '\\' in target: raise ValueError('Unsafe XLSX relationship path')
                        target = posixpath.normpath(target[1:] if target.startswith('/') else posixpath.join(folder, target))
                        if target.startswith('../') or target not in data: raise ValueError('Missing XLSX relationship target')
                    found[identity] = {'target': target, 'type': entry.get('Type', '').rsplit('/', 1)[-1], 'external': external}
                    if external:
                        result['externalRelationships'].append({'sourcePart': part, 'relationshipId': identity, **found[identity]})
            relationships[part] = found
            return found
        def gap(reason, **location): result['gaps'].append({'reason': reason, **location})
        alternate_cache = {}
        def children(node, part):
            for child in node:
                if not isinstance(child.tag, str): continue
                if child.tag == '{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent':
                    key = (part, child.getroottree().getpath(child))
                    if key not in alternate_cache:
                        fallbacks = child.findall('{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback')
                        if len(fallbacks) > 1: raise ValueError('Ambiguous XLSX AlternateContent fallback')
                        alternate_cache[key] = fallbacks[0] if fallbacks else None
                        if fallbacks:
                            result['alternateChoices'].append({'sourcePart': part, 'structuralPath': key[1], 'selected': 'Fallback'})
                        else: gap('alternate_content_without_supported_fallback', sourcePart=part, structuralPath=key[1])
                    fallback = alternate_cache[key]
                    if fallback is not None: yield from children(fallback, part)
                else: yield child
        def active(node, part):
            yield node
            for child in children(node, part): yield from active(child, part)
        def cell(marker):
            try:
                col = int(marker.find('d:col', NS).text); row = int(marker.find('d:row', NS).text)
                if not 0 <= col < 16384 or not 0 <= row < 1048576: return None
            except (AttributeError, TypeError, ValueError): return None
            label, col = '', col + 1
            while col:
                col, remainder = divmod(col - 1, 26); label = chr(65 + remainder) + label
            return label + str(row + 1)
        # Enumerate relationships throughout the package, including hidden or
        # unreferenced content; no relationship target is opened outside ZIP.
        for part in names:
            if part.endswith('.rels') and '/_rels/' in part:
                folder, name = part.rsplit('/_rels/', 1)
                rels(posixpath.join(folder, name[:-5]))
        workbook = xml('xl/workbook.xml')
        if workbook.tag != '{' + NS['s'] + '}workbook': raise ValueError('Unsupported XLSX workbook namespace')
        book_rels = rels('xl/workbook.xml')
        used = set()
        for ordinal, sheet in enumerate(workbook.findall('s:sheets/s:sheet', NS), 1):
            link = book_rels.get(sheet.get('{' + NS['r'] + '}id'))
            item = {'sheetIndex': ordinal, 'sheetName': sheet.get('name', ''), 'sheetState': sheet.get('state', 'visible')}
            result['sheets'].append(item)
            if not link or link['external'] or link['type'] != 'worksheet':
                gap('unsupported_sheet_relationship', **item); continue
            part = link['target']; item['sourcePart'] = part; used.add(part)
            root = xml(part)
            for drawing_index, reference in enumerate((n for n in children(root, part) if n.tag == '{' + NS['s'] + '}drawing'), 1):
                rid = reference.get('{' + NS['r'] + '}id')
                relation = rels(part).get(rid)
                if not relation or relation['external'] or relation['type'] != 'drawing':
                    gap('unavailable_drawing_relationship', **item, relationshipId=rid); continue
                drawing_part = relation['target']; used.add(drawing_part)
                drawing = xml(drawing_part)
                for anchor_index, anchor in enumerate(children(drawing, drawing_part), 1):
                    if not isinstance(anchor.tag, str): continue
                    anchor_kind = XML.QName(anchor).localname
                    location = {**item, 'drawingPart': drawing_part, 'drawingRelationshipId': rid,
                                'structuralPath': f'drawing[{drawing_index}]/anchor[{anchor_index}]'}
                    coordinate = cell(anchor.find('d:from', NS)) if anchor_kind in ('oneCellAnchor', 'twoCellAnchor') else None
                    location.update(cell=coordinate, sourceLocation=f"{item['sheetName']}!{coordinate}" if coordinate else f"sheet[{ordinal}]",
                                    locationStatus='cell-anchor' if coordinate else 'uncertain')
                    if coordinate is None: gap('visual_anchor_location_uncertain', **location)
                    objects = [n for n in children(anchor, drawing_part) if n.tag != '{' + NS['d'] + '}clientData'
                               and XML.QName(n).localname not in ('from', 'to', 'pos', 'ext')]
                    if not objects: gap('empty_or_unsupported_visual_anchor', **location)
                    for object_index, node in enumerate(objects, 1):
                        current = {**location, 'structuralPath': location['structuralPath'] + f'/object[{object_index}]'}
                        current['elementId'] = 'xlsx-' + sha(json.dumps([part, drawing_part, rid, current['structuralPath']], separators=(',', ':')).encode())
                        dependencies = {part: hashes[part], drawing_part: hashes[drawing_part]}
                        images, charts = [], []
                        def include(target):
                            if target in dependencies: return
                            dependencies[target] = hashes[target]
                            for child in rels(target).values():
                                if child['external']: gap('external_visual_dependency', **current, target=child['target'])
                                else: include(child['target'])
                        for descendant in active(node, drawing_part):
                            if not isinstance(descendant.tag, str): continue
                            for key, value in descendant.attrib.items():
                                if not key.startswith('{' + NS['r'] + '}'): continue
                                dep = rels(drawing_part).get(value)
                                if not dep or dep['external']:
                                    gap('unavailable_visual_relationship', **current, relationshipId=value); continue
                                include(dep['target']); used.add(dep['target'])
                                if descendant.tag == '{' + NS['a'] + '}blip' and dep['type'] == 'image': images.append(dep['target'])
                                if descendant.tag == '{' + NS['c'] + '}chart' and dep['type'] == 'chart': charts.append(dep['target'])
                        if charts:
                            # Conservative dependencies cover formula/range data
                            # without implementing Excel reference evaluation.
                            for name in names:
                                if name.startswith('xl/worksheets/') or name in ('xl/workbook.xml', 'xl/styles.xml', 'xl/sharedStrings.xml'):
                                    dependencies[name] = hashes[name]
                        # A chart nested in a group is not the whole grouped
                        # object. Never approve unhandled sibling shapes merely
                        # because a supported relationship exists below them.
                        kind = ('chart' if len(charts) == 1 and not images and node.tag == '{' + NS['d'] + '}graphicFrame'
                                else 'image' if len(images) == 1 and not charts and node.tag == '{' + NS['d'] + '}pic'
                                else 'unsupported')
                        if kind == 'unsupported': gap('unsupported_drawing_object', **current)
                        labels = []
                        for label_part, label_root in [(drawing_part, node), *[(chart, xml(chart)) for chart in charts]]:
                            for label in active(label_root, label_part):
                                if label.tag in ('{' + NS['a'] + '}t', '{' + NS['c'] + '}v') and label.text:
                                    labels.append({'sourcePart': label_part, 'structuralPath': label.getroottree().getpath(label),
                                                   'text': label.text, 'visualParent': current['elementId'],
                                                   'basis': 'OOXML stored label/value; visual interpretation pending'})
                        current.update(kind=kind, images=images, charts=charts, dependencies=dependencies,
                                       anchorXml=XML.tostring(anchor).decode(), labels=labels, mappingStatus='unresolved')
                        current['embeddedImageReviewEligible'] = bool(kind == 'image' and len(images) == 1
                            and coordinate and plain_embedded_image(anchor, node)
                            and not any(g.get('elementId') == current['elementId'] for g in result['gaps']))
                        current['candidateSha256'] = sha(XML.tostring(node) + json.dumps(dependencies, sort_keys=True).encode())
                        result['visuals'].append(current)
        for name in names:
            status = 'referenced_visual_or_sheet' if name in used else 'enumerated_not_interpreted'
            if name.startswith('xl/media/') and name not in used: status = 'media_without_occurrence'
            result['packageParts'].append({'sourcePart': name, 'sha256': hashes[name], 'sizeBytes': len(data[name]), 'status': status})
        result['scanComplete'] = True
    if source.read_bytes() != original: raise ValueError('XLSX changed during inventory')
    return result
