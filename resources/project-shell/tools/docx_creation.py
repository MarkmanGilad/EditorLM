"""Apply existing template styles and bidi metadata to a private generated DOCX.

Never called for external/render-only documents. Unsupported styles or list
semantics fail explicitly rather than extending or silently changing a template.
"""
from copy import deepcopy
import re
import zipfile
from lxml import etree as XML
from docx.oxml.ns import qn

HEBREW = re.compile(r"[\u0590-\u05ff\ufb1d-\ufb4f]")
LATIN = re.compile(r"[A-Za-z\u00c0-\u024f0-9]+(?:[ .:/_+%()\-]*[A-Za-z\u00c0-\u024f0-9]+)*")
CONTENT = re.compile(r"word/(document|footnotes|endnotes|comments)\.xml")
STYLED_PART = re.compile(r"word/(document|footnotes|endnotes|comments|header\d+|footer\d+)\.xml")


def child(parent, tag, value=None):
    node = parent.find(qn(tag))
    if node is None:
        node = XML.SubElement(parent, qn(tag))
    if value is not None:
        node.set(qn("w:val"), str(value))
    return node


def properties(parent, tag):
    node = parent.find(qn(tag))
    if node is None:
        node = XML.Element(qn(tag)); parent.insert(0, node)
    return node


def directional_runs(root):
    for paragraph in root.iter(qn("w:p")):
        # Use only visible Word text; XML indentation must never become content.
        text = "".join(n.text or "" for n in paragraph.iter(qn("w:t")))
        rtl = bool(HEBREW.search(text))
        child(properties(paragraph, "w:pPr"), "w:bidi", "1" if rtl else "0")
        for run in list(paragraph.iter(qn("w:r"))):
            if not any(n.tag == qn("w:t") for n in run):
                continue
            parent, offset = run.getparent(), run.getparent().index(run)
            original_properties = run.find(qn("w:rPr"))
            replacements = []
            for item in run:
                if item.tag == qn("w:rPr"):
                    continue
                if item.tag != qn("w:t"):
                    new = XML.Element(qn("w:r"), attrib=dict(run.attrib))
                    if original_properties is not None: new.append(deepcopy(original_properties))
                    new.append(deepcopy(item)); replacements.append(new)
                    continue
                value = item.text or ""
                segments, position = [], 0
                for match in LATIN.finditer(value):
                    if match.start() > position: segments.append((value[position:match.start()], rtl))
                    segments.append((match.group(), False)); position = match.end()
                if position < len(value): segments.append((value[position:], rtl))
                for segment, direction in segments:
                    new = XML.Element(qn("w:r"), attrib=dict(run.attrib))
                    if original_properties is not None: new.append(deepcopy(original_properties))
                    props = properties(new, "w:rPr")
                    child(props, "w:rtl", "1" if direction else "0")
                    lang = child(props, "w:lang", "he-IL" if direction else "en-US")
                    if direction: lang.set(qn("w:bidi"), "he-IL")
                    content = deepcopy(item); content.text = segment
                    content.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
                    new.append(content); replacements.append(new)
            parent.remove(run)
            for index, new in enumerate(replacements): parent.insert(offset + index, new)


def normalize_generated_docx(path, template):
    """Normalize only a staged converter result, never the protected template."""
    with zipfile.ZipFile(path) as archive:
        contents = {entry.filename: archive.read(entry) for entry in archive.infolist()}
    parser = XML.XMLParser(resolve_entities=False, no_network=True)
    roots = {name: XML.fromstring(data, parser) for name, data in contents.items() if STYLED_PART.fullmatch(name)}
    original_text = {name: "".join(n.text or "" for n in root.iter(qn("w:t"))) for name, root in roots.items()}
    if template is not None:
        with zipfile.ZipFile(template) as reference:
            styles_data = reference.read("word/styles.xml")
            numbering_data = reference.read("word/numbering.xml") if "word/numbering.xml" in reference.namelist() else None
        styles = XML.fromstring(styles_data, parser)
        by_id = {e.get(qn("w:styleId")): e for e in styles.findall(qn("w:style"))}
        by_name = {(e.find(qn("w:name")).get(qn("w:val")) or "").lower(): key
                   for key, e in by_id.items() if e.find(qn("w:name")) is not None}
        aliases = {"FirstParagraph": "normal", "BodyText": "normal", "NormalWeb": "normal", "Compact": "normal", "Table": "table grid"}
        generated_styles = XML.fromstring(contents["word/styles.xml"], parser)
        generated_by_id = {e.get(qn("w:styleId")): e for e in generated_styles.findall(qn("w:style"))}
        for root in roots.values():
            for tag in ("w:pStyle", "w:rStyle", "w:tblStyle"):
                for node in root.iter(qn(tag)):
                    value = node.get(qn("w:val"))
                    if value in by_id: continue
                    # Built-in Word IDs vary by template language (Heading1 vs 10
                    # in the Hebrew template). Resolve the converter's actual
                    # style name to an existing same-type template style only.
                    generated_style = generated_by_id.get(value)
                    generated_name = generated_style.find(qn("w:name")) if generated_style is not None else None
                    target = by_name.get(aliases.get(value, ""))
                    if target is None and generated_name is not None:
                        target = by_name.get((generated_name.get(qn("w:val")) or "").lower())
                        if target is not None and by_id[target].get(qn("w:type")) != generated_style.get(qn("w:type")):
                            target = None
                    if target is None:
                        raise ValueError("Template lacks the generated content style: " + str(value))
                    node.set(qn("w:val"), target)
        contents["word/styles.xml"] = styles_data
        generated = XML.fromstring(contents["word/numbering.xml"], parser) if "word/numbering.xml" in contents else None
        target = XML.fromstring(numbering_data, parser) if numbering_data else None
        used = {}
        for root in roots.values():
            for props in root.iter(qn("w:numPr")):
                number = props.find(qn("w:numId")); level = props.find(qn("w:ilvl"))
                if number is not None and number.get(qn("w:val")) != "0":
                    used.setdefault(number.get(qn("w:val")), []).append((number, level.get(qn("w:val")) if level is not None else "0"))
        if used and (generated is None or target is None):
            raise ValueError("Template lacks existing numbering definitions")
        existing_nums = {e.get(qn("w:numId")) for e in target.findall(qn("w:num"))} if target is not None else set()
        next_id = max((int(n) for n in existing_nums), default=0) + 1
        for number_id, locations in used.items():
            number = next((e for e in generated.findall(qn("w:num")) if e.get(qn("w:numId")) == number_id), None)
            if number is None: raise ValueError("Generated content lacks its numbering instance")
            abstract_id = number.find(qn("w:abstractNumId"))
            definition = next((e for e in generated.findall(qn("w:abstractNum")) if abstract_id is not None and e.get(qn("w:abstractNumId")) == abstract_id.get(qn("w:val"))), None)
            if definition is None: raise ValueError("Generated content lacks its abstract numbering")
            levels = set(level for _, level in locations)
            # Existing template instances retain their own overrides unchanged.
            if number_id in existing_nums:
                from docx_validation import _xml_bytes
                original = next(e for e in target.findall(qn("w:num")) if e.get(qn("w:numId")) == number_id)
                original_abstract = next((e for e in target.findall(qn("w:abstractNum")) if e.get(qn("w:abstractNumId")) == original.find(qn("w:abstractNumId")).get(qn("w:val"))), None)
                if _xml_bytes(original) == _xml_bytes(number) and _xml_bytes(original_abstract) == _xml_bytes(definition):
                    continue
            for override in number.findall(qn("w:lvlOverride")):
                if override.find(qn("w:lvl")) is not None or any(e.tag != qn("w:startOverride") or e.get(qn("w:val")) != "1" for e in override):
                    raise ValueError("Template lists support only existing definitions restarted at 1")
            def matches(candidate):
                for level in levels:
                    source = next((e for e in definition.findall(qn("w:lvl")) if e.get(qn("w:ilvl")) == level), None)
                    chosen = next((e for e in candidate.findall(qn("w:lvl")) if e.get(qn("w:ilvl")) == level), None)
                    if source is None or chosen is None: return False
                    start = source.find(qn("w:start"))
                    if start is not None and start.get(qn("w:val")) != "1": return False
                    fmt = source.find(qn("w:numFmt")); other = chosen.find(qn("w:numFmt"))
                    if fmt is None or other is None or fmt.get(qn("w:val")) != other.get(qn("w:val")): return False
                    if fmt.get(qn("w:val")) != "bullet" and source.find(qn("w:lvlText")).get(qn("w:val")) != chosen.find(qn("w:lvlText")).get(qn("w:val")): return False
                return True
            candidate = next((e for e in target.findall(qn("w:abstractNum")) if matches(e)), None)
            if candidate is None: raise ValueError("Template lacks a compatible existing list definition")
            number = XML.SubElement(target, qn("w:num")); number.set(qn("w:numId"), str(next_id))
            child(number, "w:abstractNumId", candidate.get(qn("w:abstractNumId")))
            override = XML.SubElement(number, qn("w:lvlOverride")); override.set(qn("w:ilvl"), "0")
            child(override, "w:startOverride", "1")
            for location, _ in locations: location.set(qn("w:val"), str(next_id))
            next_id += 1
        if target is not None: contents["word/numbering.xml"] = XML.tostring(target, encoding="UTF-8", xml_declaration=True)
    for name, root in roots.items():
        # Header/footer layout stays under strict template comparison. Only
        # equivalent style IDs are restored there, without bidi/content edits.
        if CONTENT.fullmatch(name): directional_runs(root)
        if "".join(n.text or "" for n in root.iter(qn("w:t"))) != original_text[name]:
            raise ValueError("Generated DOCX text changed during metadata normalization")
        contents[name] = XML.tostring(root, encoding="UTF-8", xml_declaration=True)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in contents.items(): archive.writestr(name, data)
