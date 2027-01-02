"""Apply template styles, layout and bidi metadata to a private generated DOCX.

Never called for external/render-only documents. The protected template is only
read. Style, list and layout mismatches are resolved inside the generated
document and reported, never solved by changing the template or failing work.
"""
from copy import deepcopy
import re
import unicodedata
import zipfile
from posixpath import dirname, join, normpath
from lxml import etree as XML
from docx.oxml.ns import qn

HEBREW = re.compile(r"[֐-׿יִ-ﭏ]")
LATIN = re.compile(r"[A-Za-zÀ-ɏ0-9]+(?:[ .:/_+%()\-]*[A-Za-zÀ-ɏ0-9]+)*")
RTL_LANGUAGES = {"ar-SA", "he-IL"}
CONTENT = re.compile(r"word/(document|footnotes|endnotes|comments)\.xml")
STYLED_PART = re.compile(r"word/(document|footnotes|endnotes|comments|header\d+|footer\d+)\.xml")
HEADER_FOOTER = re.compile(r"word/(?:header|footer)\d+\.xml")
HEADER_FOOTER_RELS = re.compile(r"word/_rels/(?:header|footer)\d+\.xml\.rels")
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
HEADER_FOOTER_TYPES = {R_NS + "/header", R_NS + "/footer"}
STYLE_KINDS = {"w:pStyle": "paragraph", "w:rStyle": "character", "w:tblStyle": "table"}
ALIASES = {"FirstParagraph": "normal", "BodyText": "normal", "NormalWeb": "normal", "Compact": "normal", "Table": "table grid"}
# Converter styles with an existing template equivalent of the same type.
EQUIVALENTS = {"BlockText": "quote", "Title": "heading 1"}
CODE_STYLES = {"HTMLCode", "HTMLPreformatted", "SourceCode", "VerbatimChar"}
DERIVED_HEADINGS = {"heading 5": 5, "heading 6": 6}
PPR_ORDER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr",
             "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
             "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd",
             "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc",
             "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr",
             "sectPr", "pPrChange"]
RPR_ORDER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline",
             "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing",
             "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText",
             "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"]
STYLE_ORDER = ["name", "aliases", "basedOn", "next", "link", "autoRedefine", "hidden", "uiPriority",
               "semiHidden", "unhideWhenUsed", "qFormat", "locked", "personal", "personalCompose",
               "personalReply", "rsid", "pPr", "rPr", "tblPr", "trPr", "tcPr", "tblStylePr"]
PARSER = XML.XMLParser(resolve_entities=False, no_network=True)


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


def ordered_child(parent, name, order, value=None):
    """Return w:<name>, inserting it at its schema position when absent."""
    node = parent.find(qn("w:" + name))
    if node is None:
        node = XML.Element(qn("w:" + name))
        rank = order.index(name)
        later = next((index for index, item in enumerate(parent)
                      if XML.QName(item).localname in order and order.index(XML.QName(item).localname) > rank), None)
        if later is None: parent.append(node)
        else: parent.insert(later, node)
    if value is not None:
        node.set(qn("w:val"), str(value))
    return node


def _letter_language(char, latin):
    if not char.isalpha() or char == "ـ":
        return None
    if HEBREW.fullmatch(char):
        return "he-IL"
    if unicodedata.bidirectional(char) == "AL" and unicodedata.name(char, "").startswith("ARABIC "):
        return "ar-SA"
    return latin


def _segments(text, base, latin):
    if latin is None:
        # Keep the original conversion contract for callers without an
        # explicit writing language.
        position = 0
        for match in LATIN.finditer(text):
            if match.start() > position:
                yield text[position:match.start()], base
            yield match.group(), "en-US"
            position = match.end()
        if position < len(text):
            yield text[position:], base
        return

    # Split only at a script change. Combining marks stay with their letter,
    # and digits with their decimal separators and signs retain logical order.
    start, current = 0, None
    for index, char in enumerate(text):
        script = latin if char.isdecimal() else _letter_language(char, latin)
        if not script:
            continue
        if current and script != current:
            boundary = index
            while boundary > start and text[boundary - 1] in "([{«‹“‘+−-€£$₪":
                boundary -= 1
            yield text[start:boundary], current
            start = boundary
        current = script
    if text:
        yield text[start:], current or base


def directional_runs(root, language=None):
    latin = {"French": "fr-FR", "Spanish": "es-ES"}.get(language, "en-US") if language else None
    for table in root.iter(qn("w:tbl")):
        # Column order comes from visible labels, not a quotation in a data cell.
        # Keep the established Hebrew table order when Hebrew is selected.
        labels = table
        if language and language != "Hebrew":
            first = table.find(qn("w:tr"))
            if first is not None and any(_letter_language(c, latin) for n in first.iter(qn("w:t")) for c in n.text or ""):
                labels = first
        text = "".join(n.text or "" for n in labels.iter(qn("w:t")))
        mirror = (any(_letter_language(c, latin) in RTL_LANGUAGES for c in text)
                  if language else bool(HEBREW.search(text)))
        if mirror or language:
            ordered_child(properties(table, "w:tblPr"), "bidiVisual", [
                "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize", "tblStyleColBandSize",
                "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout", "tblCellMar", "tblLook",
                "tblCaption", "tblDescription", "tblPrChange"], "1" if mirror else "0")
    for paragraph in root.iter(qn("w:p")):
        # Use only visible Word text; XML indentation must never become content.
        text = "".join(n.text or "" for n in paragraph.iter(qn("w:t")))
        if not language or (language == "Hebrew" and HEBREW.search(text)):
            base = "he-IL" if HEBREW.search(text) else "en-US"
        else:
            base = next((script for c in text if (script := _letter_language(c, latin))), latin)
        ordered_child(properties(paragraph, "w:pPr"), "bidi", PPR_ORDER, "1" if base in RTL_LANGUAGES else "0")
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
                for segment, proofing in _segments(item.text or "", base, latin):
                    new = XML.Element(qn("w:r"), attrib=dict(run.attrib))
                    if original_properties is not None: new.append(deepcopy(original_properties))
                    props = properties(new, "w:rPr")
                    rtl = proofing in RTL_LANGUAGES
                    ordered_child(props, "rtl", RPR_ORDER, "1" if rtl else "0")
                    lang = ordered_child(props, "lang", RPR_ORDER, proofing)
                    if rtl: lang.set(qn("w:bidi"), proofing)
                    content = deepcopy(item); content.text = segment
                    content.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
                    new.append(content); replacements.append(new)
            parent.remove(run)
            for index, new in enumerate(replacements): parent.insert(offset + index, new)


def _name(style):
    node = style.find(qn("w:name")) if style is not None else None
    return (node.get(qn("w:val")) or "") if node is not None else ""


class _Styles:
    """Template styles first; missing converter styles are added to the output only."""

    def __init__(self, styles_data, generated_data, report):
        self.root = XML.fromstring(styles_data, PARSER)
        self.report = report
        self.changed = False
        self.by_id = {e.get(qn("w:styleId")): e for e in self.root.findall(qn("w:style"))}
        self.by_name = {_name(e).lower(): key for key, e in self.by_id.items() if _name(e)}
        self.defaults = {e.get(qn("w:type")): e.get(qn("w:styleId")) for e in self.root.findall(qn("w:style"))
                         if e.get(qn("w:default")) in ("1", "true")}
        generated = XML.fromstring(generated_data, PARSER) if generated_data else None
        self.generated = {e.get(qn("w:styleId")): e for e in generated.findall(qn("w:style"))} if generated is not None else {}
        self.cache = {}

    def _kind(self, style_id):
        style = self.by_id.get(style_id)
        return style.get(qn("w:type")) if style is not None else None

    def _named(self, name, kind):
        target = self.by_name.get((name or "").lower())
        return target if target is not None and self._kind(target) == kind else None

    def resolve(self, value, kind):
        key = (value, kind)
        if key in self.cache: return self.cache[key]
        generated = self.generated.get(value)
        target = value if self._kind(value) == kind else None
        if target is None and value in ALIASES:
            target = self._named(ALIASES[value], kind)
        if target is None and generated is not None:
            target = self._named(_name(generated), kind)
        if target is None and value in EQUIVALENTS:
            target = self._named(EQUIVALENTS[value], kind)
            if target is not None:
                self.report["mappedStyles"].append({"from": value, "to": target, "toName": _name(self.by_id[target])})
        if target is None:
            target = self._add(value, kind, generated)
        self.cache[key] = target
        return target

    def _reference(self, value):
        if value in self.by_id: return value
        special = {"Normal": "paragraph", "DefaultParagraphFont": "character", "TableNormal": "table"}
        if value in special: return self.defaults.get(special[value])
        generated = self.generated.get(value)
        return self.by_name.get(_name(generated).lower()) if generated is not None and _name(generated) else None

    def _add(self, value, kind, generated):
        name = _name(generated) or value
        level = DERIVED_HEADINGS.get(name.lower()) or DERIVED_HEADINGS.get(re.sub(r"(?i)^heading(\d)$", r"heading \1", value).lower())
        heading4 = self._named("heading 4", "paragraph")
        if level and kind == "paragraph" and heading4 is not None:
            # Keep the template's own heading direction and look, not the converter's LTR default.
            style, source, name = deepcopy(self.by_id[heading4]), "derived", f"heading {level}"
            for tag in ("w:link", "w:rsid"):
                for node in style.findall(qn(tag)): style.remove(node)
            style.attrib.pop(qn("w:default"), None)
            ordered_child(ordered_child(style, "pPr", STYLE_ORDER), "outlineLvl", PPR_ORDER, level - 1)
        elif generated is not None and generated.get(qn("w:type")) == kind:
            style, source = deepcopy(generated), "converter"
            style.attrib.pop(qn("w:default"), None)
        else:
            style, source = XML.Element(qn("w:style")), "minimal"
            style.set(qn("w:type"), kind)
            ordered_child(style, "name", STYLE_ORDER, name)
        for tag in ("basedOn", "next", "link"):
            node = style.find(qn("w:" + tag))
            mapped = self._reference(node.get(qn("w:val"))) if node is not None else None
            if node is not None and mapped is not None: node.set(qn("w:val"), mapped)
            elif node is not None: style.remove(node)
        if style.find(qn("w:basedOn")) is None and self.defaults.get(kind) and source != "derived":
            ordered_child(style, "basedOn", STYLE_ORDER, self.defaults[kind])
        if value in CODE_STYLES:
            # Code stays left-to-right in a fixed-width font, even in Hebrew documents.
            if kind == "paragraph":
                paragraph = ordered_child(style, "pPr", STYLE_ORDER)
                ordered_child(paragraph, "bidi", PPR_ORDER, "0")
                ordered_child(paragraph, "jc", PPR_ORDER, "left")
            run = ordered_child(style, "rPr", STYLE_ORDER)
            fonts = ordered_child(run, "rFonts", RPR_ORDER)
            for attribute in ("ascii", "hAnsi", "cs"): fonts.set(qn("w:" + attribute), "Courier New")
            ordered_child(run, "rtl", RPR_ORDER, "0")
        style_id, entry = value, {"type": kind, "source": source}
        taken_name = name.lower() in self.by_name
        if style_id in self.by_id or taken_name:
            number = 2
            while f"{value}{number}" in self.by_id or f"{name} {number}".lower() in self.by_name: number += 1
            entry.update(renamedFrom=name, reason="name_in_use" if taken_name else "id_in_use")
            style_id, name = f"{value}{number}", f"{name} {number}"
        style.set(qn("w:styleId"), style_id)
        ordered_child(style, "name", STYLE_ORDER, name)
        self.root.append(style)
        self.by_id[style_id] = style; self.by_name[name.lower()] = style_id
        self.report["addedStyles"].append({"id": style_id, "name": name, **entry})
        self.changed = True
        return style_id


def _free_name(contents, name):
    stem, dot, suffix = name.rpartition(".")
    number = 2
    while f"{stem}-{number}.{suffix}" in contents: number += 1
    return f"{stem}-{number}.{suffix}"


def _restore_layout(contents, roots, reference, report):
    """Restore header/footer parts, their relationships and final section from the template."""
    template_document = XML.fromstring(reference.read("word/document.xml"), PARSER)
    sections = template_document.findall(".//" + qn("w:sectPr"))
    template_rels = XML.fromstring(reference.read("word/_rels/document.xml.rels"), PARSER)
    template_by_id = {r.get("Id"): r for r in template_rels}
    template_types = XML.fromstring(reference.read("[Content_Types].xml"), PARSER)
    for name in list(contents):
        if HEADER_FOOTER.fullmatch(name) or HEADER_FOOTER_RELS.fullmatch(name):
            del contents[name]; roots.pop(name, None)
    copied = []
    for name in reference.namelist():
        if HEADER_FOOTER.fullmatch(name) or HEADER_FOOTER_RELS.fullmatch(name) or name.startswith("word/theme/"):
            contents[name] = reference.read(name); copied.append(name)
    for rels_name in [n for n in copied if HEADER_FOOTER_RELS.fullmatch(n)]:
        rels = XML.fromstring(contents[rels_name], PARSER)
        for relation in rels:
            if relation.get("TargetMode") == "External": continue
            target = normpath(join("word", relation.get("Target")))
            data = reference.read(target)
            if target in contents and contents[target] != data:
                renamed = _free_name(contents, target)
                relation.set("Target", relation.get("Target")[:-len(target.rsplit("/", 1)[-1])] + renamed.rsplit("/", 1)[-1])
                report["resolutions"].append({"code": "template_media_renamed", "part": renamed})
                target = renamed
            contents[target] = data; copied.append(target)
        contents[rels_name] = XML.tostring(rels, encoding="UTF-8", xml_declaration=True, standalone=True)
    rels = XML.fromstring(contents["word/_rels/document.xml.rels"], PARSER)
    for relation in list(rels):
        if relation.get("Type") in HEADER_FOOTER_TYPES: rels.remove(relation)
    template_section = sections[-1] if sections else None
    references = [] if template_section is None else [
        node for node in template_section if node.tag in (qn("w:headerReference"), qn("w:footerReference"))]
    renamed_ids = {}
    used = {r.get("Id") for r in rels} | {node.get(qn("r:id")) for node in references}
    for node in references:
        identifier = node.get(qn("r:id"))
        existing = next((r for r in rels if r.get("Id") == identifier), None)
        if existing is not None:
            number = 1
            while f"rId{number}" in used: number += 1
            existing.set("Id", f"rId{number}"); used.add(f"rId{number}"); renamed_ids[identifier] = f"rId{number}"
            report["resolutions"].append({"code": "relationship_renumbered", "from": identifier, "to": f"rId{number}"})
        rels.append(deepcopy(template_by_id[identifier]))
    contents["word/_rels/document.xml.rels"] = XML.tostring(rels, encoding="UTF-8", xml_declaration=True, standalone=True)
    document = roots["word/document.xml"]
    if renamed_ids:
        for node in document.iter():
            for attribute, value in list(node.attrib.items()):
                if attribute.startswith("{" + R_NS + "}") and value in renamed_ids:
                    node.set(attribute, renamed_ids[value])
    types = XML.fromstring(contents["[Content_Types].xml"], PARSER)
    overrides = {e.get("PartName"): e for e in types.findall("{%s}Override" % CT_NS)}
    for part, element in overrides.items():
        if HEADER_FOOTER.fullmatch(part.lstrip("/")) and part.lstrip("/") not in contents: types.remove(element)
    template_overrides = {e.get("PartName"): e for e in template_types.findall("{%s}Override" % CT_NS)}
    defaults = {e.get("Extension").lower() for e in types.findall("{%s}Default" % CT_NS)}
    template_defaults = {e.get("Extension").lower(): e for e in template_types.findall("{%s}Default" % CT_NS)}
    for part in copied:
        key = "/" + part
        if key in template_overrides and key not in overrides:
            types.append(deepcopy(template_overrides[key]))
        extension = part.rsplit(".", 1)[-1].lower()
        if key not in template_overrides and extension not in defaults and extension in template_defaults:
            types.insert(0, deepcopy(template_defaults[extension])); defaults.add(extension)
    contents["[Content_Types].xml"] = XML.tostring(types, encoding="UTF-8", xml_declaration=True, standalone=True)
    body = document.find(qn("w:body"))
    inner = [node for node in document.iter(qn("w:sectPr")) if node.getparent() is not body]
    for node in inner: node.getparent().remove(node)
    if inner: report["resolutions"].append({"code": "inner_section_removed", "count": len(inner)})
    for node in body.findall(qn("w:sectPr")): body.remove(node)
    if template_section is not None: body.append(deepcopy(template_section))


def _resolve_numbering(contents, roots, numbering_data, report):
    generated = XML.fromstring(contents["word/numbering.xml"], PARSER) if "word/numbering.xml" in contents else None
    target = XML.fromstring(numbering_data, PARSER) if numbering_data else None
    used = {}
    for root in roots.values():
        for props in root.iter(qn("w:numPr")):
            number = props.find(qn("w:numId")); level = props.find(qn("w:ilvl"))
            if number is not None and number.get(qn("w:val")) != "0":
                used.setdefault(number.get(qn("w:val")), []).append((props, number, level.get(qn("w:val")) if level is not None else "0"))
    if not used:
        if numbering_data: contents["word/numbering.xml"] = numbering_data
        return
    if target is None:
        if generated is None:
            for locations in used.values():
                for props, _, _ in locations: props.getparent().remove(props)
            report["resolutions"].append({"code": "list_formatting_removed", "reason": "no_numbering_definitions"})
        else:
            # The template has no numbering part: the converter's own lists stay in this document only.
            report["resolutions"].append({"code": "list_definitions_added", "count": len(used)})
        return
    existing_nums = {e.get(qn("w:numId")) for e in target.findall(qn("w:num"))}
    next_id = max((int(n) for n in existing_nums), default=0) + 1
    next_abstract = max((int(e.get(qn("w:abstractNumId"))) for e in target.findall(qn("w:abstractNum"))), default=-1) + 1

    def add_definition(definition, number):
        nonlocal next_id, next_abstract
        copy = deepcopy(definition); copy.set(qn("w:abstractNumId"), str(next_abstract))
        nsid = copy.find(qn("w:nsid"))
        if nsid is not None: nsid.set(qn("w:val"), f"{0x4544_0000 + next_abstract:08X}")
        abstracts = target.findall(qn("w:abstractNum"))
        position = target.index(abstracts[-1]) + 1 if abstracts else next(
            (index for index, item in enumerate(target) if item.tag == qn("w:num")), len(target))
        target.insert(position, copy)
        instance = XML.SubElement(target, qn("w:num")); instance.set(qn("w:numId"), str(next_id))
        child(instance, "w:abstractNumId", str(next_abstract))
        for override in number.findall(qn("w:lvlOverride")): instance.append(deepcopy(override))
        next_abstract += 1; next_id += 1
        return str(next_id - 1)

    for number_id, locations in used.items():
        number = next((e for e in generated.findall(qn("w:num")) if e.get(qn("w:numId")) == number_id), None) if generated is not None else None
        abstract_id = number.find(qn("w:abstractNumId")) if number is not None else None
        definition = next((e for e in generated.findall(qn("w:abstractNum")) if abstract_id is not None and e.get(qn("w:abstractNumId")) == abstract_id.get(qn("w:val"))), None) if generated is not None else None
        if definition is None:
            for props, _, _ in locations: props.getparent().remove(props)
            report["resolutions"].append({"code": "list_formatting_removed", "reason": "missing_generated_definition"})
            continue
        levels = set(level for _, _, level in locations)
        # Existing template instances retain their own overrides unchanged.
        if number_id in existing_nums:
            from docx_validation import _xml_bytes
            original = next(e for e in target.findall(qn("w:num")) if e.get(qn("w:numId")) == number_id)
            original_abstract = next((e for e in target.findall(qn("w:abstractNum")) if e.get(qn("w:abstractNumId")) == original.find(qn("w:abstractNumId")).get(qn("w:val"))), None)
            if _xml_bytes(original) == _xml_bytes(number) and _xml_bytes(original_abstract) == _xml_bytes(definition):
                continue
        simple = all(override.find(qn("w:lvl")) is None and all(e.tag == qn("w:startOverride") and e.get(qn("w:val")) == "1" for e in override)
                     for override in number.findall(qn("w:lvlOverride")))

        def matches(candidate):
            for level in levels:
                source = next((e for e in definition.findall(qn("w:lvl")) if e.get(qn("w:ilvl")) == level), None)
                chosen = next((e for e in candidate.findall(qn("w:lvl")) if e.get(qn("w:ilvl")) == level), None)
                if source is None or chosen is None: return False
                start = source.find(qn("w:start"))
                if start is not None and start.get(qn("w:val")) != "1": return False
                fmt = source.find(qn("w:numFmt")); other = chosen.find(qn("w:numFmt"))
                if fmt is None or other is None or fmt.get(qn("w:val")) != other.get(qn("w:val")): return False
                text, other_text = source.find(qn("w:lvlText")), chosen.find(qn("w:lvlText"))
                if fmt.get(qn("w:val")) != "bullet" and (text is None or other_text is None or text.get(qn("w:val")) != other_text.get(qn("w:val"))): return False
            return True
        candidate = next((e for e in target.findall(qn("w:abstractNum")) if matches(e)), None) if simple else None
        if candidate is None:
            # No compatible template list: keep the converter's list definition in this document only.
            new_id = add_definition(definition, number)
            report["resolutions"].append({"code": "list_numbering_preserved" if not simple else "list_definition_added", "numId": new_id})
        else:
            instance = XML.SubElement(target, qn("w:num")); instance.set(qn("w:numId"), str(next_id))
            child(instance, "w:abstractNumId", candidate.get(qn("w:abstractNumId")))
            override = XML.SubElement(instance, qn("w:lvlOverride")); override.set(qn("w:ilvl"), "0")
            child(override, "w:startOverride", "1")
            new_id = str(next_id); next_id += 1
        for _, location, _ in locations: location.set(qn("w:val"), new_id)
    contents["word/numbering.xml"] = XML.tostring(target, encoding="UTF-8", xml_declaration=True)


def normalize_generated_docx(path, template, language=None):
    """Normalize only a staged converter result, never the protected template.

    Returns a report of every automatic resolution so the user can request another.
    """
    report = {"resolutions": [], "addedStyles": [], "mappedStyles": []}
    with zipfile.ZipFile(path) as archive:
        contents = {entry.filename: archive.read(entry) for entry in archive.infolist()}
    roots = {name: XML.fromstring(data, PARSER) for name, data in contents.items() if STYLED_PART.fullmatch(name)}
    if template is not None:
        with zipfile.ZipFile(template) as reference:
            styles_data = reference.read("word/styles.xml")
            numbering_data = reference.read("word/numbering.xml") if "word/numbering.xml" in reference.namelist() else None
            _restore_layout(contents, roots, reference, report)
        styles = _Styles(styles_data, contents.get("word/styles.xml"), report)
        for root in roots.values():
            for tag, kind in STYLE_KINDS.items():
                for node in root.iter(qn(tag)):
                    if node.get(qn("w:val")):
                        node.set(qn("w:val"), styles.resolve(node.get(qn("w:val")), kind))
        contents["word/styles.xml"] = (XML.tostring(styles.root, encoding="UTF-8", xml_declaration=True, standalone=True)
                                       if styles.changed else styles_data)
        if report["addedStyles"]:
            report["resolutions"].append({"code": "styles_added", "styles": [s["name"] for s in report["addedStyles"]]})
        if report["mappedStyles"]:
            report["resolutions"].append({"code": "styles_mapped", "styles": [f'{s["from"]}->{s["toName"]}' for s in report["mappedStyles"]]})
        _resolve_numbering(contents, roots, numbering_data, report)
    for name, root in roots.items():
        # Header/footer layout stays under strict template comparison. Only
        # equivalent style IDs are restored there, without bidi/content edits.
        if CONTENT.fullmatch(name):
            before = "".join(n.text or "" for n in root.iter(qn("w:t")))
            backup = deepcopy(root)
            if language is None:
                directional_runs(root)
            else:
                directional_runs(root, language)
            if "".join(n.text or "" for n in root.iter(qn("w:t"))) != before:
                roots[name] = root = backup
                report["resolutions"].append({"code": "directionality_skipped", "part": name})
        contents[name] = XML.tostring(root, encoding="UTF-8", xml_declaration=True)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in contents.items(): archive.writestr(name, data)
    return report
