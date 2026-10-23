"""Local OOXML extraction with slide/part/shape provenance; never execute content."""
import posixpath
import hashlib
import xml.etree.ElementTree as ET
import zipfile
import re
from urllib.parse import unquote
from office_renderer import PRESENTATION_MEDIA_TYPES

from visual_source_contract import VisualAssets, SCHEMA_VERSION, valid_visual_map

NS = {"p": "http://schemas.openxmlformats.org/presentationml/2006/main",
      "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"


def extract_pptx(path):
    assets, entries, lines, slides = VisualAssets(), [], [], []
    media_coverage = []
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or len(names) > 100000 or sum(i.file_size for i in archive.infolist()) > 512000000:
            raise ValueError("Presentation exceeds local extraction resources or contains duplicate parts.")

        def xml(part):
            data = archive.read(part)
            declaration = data.replace(b"\0", b"").upper()
            if b"<!DOCTYPE" in declaration or b"<!ENTITY" in declaration:
                raise ValueError("Active XML declarations are not supported.")
            return ET.fromstring(data)

        def relationships(part):
            folder, name = posixpath.split(part)
            relpart = f"{folder}/_rels/{name}.rels"
            if relpart not in names:
                return {}
            result = {}
            for relation in xml(relpart).findall(REL):
                key, target = relation.get("Id"), relation.get("Target", "")
                if not key or key in result:
                    raise ValueError("Invalid presentation relationship identity.")
                kind = relation.get("Type", "").rsplit("/", 1)[-1]
                media_relation = relation.get('Type') in PRESENTATION_MEDIA_TYPES
                external = relation.get("TargetMode", '').lower() == "external" or bool(re.match(r'^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|\\)', target))
                if not external:
                    if "\\" in target:
                        raise ValueError("Invalid presentation part path.")
                    target = unquote(target)
                    target = posixpath.normpath(posixpath.join(folder, target)) if not target.startswith("/") else target[1:]
                    if target.startswith("../") or (target not in names and not media_relation):
                        raise ValueError("Missing presentation part.")
                result[key] = (target, kind, external)
            return result

        def append(text, location, kind):
            if not text.strip():
                return
            if lines:
                lines.append("")
            start = len(lines) + 1
            lines.extend(text.splitlines())
            entries.append({**location, "kind": kind, "parsedTextLineStart": start, "parsedTextLineEnd": len(lines)})

        presentation = xml("ppt/presentation.xml")
        rels = relationships("ppt/presentation.xml")
        slide_ids = presentation.findall("p:sldIdLst/p:sldId", NS)
        dimensions = presentation.find("p:sldSz", NS)
        if dimensions is None:
            raise ValueError("Presentation has no slide dimensions.")
        width, height = int(dimensions.get("cx", "0")), int(dimensions.get("cy", "0"))
        if width <= 0 or height <= 0:
            raise ValueError("Invalid presentation dimensions.")
        for index, slide_id in enumerate(slide_ids, 1):
            relation = rels.get(slide_id.get("{" + NS["r"] + "}id"))
            if not relation or relation[1:] != ("slide", False):
                raise ValueError("Invalid presentation slide relationship.")
            part = relation[0]
            slide = xml(part)
            hidden = slide.get("show", "1") in ("0", "false")
            base = {"unitKind": "slide", "unitIndex": index, "slideId": slide_id.get("id"), "hidden": hidden}
            slides.append({**base, "part": part})
            append(f"# Slide {index}" + (" [hidden]" if hidden else ""),
                   {**base, "elementId": f"slide[{index}]", "sourceLocation": f"slide[{index}]"}, "slide")
            seen_text = set()
            layout_nodes = []

            def scan(part, tree, role):
                part_rels = relationships(part)
                prefix = f"slide[{index}]/part[{part}]"

                def location(node, trail):
                    identity = node.find(".//p:cNvPr", NS)
                    element = identity.get("id") if identity is not None else None
                    suffix = f"shape[{element}]" if element else trail
                    source_location = prefix + "/" + suffix
                    return {**base, "sourceLocation": source_location, "elementId": source_location, "partRole": role}

                def candidate(node, loc, reason):
                    marker = assets.candidate(ET.tostring(node), loc, reason)
                    append(marker, loc, "visual-candidate")

                def walk(node, trail):
                    tag = node.tag.rsplit("}", 1)[-1]
                    loc = location(node, trail)
                    if tag in ("spTree", "grpSp"):
                        for ordinal, child in enumerate(node):
                            if child.tag.rsplit("}", 1)[-1] not in ("nvGrpSpPr", "grpSpPr"):
                                walk(child, trail + f"/{ordinal}")
                        return
                    if tag == "sp":
                        placeholder = node.find(".//p:ph", NS)
                        if role in ("layout", "master") and placeholder is not None:
                            return  # Inherited placeholder prompts are not visible source text.
                        if role == "notes" and placeholder is not None and placeholder.get("type") != "body":
                            return
                        # Explicit a:t selection excludes style metadata and avoids XML indentation.
                        text = "\n".join("".join(t.text or "" for t in p.findall(".//a:t", NS)) for p in node.findall("p:txBody/a:p", NS))
                        if role not in ("layout", "master") or text not in seen_text:
                            append(text, loc, "speaker-notes" if role == "notes" else "text")
                            seen_text.add(text)
                        geometry = node.find("p:spPr/a:prstGeom", NS)
                        if role != "notes" and (not text.strip() or node.find(".//a:blip", NS) is not None
                            or node.find("p:spPr/a:custGeom", NS) is not None or (geometry is not None and geometry.get("prst") not in ("rect", "roundRect"))
                            or any("officeDocument/2006/math" in e.tag for e in node.iter())):
                            if not text.strip() and node.find(".//a:blip", NS) is None:
                                layout_nodes.append(node)
                            else:
                                candidate(node, loc, "Shape, equation, image fill or layout-dependent meaning.")
                        return
                    if tag == "cxnSp":
                        layout_nodes.append(node)
                        return
                    if tag == "pic":
                        blip = node.find(".//a:blip", NS)
                        rel = part_rels.get(blip.get("{" + NS["r"] + "}embed")) if blip is not None else None
                        if rel and not rel[2]:
                            data = archive.read(rel[0])
                            mime = "image/png" if data.startswith(b"\x89PNG\r\n\x1a\n") else "image/jpeg" if data.startswith(b"\xff\xd8\xff") else None
                            if mime:
                                context = {**loc, "reason": "Picture; check crop, transform and slide context.",
                                           "contextSha256": hashlib.sha256(ET.tostring(node)).hexdigest()}
                                append(assets.add(data, mime, context), loc, "image")
                                return
                        candidate(node, loc, "Linked or non-raster picture; inspect the rendered slide.")
                        return
                    if tag == "graphicFrame":
                        table = node.find(".//a:tbl", NS)
                        if table is not None:
                            rows = [" | ".join(" ".join(t.text or "" for t in cell.findall(".//a:t", NS)) for cell in row.findall("a:tc", NS)) for row in table.findall("a:tr", NS)]
                            append("\n".join(rows), loc, "table")
                            # Styling, merged cells and spatial meaning still need one
                            # slide-level review, rather than one publication per table.
                            if (any(any(k in cell.attrib for k in ("gridSpan", "rowSpan", "hMerge", "vMerge")) for cell in table.findall(".//a:tc", NS))
                                    or table.find(".//a:solidFill", NS) is not None
                                    or table.find(".//a:tableStyleId", NS) is not None):
                                layout_nodes.append(node)
                            return
                        chart = node.find(".//c:chart", NS)
                        if chart is not None:
                            rel = part_rels.get(chart.get("{" + NS["r"] + "}id"))
                            if rel and not rel[2]:
                                chart_xml = xml(rel[0])
                                values = [v.text for v in chart_xml.findall(".//c:v", NS) if v.text]
                                append("Chart cached values (visual interpretation pending):\n" + "\n".join(values), loc, "chart-data")
                        for element in node.iter():
                            if element.tag.rsplit("}", 1)[-1] == "relIds":
                                data_id = element.get("{" + NS["r"] + "}dm")
                                rel = part_rels.get(data_id)
                                if rel and not rel[2] and rel[1] == "diagramData":
                                    data = xml(rel[0])
                                    text = "\n".join(t.text or "" for t in data.findall(".//a:t", NS))
                                    append(text, {**loc, "sourceLocation": loc["sourceLocation"] + "/diagram[" + rel[0] + "]"}, "smartart-text")
                        candidate(node, loc, "Chart, SmartArt or embedded object; inspect visual relationships.")
                        return
                    candidate(node, loc, "Unrecognized or non-text slide content.")

                shape_tree = tree.find("p:cSld/p:spTree", NS)
                if shape_tree is not None:
                    walk(shape_tree, "tree")
                background = tree.find("p:cSld/p:bg", NS)
                plain_background = background is None or all(e.tag.rsplit("}", 1)[-1] in ("bg", "bgPr", "solidFill", "srgbClr", "schemeClr", "effectLst", "noFill") for e in background.iter())
                reference = background.find("p:bgRef", NS) if background is not None else None
                if reference is not None:
                    for target, relation_type, external in part_rels.values():
                        if relation_type == "theme" and not external:
                            fills = xml(target).findall("a:themeElements/a:fmtScheme/a:bgFillStyleLst/*", NS)
                            selection = int(reference.get("idx", "0")) - 1001
                            if 0 <= selection < len(fills) and fills[selection].tag == "{" + NS["a"] + "}solidFill":
                                plain_background = True
                if background is not None and not plain_background:
                    candidate(background, {**base, "sourceLocation": prefix + "/background", "elementId": prefix + "/background"}, "Nontrivial background.")
                for ordinal, child in enumerate(tree):
                    tag = child.tag.rsplit("}", 1)[-1]
                    if tag == "transition":
                        continue
                    if tag == "extLst" or (tag == "timing" and any(e.tag.rsplit("}", 1)[-1] in
                            ("bldLst", "anim", "animEffect", "animMotion", "animRot", "animScale", "animClr", "set", "audio", "video", "cmd") for e in child.iter())):
                        candidate(child, {**base, "sourceLocation": prefix + f"/dynamic[{ordinal}]", "elementId": prefix + f"/dynamic[{ordinal}]"}, "Dynamic or extension content; static rendering may be insufficient.")
                for key, (target, relation_type, external) in part_rels.items():
                    if external or relation_type in ("audio", "video", "media", "oleObject"):
                        loc = {**base, "sourceLocation": prefix + f"/relationship[{key}]", "elementId": prefix + f"/relationship[{key}]"}
                        candidate(ET.Element("relationship", {"id": key, "target": target, "type": relation_type}), loc, "External link or active/media content; never execute or fetch.")
                        if relation_type in ('audio', 'video', 'media'):
                            media_coverage.append({**loc, 'target': target, 'referenceKind': 'external' if external else 'internal',
                                                   'assetPresent': not external and target in names, 'coverage': 'not-reviewed'})
                return part_rels

            slide_rels = scan(part, slide, "slide")
            if slide.get("showMasterSp", "1") not in ("0", "false"):
                for target, kind, external in slide_rels.values():
                    if kind == "slideLayout" and not external:
                        layout = xml(target)
                        layout_rels = scan(target, layout, "layout")
                        if layout.get("showMasterSp", "1") not in ("0", "false"):
                            for master, master_kind, is_external in layout_rels.values():
                                if master_kind == "slideMaster" and not is_external:
                                    scan(master, xml(master), "master")
            for target, kind, external in slide_rels.values():
                if kind == "notesSlide" and not external:
                    scan(target, xml(target), "notes")
            if layout_nodes:
                container = ET.Element("slide-layout")
                container.extend(layout_nodes)
                loc = {**base, "sourceLocation": f"slide[{index}]/layout", "elementId": f"slide[{index}]/layout"}
                append(assets.candidate(ET.tostring(container), loc, "Slide layout: connectors, shapes and styled/merged tables; inspect relationships and meaningful colors."), loc, "visual-candidate")
        result = {"schemaVersion": SCHEMA_VERSION, "extractionRevision": 3, "format": "pptx", "slideCount": len(slides), "slides": slides,
                  "slideWidthEmu": width, "slideHeightEmu": height, "entries": entries, "visualAssets": list(assets.records.values())}
        if media_coverage:
            result['mediaCoverage'] = {'scope': 'static-slides-only', 'excludedMedia': media_coverage}
            result['extractionWarnings'] = ['Audio/video content is not reviewed. Static slide images and video posters do not establish media coverage.']
        if not valid_visual_map(result):
            raise ValueError("Presentation extraction produced invalid visual locations.")
        return "\n".join(lines) + "\n", result, assets.files
