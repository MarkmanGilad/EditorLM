export function buildHebrewDocxTool(): string {
  return String.raw`"""EditorLM helpers for Hebrew and mixed Hebrew/English DOCX output.

Use only on a copied template. The helpers add explicit Word bidi/language
metadata to generated paragraphs and runs, and reuse numbering definitions
that already exist in the template.
"""

import re
import zipfile
import xml.etree.ElementTree as ET

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn


LTR_PHRASE_RE = re.compile(
    r"(?:[A-Za-z0-9][A-Za-z0-9./:%+&()'_-]*"
    r"(?:[ \t]+[A-Za-z0-9][A-Za-z0-9./:%+&()'_-]*)*)|[:;]"
)
BIDI_MARKS_RE = re.compile("[\u200e\u200f\u061c]")
HEBREW_RE = re.compile("[\u0590-\u05ff\ufb1d-\ufb4f]")
HEADING_RE = re.compile(r"^(#{1,3})[ \t]+(.+)$")
BULLET_RE = re.compile(r"^[ \t]*[-*+][ \t]+(.+)$")
NUMBERED_RE = re.compile(r"^[ \t]*\d+[.)][ \t]+(.+)$")
INLINE_MARKUP_RE = re.compile(
    r"(?:\*\*[^*\n]+\*\*)|(?:\x60{2}[^\x60\n]+\x60{2})|(?:\x60[^\x60\n]+\x60)|"
    r"(?:(?<!\*)\*[^*\n]+\*(?!\*))|(?:\[[^\]\n]+\]\([^)\n]+\))"
)


def open_template(template_path):
    """Open a copied template. Never pass the managed template original."""
    return Document(template_path)


def _replace_child(parent, tag):
    existing = parent.find(qn(tag))
    if existing is not None:
        parent.remove(existing)
    child = OxmlElement(tag)
    parent.append(child)
    return child


def set_paragraph_bidi(paragraph, rtl):
    ppr = paragraph._p.get_or_add_pPr()
    bidi = _replace_child(ppr, "w:bidi")
    bidi.set(qn("w:val"), "1" if rtl else "0")


def _add_run(paragraph, text, rtl):
    run = paragraph.add_run(text)
    rpr = run._element.get_or_add_rPr()
    rtl_el = _replace_child(rpr, "w:rtl")
    rtl_el.set(qn("w:val"), "1" if rtl else "0")
    lang = _replace_child(rpr, "w:lang")
    lang.set(qn("w:val"), "he-IL" if rtl else "en-US")
    lang.set(qn("w:bidi"), "he-IL")
    return run


def add_directional_text(paragraph, text):
    """Add explicit RTL/LTR runs; return whether Hebrew text occurred."""
    text = BIDI_MARKS_RE.sub("", text)
    has_hebrew = HEBREW_RE.search(text) is not None
    position = 0
    for match in LTR_PHRASE_RE.finditer(text):
        if match.start() > position:
            _add_run(paragraph, text[position:match.start()], rtl=True)
        _add_run(paragraph, match.group(0), rtl=False)
        position = match.end()
    if position < len(text):
        _add_run(paragraph, text[position:], rtl=True)
    return has_hebrew


def apply_numbering(paragraph, num_id):
    ppr = paragraph._p.get_or_add_pPr()
    existing = ppr.find(qn("w:numPr"))
    if existing is not None:
        ppr.remove(existing)
    num_pr = OxmlElement("w:numPr")
    ilvl = OxmlElement("w:ilvl")
    ilvl.set(qn("w:val"), "0")
    num = OxmlElement("w:numId")
    num.set(qn("w:val"), str(num_id))
    num_pr.extend([ilvl, num])
    ppr.append(num_pr)


def write_paragraph(paragraph, text, *, list_num_id=None):
    """Populate an existing paragraph, including one in a table cell."""
    if paragraph.text or paragraph.runs:
        raise ValueError("Target paragraph must be empty before writing.")
    if list_num_id is not None:
        apply_numbering(paragraph, list_num_id)
    has_hebrew = add_directional_text(paragraph, text)
    set_paragraph_bidi(paragraph, rtl=has_hebrew)
    return paragraph


def add_paragraph(document, text, *, style=None, list_num_id=None):
    """Add a style-preserving paragraph with explicit bidi and numbering."""
    paragraph = document.add_paragraph(style=style)
    return write_paragraph(paragraph, text, list_num_id=list_num_id)


def discover_list_num_ids(document):
    """Return existing template bullet and decimal numIds; never invent them."""
    numbering = document.part.numbering_part.element
    formats = {}
    for element in numbering.findall(qn("w:abstractNum")):
        abstract_id = element.get(qn("w:abstractNumId"))
        level = element.find(qn("w:lvl"))
        num_format = level.find(qn("w:numFmt")) if level is not None else None
        formats[abstract_id] = num_format.get(qn("w:val")) if num_format is not None else None

    bullet_num_id = decimal_num_id = None
    for element in numbering.findall(qn("w:num")):
        abstract_ref = element.find(qn("w:abstractNumId"))
        if abstract_ref is None:
            continue
        num_id = element.get(qn("w:numId"))
        value = formats.get(abstract_ref.get(qn("w:val")))
        if value == "bullet" and bullet_num_id is None:
            bullet_num_id = num_id
        elif value == "decimal" and decimal_num_id is None:
            decimal_num_id = num_id

    if bullet_num_id is None or decimal_num_id is None:
        raise ValueError(
            "Template lacks an existing bullet or decimal numbering definition. "
            "Do not invent one; ask the user to select or update the template."
        )
    return bullet_num_id, decimal_num_id


def resolve_abstract_id(document, num_id):
    numbering = document.part.numbering_part.element
    for element in numbering.findall(qn("w:num")):
        if element.get(qn("w:numId")) == str(num_id):
            abstract_ref = element.find(qn("w:abstractNumId"))
            if abstract_ref is not None:
                return abstract_ref.get(qn("w:val"))
    raise ValueError(f"Numbering id {num_id} does not exist in the template.")


def new_numbered_list_instance(document, abstract_num_id):
    """Restart at 1 while reusing an existing template abstractNum."""
    numbering = document.part.numbering_part.element
    valid_abstract_ids = {
        element.get(qn("w:abstractNumId"))
        for element in numbering.findall(qn("w:abstractNum"))
    }
    if str(abstract_num_id) not in valid_abstract_ids:
        raise ValueError("The requested abstract numbering definition is not in the template.")

    existing_ids = [
        int(element.get(qn("w:numId")))
        for element in numbering.findall(qn("w:num"))
    ]
    new_id = max(existing_ids, default=0) + 1
    num = OxmlElement("w:num")
    num.set(qn("w:numId"), str(new_id))
    reference = OxmlElement("w:abstractNumId")
    reference.set(qn("w:val"), str(abstract_num_id))
    num.append(reference)
    override = OxmlElement("w:lvlOverride")
    override.set(qn("w:ilvl"), "0")
    start = OxmlElement("w:startOverride")
    start.set(qn("w:val"), "1")
    override.append(start)
    num.append(override)
    numbering.append(num)
    return new_id


def markdown_content_lines(markdown_text):
    """Return semantic line text after removing simple Markdown markers."""
    result = []
    for raw_line in markdown_text.splitlines():
        line = BIDI_MARKS_RE.sub("", raw_line).strip()
        if not line:
            continue
        match = HEADING_RE.match(line) or BULLET_RE.match(line) or NUMBERED_RE.match(line)
        result.append(match.group(match.lastindex) if match else line)
    return result


def verify_markdown_content(markdown_text, paragraphs):
    """Raise if generated paragraph text differs from the Markdown content."""
    expected = markdown_content_lines(markdown_text)
    actual = [paragraph.text for paragraph in paragraphs]
    if actual != expected:
        raise ValueError(
            "Generated DOCX text does not match the Markdown source: "
            f"expected {expected!r}, got {actual!r}."
        )
    return True


def add_markdown(document, markdown_text, *, styles=None):
    """Add simple headings, body text, bullets, and numbered lists safely."""
    if INLINE_MARKUP_RE.search(markdown_text):
        raise ValueError(
            "Simple Markdown contains unsupported inline emphasis, code, or links. "
            "Use a template-aware custom writer with existing character styles; "
            "never insert Markdown markers as visible text."
        )
    style_map = {
        "heading1": "Heading 1",
        "heading2": "Heading 2",
        "heading3": "Heading 3",
        "body": "Normal",
        "bullet": "Normal",
        "numbered": "Normal",
    }
    if styles:
        style_map.update(styles)

    raw_lines = markdown_text.splitlines()
    content_lines = [line.strip() for line in raw_lines if line.strip()]
    needs_bullet = any(BULLET_RE.match(line) for line in content_lines)
    needs_numbering = any(NUMBERED_RE.match(line) for line in content_lines)
    bullet_id = decimal_id = None
    decimal_abstract_id = None
    if needs_bullet or needs_numbering:
        bullet_id, decimal_id = discover_list_num_ids(document)
    if needs_numbering:
        decimal_abstract_id = resolve_abstract_id(document, decimal_id)

    created = []
    numbered_instance = None
    previous_kind = None
    for raw_line in raw_lines:
        line = raw_line.strip()
        if not line:
            previous_kind = None
            continue
        heading = HEADING_RE.match(line)
        bullet = BULLET_RE.match(line)
        numbered = NUMBERED_RE.match(line)
        if heading:
            level = len(heading.group(1))
            created.append(add_paragraph(document, heading.group(2), style=style_map[f"heading{level}"]))
            kind = "heading"
        elif bullet:
            created.append(add_paragraph(document, bullet.group(1), style=style_map["bullet"], list_num_id=bullet_id))
            kind = "bullet"
        elif numbered:
            if previous_kind != "numbered":
                numbered_instance = new_numbered_list_instance(document, decimal_abstract_id)
            created.append(add_paragraph(document, numbered.group(1), style=style_map["numbered"], list_num_id=numbered_instance))
            kind = "numbered"
        else:
            created.append(add_paragraph(document, line, style=style_map["body"]))
            kind = "body"
        previous_kind = kind

    verify_markdown_content(markdown_text, created)
    return created


def validate_filename_fields(document):
    """Require technical FILENAME fields to remain explicitly LTR and left."""
    problems = []
    seen_parts = set()
    for section in document.sections:
        for container in (section.header, section.footer):
            part_name = str(container.part.partname)
            if part_name in seen_parts:
                continue
            seen_parts.add(part_name)
            for paragraph in container.paragraphs:
                instructions = "".join(
                    element.text or ""
                    for element in paragraph._p.iter(qn("w:instrText"))
                )
                if "FILENAME" not in instructions.upper():
                    continue
                ppr = paragraph._p.pPr
                bidi = ppr.find(qn("w:bidi")) if ppr is not None else None
                alignment = ppr.find(qn("w:jc")) if ppr is not None else None
                has_rtl_run = any(
                    run._element.rPr is not None
                    and run._element.rPr.find(qn("w:rtl")) is not None
                    and run._element.rPr.find(qn("w:rtl")).get(qn("w:val"), "1") != "0"
                    for run in paragraph.runs
                )
                if (
                    bidi is None or bidi.get(qn("w:val")) != "0"
                    or alignment is None or alignment.get(qn("w:val")) != "left"
                    or has_rtl_run
                ):
                    problems.append(part_name)
    if problems:
        raise ValueError(
            "Template FILENAME field is not explicitly LTR and left-aligned: "
            + ", ".join(sorted(set(problems)))
        )
    return True


def _package_xml(package, name):
    try:
        return ET.fromstring(package.read(name))
    except KeyError:
        return None


def _xml_bytes(element):
    return ET.tostring(element, encoding="utf-8") if element is not None else None


def _numbering_map(root, tag, id_attribute):
    if root is None:
        return {}
    return {
        element.get(qn(id_attribute)): _xml_bytes(element)
        for element in root.findall(qn(tag))
    }


def validate_structure(template_path, output_path):
    """Reject template-structure changes outside permitted list instances."""
    problems = []
    with zipfile.ZipFile(template_path) as template, zipfile.ZipFile(output_path) as output:
        for name in ("word/styles.xml",):
            if _xml_bytes(_package_xml(template, name)) != _xml_bytes(_package_xml(output, name)):
                problems.append(f"changed {name}")

        template_names = set(template.namelist())
        output_names = set(output.namelist())
        protected_names = {
            name for name in template_names | output_names
            if name.startswith("word/theme/")
            or re.fullmatch(r"word/(?:header|footer)\d+\.xml", name)
            or re.fullmatch(r"word/_rels/(?:header|footer)\d+\.xml\.rels", name)
        }
        for name in sorted(protected_names):
            if _xml_bytes(_package_xml(template, name)) != _xml_bytes(_package_xml(output, name)):
                problems.append(f"changed {name}")

        template_document = _package_xml(template, "word/document.xml")
        output_document = _package_xml(output, "word/document.xml")
        template_sections = [
            _xml_bytes(element) for element in template_document.findall(".//" + qn("w:sectPr"))
        ] if template_document is not None else []
        output_sections = [
            _xml_bytes(element) for element in output_document.findall(".//" + qn("w:sectPr"))
        ] if output_document is not None else []
        if template_sections != output_sections:
            problems.append("changed section layout")

        template_numbering = _package_xml(template, "word/numbering.xml")
        output_numbering = _package_xml(output, "word/numbering.xml")
        template_abstract = _numbering_map(template_numbering, "w:abstractNum", "w:abstractNumId")
        output_abstract = _numbering_map(output_numbering, "w:abstractNum", "w:abstractNumId")
        if template_abstract != output_abstract:
            problems.append("changed abstract numbering definitions")

        template_nums = _numbering_map(template_numbering, "w:num", "w:numId")
        output_nums = _numbering_map(output_numbering, "w:num", "w:numId")
        for num_id, value in template_nums.items():
            if output_nums.get(num_id) != value:
                problems.append(f"changed template numbering instance {num_id}")
        for num_id in output_nums.keys() - template_nums.keys():
            element = next(
                item for item in output_numbering.findall(qn("w:num"))
                if item.get(qn("w:numId")) == num_id
            )
            children = list(element)
            abstract_ref = element.find(qn("w:abstractNumId"))
            overrides = element.findall(qn("w:lvlOverride"))
            valid_override = (
                len(overrides) == 1
                and overrides[0].get(qn("w:ilvl")) == "0"
                and len(list(overrides[0])) == 1
                and overrides[0].find(qn("w:startOverride")) is not None
                and overrides[0].find(qn("w:startOverride")).get(qn("w:val")) == "1"
            )
            if (
                len(children) != 2
                or abstract_ref is None
                or abstract_ref.get(qn("w:val")) not in template_abstract
                or not valid_override
            ):
                problems.append(f"invalid new numbering instance {num_id}")

    if problems:
        raise ValueError("DOCX structure differs from the template: " + "; ".join(problems))
    return True
`;
}
