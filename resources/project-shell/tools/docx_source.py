"""DOCX inventory under development; not a source-completion assertion.

Addresses retain physical OOXML identity, including empty paragraphs. No render
page is inferred and no external relationship is followed.
"""
from visual_source_contract import DOCX_INVENTORY_VERSION
import hashlib
import json
import posixpath
import re
import zipfile
from lxml import etree as XML

NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
      "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
      "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
      "v": "urn:schemas-microsoft-com:vml"}
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
def tag(prefix, name): return "{" + NS[prefix] + "}" + name
def digest(value): return hashlib.sha256(value).hexdigest()

# Word stores these visible/text characters as elements rather than w:t text.
RUN_CHARACTERS = {tag('w', name): value for name, value in {
    'tab': '\t', 'br': '\n', 'cr': '\n',
    'noBreakHyphen': '\u2011', 'softHyphen': '\u00ad',
}.items()}
FIELD_CONTENT = {tag('w', name) for name in ('t', 'drawing', 'pict', 'object', 'sym', 'altChunk',
    'footnoteReference', 'endnoteReference', 'commentReference')} | set(RUN_CHARACTERS)
OLD_REVISION_PROPERTIES = {tag('w', name) for name in ('rPrChange', 'pPrChange', 'sectPrChange',
    'tblPrChange', 'trPrChange', 'tcPrChange', 'tblGridChange', 'tblPrExChange', 'numberingChange')}
HANDLED_RUN_CHILDREN = {tag('w', name) for name in (
    'rPr', 't', 'drawing', 'pict', 'object', 'instrText', 'fldChar', 'sym',
    'footnoteReference', 'endnoteReference', 'commentReference',
    # Reference markers contain no body text; their note content is read separately.
    'footnoteRef', 'endnoteRef', 'annotationRef', 'lastRenderedPageBreak',
)} | set(RUN_CHARACTERS)

# Property subtrees affect appearance/semantics beyond plain-text extraction.
# Record their roots for review rather than treating every property as parsed.
WORD_PROPERTY_ROOTS = {tag('w', name) for name in (
    'pPr', 'rPr', 'tblPr', 'tblPrEx', 'trPr', 'tcPr', 'sectPr', 'tblGrid',
    'sdtPr', 'sdtEndPr', 'customXmlPr',
)}
WORD_CONTENT_NODES = HANDLED_RUN_CHILDREN | WORD_PROPERTY_ROOTS | {tag('w', name) for name in (
    'document', 'body', 'hdr', 'ftr', 'footnote', 'endnote',
    'p', 'r', 'tbl', 'tr', 'tc', 'txbxContent', 'hyperlink',
    'fldChar', 'fldSimple', 'ins', 'moveTo', 'del', 'moveFrom',
    'bookmarkStart', 'bookmarkEnd', 'proofErr', 'permStart', 'permEnd',
    'commentRangeStart', 'commentRangeEnd', 'moveFromRangeStart', 'moveFromRangeEnd',
    'moveToRangeStart', 'moveToRangeEnd', 'altChunk',
)}


def embedded_image_review_eligible(node):
    """Only plain inline pictures can be judged without a layout derivative.

    Unrecognized effects/extensions, cropping, transforms and floating/grouped
    objects deliberately keep the Writer review route. Context still needs an
    explicit human/agent judgment; this flag is not review completion.
    """
    picture_ns = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
    allowed = {tag('w', 'drawing')}
    allowed.update(tag('wp', n) for n in ('inline', 'extent', 'effectExtent', 'docPr', 'cNvGraphicFramePr'))
    allowed.update(tag('a', n) for n in ('graphic', 'graphicData', 'graphicFrameLocks', 'picLocks',
        'blip', 'stretch', 'fillRect', 'xfrm', 'off', 'ext', 'prstGeom', 'avLst'))
    allowed.update('{' + picture_ns + '}' + n for n in ('pic', 'nvPicPr', 'cNvPr', 'cNvPicPr', 'blipFill', 'spPr'))
    nodes = [n for n in node.iter() if isinstance(n.tag, str)]
    if node.tag != tag('w', 'drawing') or len(node.findall(tag('wp', 'inline'))) != 1: return False
    for entry in nodes:
        if entry.tag not in allowed: return False
        if entry.tag == tag('a', 'xfrm') and any(k not in ('rot', 'flipH', 'flipV') or v not in ('0', 'false') for k, v in entry.attrib.items()): return False
        if entry.tag == tag('wp', 'effectExtent') and any(v != '0' for v in entry.attrib.values()): return False
        if entry.tag == tag('a', 'prstGeom') and entry.get('prst') != 'rect': return False
        if entry.tag == tag('a', 'fillRect') and any(v != '0' for v in entry.attrib.values()): return False
        if entry.tag == tag('a', 'off') and any(v != '0' for v in entry.attrib.values()): return False
        if XML.QName(entry).localname in ('docPr', 'cNvPr') and entry.get('hidden', '0') not in ('0', 'false'): return False
        if entry.tag == '{' + picture_ns + '}spPr' and entry.get('bwMode', 'auto') != 'auto': return False
    return True


def inventory_docx(source):
    before = source.read_bytes()
    result = {"inventoryVersion": DOCX_INVENTORY_VERSION, "sourceSha256": digest(before), "scanComplete": False,
              "targetView": "current-text-without-deletions", "parts": [], "paragraphs": [],
              "visuals": [], "gaps": [], "excluded": [], "alternateChoices": []}
    with zipfile.ZipFile(source) as package:
        names = package.namelist()
        if len(names) != len(set(names)) or len(names) > 10000 or sum(e.file_size for e in package.infolist()) > 128 * 1024 * 1024:
            raise ValueError("Invalid or oversized DOCX package inventory")
        if any(n.startswith("/") or "\\" in n or ".." in n.split("/") for n in names):
            raise ValueError("Unsafe DOCX part path")
        parser = XML.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
        cache, relationships_cache, story_references, visual_by_id = {}, {}, [], {}
        section_nodes = []
        def xml(part):
            if part not in cache:
                data = package.read(part)
                if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
                    raise ValueError("DOCX XML entity declarations are not supported")
                cache[part] = XML.fromstring(data, parser)
            return cache[part]
        def relationships(part):
            if part in relationships_cache: return relationships_cache[part]
            folder, name = posixpath.split(part)
            relfile = posixpath.join(folder, "_rels", name + ".rels")
            entries = {}
            if relfile in names:
                for entry in xml(relfile).findall(REL):
                    key, target = entry.get("Id"), entry.get("Target", "")
                    if not key or key in entries: raise ValueError("Duplicate or missing DOCX relationship identity")
                    external = entry.get("TargetMode") == "External"
                    if not external:
                        if "\\" in target: raise ValueError("Invalid DOCX relationship path")
                        target = posixpath.normpath(posixpath.join(folder, target)) if not target.startswith("/") else target[1:]
                        if target.startswith("../") or target not in names: raise ValueError("Missing DOCX relationship target")
                    entries[key] = {"target": target, "type": entry.get("Type", "").rsplit("/", 1)[-1], "external": external}
            relationships_cache[part] = entries
            return entries
        def address(part, path, story):
            identity = json.dumps([part, path, story], ensure_ascii=True, separators=(",", ":"))
            return {"sourcePart": part, "structuralPath": path, "story": story,
                    "elementId": "docx-" + digest(identity.encode())}
        def gap(reason, location): result["gaps"].append({**location, "reason": reason})
        def alternate_fallback(node):
            # Extraction and Writer must not select different views of an
            # ambiguous package. Apply this to text, labels and dependencies.
            fallbacks = node.findall(tag("mc", "Fallback"))
            if len(fallbacks) > 1:
                raise ValueError("Ambiguous DOCX AlternateContent fallback")
            return fallbacks[0] if fallbacks else None
        def active_descendants(node):
            # Dependency/image inventories must use the same view as text.
            # The main walk records exclusions and missing-fallback gaps once.
            if node.tag in (tag("w", "del"), tag("w", "moveFrom")) or node.tag in OLD_REVISION_PROPERTIES: return
            yield node
            children = list(node)
            if node.tag == tag("mc", "AlternateContent"):
                fallback = alternate_fallback(node)
                children = [] if fallback is None else [fallback]
            for child in children:
                if isinstance(child.tag, str): yield from active_descendants(child)
        def selected(node, location):
            if node.tag != tag("mc", "AlternateContent"): return list(node)
            # Only a VML fallback is understood here; do not claim a DrawingML
            # extension is supported merely because its prefix is declared.
            fallback = alternate_fallback(node)
            if fallback is None:
                gap("alternate_content_without_supported_fallback", location); return []
            result["alternateChoices"].append({**location, "selected": "Fallback"})
            return [fallback]
        def dependencies(part, node):
            found, kinds, visited = {}, {}, set()
            def include(target, kind):
                kinds.setdefault(target, set()).add(kind)
                if target in visited: return
                visited.add(target); found[target] = digest(package.read(target))
                for relation in relationships(target).values():
                    if relation["external"]: found["external:" + relation["target"]] = "unresolved"
                    else: include(relation["target"], relation["type"])
            for descendant in active_descendants(node):
                for key, value in descendant.attrib.items():
                    if key.startswith("{" + NS["r"] + "}"):
                        relation = relationships(part).get(value)
                        if relation is None: found["missing:" + value] = "unresolved"
                        elif relation["external"]: found["external:" + relation["target"]] = "unresolved"
                        else: include(relation["target"], relation["type"])
            return found, {key: sorted(values) for key, values in kinds.items()}
        def linked_labels(deps, kinds, location):
            labels = []
            for part, types in kinds.items():
                if not set(types) & {"chart", "diagramData", "diagramDrawing"}:
                    if set(types) - {"image", "theme", "chartStyle", "chartColorStyle", "diagramLayout", "diagramColors", "diagramQuickStyle"}:
                        gap("uninterpreted_visual_dependency", {**location, "dependencyPart": part, "relationshipTypes": types})
                    continue
                root = xml(part)
                def label_nodes(node):
                    if not isinstance(node.tag, str): return
                    node_location = {**address(part, root.getroottree().getpath(node), location['story']),
                                     'sourceLocation': location['sourceLocation'], 'visualParent': location['elementId']}
                    yield node
                    for child in selected(node, node_location):
                        yield from label_nodes(child)
                for node in label_nodes(root):
                    if node.tag in (tag("a", "t"), "{http://schemas.openxmlformats.org/drawingml/2006/chart}v") and node.text:
                        labels.append({**address(part, root.getroottree().getpath(node), location["story"] + "/visual[" + location["elementId"] + "]"),
                            "visualParent": location["elementId"], "text": node.text,
                            "sourceLocation": location["sourceLocation"] + "/label[" + str(len(labels) + 1) + "]",
                            "basis": "OOXML stored label/value; visual interpretation pending"})
                result["parts"].append({"sourcePart": part, "story": location["story"], "visualParent": location["elementId"], "status": "stored_visual_labels_extracted"})
            for part, value in deps.items():
                if value == "unresolved": gap("unavailable_visual_dependency", {**location, "dependencyPart": part})
            return labels
        def walk(part, node, path, story, visual_parent=None, paragraph=None, scope=None, field_state=None):
            location = address(part, path, story)
            if node.tag in OLD_REVISION_PROPERTIES:
                result['excluded'].append({**location, 'reason': 'previous_revision_properties'})
                gap('revision_render_view_requires_verification', location); return
            if node.tag in (tag("w", "del"), tag("w", "moveFrom")):
                result["excluded"].append({**location, "reason": "deleted_text_in_current_view"})
                gap("revision_render_view_requires_verification", location); return
            if scope is None:
                prefix = "" if story == "body" else "story[" + location["elementId"] + "]"
                scope = {"prefix": prefix, "counts": {}}
            logical_kinds = {tag("w", "p"): "paragraph", tag("w", "tbl"): "table",
                             tag("w", "tr"): "row", tag("w", "tc"): "cell",
                             tag("w", "drawing"): "visual", tag("w", "pict"): "visual",
                             tag("w", "txbxContent"): "textbox"}
            kind = logical_kinds.get(node.tag)
            if kind:
                counts = scope["counts"]
                counts[kind] = counts.get(kind, 0) + 1
                prefix = (scope["prefix"] + "/" if scope["prefix"] else "") + kind + "[" + str(counts[kind]) + "]"
                scope = {"prefix": prefix, "counts": {}}
            location["sourceLocation"] = scope["prefix"] or "document"
            # Complex fields can cross runs and paragraphs, but never stories.
            # Their nested cached results may form an instruction, not body text.
            if field_state is None or node.tag == tag('w', 'txbxContent'):
                field_state = {'stack': []}
            simple_depth = None
            if node.tag == tag('w', 'fldSimple'):
                simple_depth = len(field_state['stack'])
                field_state = {'stack': [*field_state['stack'], {'kind': 'simple', 'phase': 'result'}]}
            if node.tag == tag('w', 'fldChar'):
                stack = field_state['stack']; control = node.get(tag('w', 'fldCharType'))
                if control == 'begin': stack.append({'kind': 'complex', 'phase': 'instruction'})
                elif control == 'separate' and stack and stack[-1]['kind'] == 'complex' and stack[-1]['phase'] == 'instruction':
                    stack[-1]['phase'] = 'result'
                elif control == 'end' and stack and stack[-1]['kind'] == 'complex':
                    frame = stack.pop()
                    if frame['phase'] != 'result': gap('field_without_stored_result', location)
                else: gap('invalid_field_structure', location)
            if node.tag in FIELD_CONTENT and any(f['phase'] == 'instruction' for f in field_state['stack']):
                result['excluded'].append({**location, 'reason': 'field_instruction_content'})
                return
            namespace = XML.QName(node).namespace
            local_name = XML.QName(node).localname
            if namespace == NS['w'] and (local_name in ('cellDel', 'cellIns', 'cellMerge') or local_name.startswith('customXml') and 'Range' in local_name):
                gap('structural_revision_requires_verification', location)
            known_namespaces = {*NS.values(), 'http://schemas.openxmlformats.org/drawingml/2006/picture',
                                'http://schemas.openxmlformats.org/officeDocument/2006/math'}
            parent = node.getparent()
            if node.tag == tag('w', 'sectPr') and part == 'word/document.xml' and story == 'body':
                direct = parent is not None and (parent.tag == tag('w', 'body') or
                    parent.tag == tag('w', 'pPr') and parent.getparent() is not None and parent.getparent().tag == tag('w', 'p')
                    and parent.getparent().getparent() is not None and parent.getparent().getparent().tag == tag('w', 'body'))
                if direct: section_nodes.append((node, location))
                else: gap('section_properties_outside_current_body', location)
            if namespace not in known_namespaces and (parent is None or XML.QName(parent).namespace != namespace):
                gap('uninterpreted_component_namespace', {**location, 'namespace': namespace})
            if (namespace == NS['w'] and parent is not None and parent.tag == tag('w', 'r')
                    and node.tag not in HANDLED_RUN_CHILDREN):
                # A known namespace does not make an unknown run component safe
                # to discard. Keep readable descendants, but expose the gap.
                gap('uninterpreted_run_component:' + XML.QName(node).localname, location)
            in_properties = any(ancestor.tag in WORD_PROPERTY_ROOTS for ancestor in node.iterancestors())
            if node.tag in WORD_PROPERTY_ROOTS and not in_properties:
                # Ordinary formatting is not a missing-content obligation.
                for prop in node.iter():
                    if prop.tag in {tag('w', n) for n in ('strike', 'dstrike', 'vanish', 'webHidden', 'specVanish')} and prop.get(tag('w', 'val'), 'true') not in ('0', 'false', 'off'):
                        gap('semantic_formatting_requires_review:' + XML.QName(prop).localname, location)
            elif (namespace == NS['w'] and not in_properties and node.tag not in WORD_CONTENT_NODES
                  and (parent is None or parent.tag != tag('w', 'r'))):
                gap('uninterpreted_word_component:' + local_name, location)
            if node.tag in (tag("w", "ins"), tag("w", "moveTo")):
                gap("revision_render_view_requires_verification", location)
            if node.tag in tuple(tag("w", name) for name in ("headerReference", "footerReference", "footnoteReference", "endnoteReference", "commentReference")):
                story_references.append({**location, "kind": XML.QName(node).localname,
                    "relationshipId": node.get(tag("r", "id")), "noteId": node.get(tag("w", "id"))})
            if node.tag == tag("w", "p"):
                paragraph = {**location, "text": "", "visualParent": visual_parent}
                style = node.find("./" + tag("w", "pPr") + "/" + tag("w", "pStyle"))
                paragraph["styleId"] = style.get(tag("w", "val")) if style is not None else None
                result["paragraphs"].append(paragraph)
            if node.tag == tag("a", "t") and visual_parent is not None:
                visual = visual_by_id[visual_parent]
                visual["labels"].append({**location, "text": node.text or "", "visualParent": visual_parent,
                    "sourceLocation": visual["sourceLocation"] + "/label[" + str(len(visual["labels"]) + 1) + "]",
                    "basis": "OOXML stored shape label; visual interpretation pending"})
            elif node.tag in (tag("w", "t"), tag("a", "t")) and paragraph is not None:
                paragraph["text"] += node.text or ""
            elif node.tag in RUN_CHARACTERS and paragraph is not None:
                paragraph["text"] += RUN_CHARACTERS[node.tag]
            if node.tag in (tag("w", "drawing"), tag("w", "pict")):
                deps, kinds = dependencies(part, node)
                occurrence = {**location, "parentElementId": visual_parent,
                    "candidateSha256": digest(XML.tostring(node) + json.dumps([deps, kinds], sort_keys=True).encode()),
                    "dependencies": deps, "dependencyTypes": kinds, "mappingStatus": "unresolved", "images": [],
                    "labels": linked_labels(deps, kinds, location)}
                occurrence['metadata'] = []
                occurrence['geometry'] = []
                for entry in active_descendants(node):
                    local = XML.QName(entry).localname
                    if local in ('docPr', 'cNvPr'):
                        occurrence['metadata'].append({'tag': entry.tag, 'attributes': dict(entry.attrib),
                            'basis': 'Source alternative text/title metadata, not verified visual content'})
                    if entry.tag in (tag('a', 'srcRect'), tag('a', 'xfrm'), tag('wp', 'anchor'), tag('wp', 'inline')):
                        occurrence['geometry'].append({'tag': entry.tag, 'attributes': dict(entry.attrib),
                            'positionXml': [XML.tostring(child).decode() for child in entry if XML.QName(child).localname in ('positionH', 'positionV', 'simplePos', 'extent', 'off', 'ext')]})
                    if entry.tag in (tag("a", "blip"), tag("v", "imagedata")):
                        key = entry.get(tag("r", "embed")) or entry.get(tag("r", "id")) or entry.get(tag("r", "link"))
                        relation = relationships(part).get(key)
                        if relation and not relation["external"]:
                            occurrence["images"].append({"relationshipId": key, "sourcePart": relation["target"], "sha256": digest(package.read(relation["target"]))})
                        else: gap("unavailable_image_relationship", location)
                result["visuals"].append(occurrence); visual_parent = location["elementId"]
                active_nodes = list(active_descendants(node))
                graphics = [e for e in active_nodes if e.tag == tag('a', 'graphicData')]
                occurrence['imageOnly'] = (len(occurrence['images']) == 1 and
                    ((node.tag == tag('w', 'drawing') and len(graphics) == 1
                      and graphics[0].get('uri') == 'http://schemas.openxmlformats.org/drawingml/2006/picture')
                     or (node.tag == tag('w', 'pict') and not any(e.tag in (tag('v', 'group'), tag('w', 'txbxContent')) for e in active_nodes))))
                occurrence['embeddedImageReviewEligible'] = (occurrence['imageOnly']
                    and embedded_image_review_eligible(node)
                    and all(k == occurrence['images'][0]['sourcePart'] for k in deps))
                visual_by_id[visual_parent] = occurrence
            if node.tag in tuple(tag("w", name) for name in ("object", "altChunk", "sym")) or node.tag.startswith("{http://schemas.openxmlformats.org/officeDocument/2006/math}"):
                gap("unsupported_semantic_component:" + XML.QName(node).localname, location)
            if node.tag in (tag('w', 'instrText'), tag('w', 'fldSimple')):
                instruction = node.text if node.tag == tag('w', 'instrText') else node.get(tag('w', 'instr'), '')
                if not re.fullmatch(r'\s*(PAGE|NUMPAGES|SECTIONPAGES|FILENAME)(?:\s+\\p)?(?:\s+\\\*\s+[A-Za-z]+)*\s*', instruction or '', re.I):
                    gap('field_result_requires_review', location)
            if node.tag == tag("w", "tc"):
                # Preserve merge/grid metadata even when a cell contains no text.
                properties = node.find(tag("w", "tcPr"))
                result.setdefault("tableCells", []).append({**location,
                    "propertiesXml": XML.tostring(properties).decode() if properties is not None else None})
            counts = {}
            for child in selected(node, location):
                if not isinstance(child.tag, str): continue
                qualified = XML.QName(child)
                local = qualified.localname if qualified.namespace in NS.values() else child.tag
                counts[local] = counts.get(local, 0) + 1
                walk(part, child, path + "/" + local + "[" + str(counts[local]) + "]", story, visual_parent, paragraph, scope, field_state)
            if node.tag == tag('w', 'txbxContent') and field_state['stack']:
                gap('invalid_field_structure', location)
            if simple_depth is not None and (len(field_state['stack']) != simple_depth + 1 or field_state['stack'][-1]['kind'] != 'simple'):
                gap('invalid_field_structure', location)
        def section_stories(rels):
            def enabled(node):
                return node is not None and node.get(tag('w', 'val'), 'true') not in ('0', 'false', 'off')
            settings = [r for r in rels.values() if r['type'] == 'settings' and not r['external']]
            even = enabled(xml(settings[0]['target']).find(tag('w', 'evenAndOddHeaders'))) if len(settings) == 1 else False
            if len(settings) > 1: gap('ambiguous_document_settings', {'sourcePart': 'word/document.xml'})
            effective = {}
            result['sections'] = []
            for index, (node, location) in enumerate(section_nodes, 1):
                first = enabled(node.find(tag('w', 'titlePg')))
                section = {**location, 'index': index, 'differentFirstPage': first, 'evenAndOddHeaders': even,
                    'pageSize': dict(node.find(tag('w', 'pgSz')).attrib) if node.find(tag('w', 'pgSz')) is not None else None,
                    'variants': [], 'mappingStatus': 'unresolved'}
                result['sections'].append(section)
                for kind in ('header', 'footer'):
                    references = node.findall(tag('w', kind + 'Reference'))
                    for reference in references:
                        if reference.get(tag('w', 'type')) not in ('default', 'first', 'even'):
                            gap('invalid_header_footer_variant', location)
                    for variant in ('default', 'first', 'even'):
                        declared = [r for r in references if r.get(tag('w', 'type')) == variant]
                        inherited = not declared
                        if declared:
                            relation = rels.get(declared[0].get(tag('r', 'id'))) if len(declared) == 1 else None
                            if not relation or relation['external'] or relation['type'] != kind:
                                gap('invalid_story_relationship', {**location, 'variant': variant, 'kind': kind})
                                effective[(kind, variant)] = None
                            else: effective[(kind, variant)] = relation['target']
                        target = effective.get((kind, variant))
                        eligible = variant == 'default' or variant == 'first' and first or variant == 'even' and even
                        context = 'body/section[' + str(index) + ']/' + kind + '[' + variant + ']'
                        section['variants'].append({'kind': kind, 'type': variant, 'sourcePart': target,
                            'inherited': inherited and target is not None, 'eligible': eligible,
                            'story': context, 'displayCondition': ('first page' if variant == 'first' else
                                'even pages' if variant == 'even' else 'default pages') + ('; first page uses its own variant' if first and variant != 'first' else ''),
                            'pageMapping': 'requires rendered inspection; eligibility does not prove a physical occurrence'})
                        if target and eligible:
                            story(target, context, ancestry=('word/document.xml',))
                        elif target:
                            result['excluded'].append({'sourcePart': target, 'story': context,
                                'reason': 'inactive_header_footer_variant'})

        def story(part, context, subtree=None, ancestry=(), root_path=None):
            if part in ancestry or len(ancestry) >= 32:
                raise ValueError("Cyclic or excessive DOCX story relationships")
            result["parts"].append({"sourcePart": part, "story": context, "status": "scanned"})
            root = xml(part) if subtree is None else subtree
            start = len(story_references)
            field_state = {'stack': []}
            walk(part, root, root_path or XML.QName(root).localname + "[1]", context, field_state=field_state)
            if field_state['stack']: gap('invalid_field_structure', {'sourcePart': part, 'story': context})
            active = story_references[start:]
            rels = relationships(part)
            for key, relation in rels.items():
                if relation["external"]:
                    if relation["type"] != "hyperlink": gap("external_content_relationship", {"sourcePart": part, "relationshipId": key})
            if part == 'word/document.xml' and context == 'body': section_stories(rels)
            for reference in active:
                kind = reference["kind"]
                if kind in ("headerReference", "footerReference"):
                    if part == 'word/document.xml' and context == 'body': continue
                    relation = rels.get(reference["relationshipId"])
                    if not relation or relation["external"] or relation["type"] != kind.removesuffix("Reference"):
                        gap("invalid_story_relationship", reference); continue
                    story(relation["target"], context + "/reference[" + reference["elementId"] + "]",
                          ancestry=(*ancestry, part))
                    continue
                singular = kind.removesuffix("Reference")
                matches = [r for r in rels.values() if r["type"] == singular + "s" and not r["external"]]
                if len(matches) != 1:
                    gap("missing_or_ambiguous_note_relationship", reference); continue
                relation = matches[0]
                target = relation["target"]
                notes = xml(target).findall(tag("w", singular))
                found = [(i, note) for i, note in enumerate(notes, 1) if note.get(tag("w", "id")) == reference["noteId"]]
                if len(found) != 1:
                    gap("missing_or_duplicate_note_id", reference); continue
                index, note = found[0]
                context_id = context + "/" + singular + "[" + str(reference["noteId"]) + "]/reference[" + reference["elementId"] + "]"
                if singular == "comment":
                    result["excluded"].append({"sourcePart": target, "story": context_id, "reason": "comment_not_in_current_document_view"})
                    gap("comments_render_view_requires_verification", reference)
                elif note.get(tag("w", "type")) not in (None, "normal"):
                    gap("reference_to_non_content_note", reference)
                else:
                    story(target, context_id, note, (*ancestry, part), singular + "s[1]/" + singular + "[" + str(index) + "]")
            for relation in rels.values():
                if not relation["external"] and relation["type"] in ("footnotes", "endnotes", "comments"):
                    singular = relation["type"][:-1]
                    referenced = {r["noteId"] for r in active if r["kind"] == singular + "Reference"}
                    for note in xml(relation["target"]).findall(tag("w", singular)):
                        note_id = note.get(tag("w", "id"))
                        if note_id not in referenced:
                            result["excluded"].append({"sourcePart": relation["target"], "story": context,
                                "noteId": note_id, "reason": "note_not_referenced_in_selected_view"})
        if "word/document.xml" not in names: raise ValueError("DOCX main document part missing")
        story("word/document.xml", "body")
        scanned = {p['sourcePart'] for p in result['parts']}
        dependencies_seen = {p for visual in result['visuals'] for p in visual['dependencies'] if p in names}
        excluded_parts = {p['sourcePart'] for p in result['excluded'] if 'sourcePart' in p}
        support = {'word/styles.xml', 'word/stylesWithEffects.xml', 'word/settings.xml',
                   'word/webSettings.xml', 'word/fontTable.xml', 'word/numbering.xml'}
        # Inherited semantic formatting needs the same guard as direct formatting.
        for part in sorted(support & set(names)):
            for prop in xml(part).iter():
                if prop.tag in {tag('w', n) for n in ('strike', 'dstrike', 'vanish', 'webHidden', 'specVanish')} and prop.get(tag('w', 'val'), 'true') not in ('0', 'false', 'off'):
                    gap('semantic_formatting_requires_review:' + XML.QName(prop).localname, {'sourcePart': part})
        result['packageParts'] = []
        for member in package.infolist():
            part = member.filename
            if member.is_dir(): continue
            if part in scanned: status = 'scanned_story_or_visual_labels'
            elif part in dependencies_seen: status = 'visual_dependency'
            elif part in excluded_parts: status = 'excluded_from_selected_view'
            elif part == '[Content_Types].xml' or part.endswith('.rels'): status = 'package_relationship_metadata'
            elif part.startswith('customXml/') and part.endswith('.xml') and XML.QName(xml(part)).namespace in (
                    'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
                    'http://schemas.openxmlformats.org/officeDocument/2006/customXml'):
                # Bibliography stores and item properties are package metadata.
                # Bound content controls remain explicit unsupported components.
                status = 'document_metadata_not_body_evidence'
            elif part in support or part.startswith('word/theme/'): status = 'presentation_support_requires_review'
            elif part.startswith('docProps/'): status = 'document_metadata_not_body_evidence'
            elif part.startswith('word/media/'): status = 'media_without_selected_occurrence'
            else:
                status = 'uninterpreted_part'
                gap('uninterpreted_package_part', {'sourcePart': part})
            result['packageParts'].append({'sourcePart': part, 'status': status,
                                          'sizeBytes': member.file_size, 'sha256': digest(package.read(part))})
        result["scanComplete"] = True
    if source.read_bytes() != before: raise ValueError("DOCX changed during inventory")
    return result
