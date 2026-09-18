"""Read-only DOCX validation shared by the active delivery path.

Template comparison preserves the original managed structural contract. This
module never creates document content or treats a structural pass as visual QA.
"""
import hashlib
import re
import zipfile
import xml.etree.ElementTree as ET
from docx import Document
from docx.oxml.ns import qn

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
    # ZIP/XML serializers may reorder attributes or pretty-print element-only
    # content. Compare XML structure, preserving significant text and order.
    if element is None:
        return None
    preserve = element.tag in (qn("w:t"), qn("w:instrText")) or element.get("{http://www.w3.org/XML/1998/namespace}space") == "preserve"
    text = element.text if preserve or (element.text or "").strip() else None
    tail = element.tail if (element.tail or "").strip() else None
    return (element.tag, tuple(sorted(element.attrib.items())), text, tail,
            tuple(_xml_bytes(child) for child in element))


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


def _style_chain(styles, style_id):
    seen = set()
    while style_id:
        if style_id in seen:
            raise ValueError("DOCX style inheritance contains a cycle")
        seen.add(style_id)
        style = styles.get(style_id)
        if style is None:
            raise ValueError("DOCX refers to a missing style: " + style_id)
        yield style
        parent = style.find(qn("w:basedOn"))
        style_id = parent.get(qn("w:val")) if parent is not None else None


def _property(nodes, prop):
    for node in nodes:
        if node is not None:
            found = node.find(qn(prop))
            if found is not None:
                return found
    return None


def _enabled(node):
    return node is not None and node.get(qn("w:val"), "1").lower() not in ("0", "false", "off")


def inspect_docx_text_properties(package):
    """Check native-list references and effective RTL metadata, including cells.

    This inspects declared properties. Layout, glyph order and appearance still
    require visual review. A failed check never rewrites an external document.
    """
    styles_root = _package_xml(package, "word/styles.xml")
    styles = {e.get(qn("w:styleId")): e for e in (styles_root if styles_root is not None else []) if e.tag == qn("w:style")}
    default = next((key for key, e in styles.items() if e.get(qn("w:type")) == "paragraph" and e.get(qn("w:default")) in ("1", "true")), None)
    defaults = styles_root.find(qn("w:docDefaults")) if styles_root is not None else None
    default_p = defaults.find(qn("w:pPrDefault") + "/" + qn("w:pPr")) if defaults is not None else None
    default_r = defaults.find(qn("w:rPrDefault") + "/" + qn("w:rPr")) if defaults is not None else None
    numbering = _package_xml(package, "word/numbering.xml")
    numbers = {e.get(qn("w:numId")): e for e in (numbering if numbering is not None else []) if e.tag == qn("w:num")}
    abstracts = {e.get(qn("w:abstractNumId")): e for e in (numbering if numbering is not None else []) if e.tag == qn("w:abstractNum")}
    direction_errors = []
    for name in package.namelist():
        if not re.fullmatch(r"word/(document|header\d+|footer\d+|footnotes|endnotes|comments)\.xml", name):
            continue
        root = ET.fromstring(package.read(name))
        for index, paragraph in enumerate(root.iter(qn("w:p")), 1):
            ppr = paragraph.find(qn("w:pPr"))
            style_ref = ppr.find(qn("w:pStyle")) if ppr is not None else None
            style_id = style_ref.get(qn("w:val")) if style_ref is not None else default
            chain = list(_style_chain(styles, style_id))
            paragraph_properties = [ppr] + [e.find(qn("w:pPr")) for e in chain] + [default_p]
            num_pr = _property(paragraph_properties, "w:numPr")
            if num_pr is not None:
                num_ref = num_pr.find(qn("w:numId"))
                if num_ref is not None and num_ref.get(qn("w:val")) != "0":
                    number = numbers.get(num_ref.get(qn("w:val")))
                    abstract_ref = number.find(qn("w:abstractNumId")) if number is not None else None
                    abstract = abstracts.get(abstract_ref.get(qn("w:val"))) if abstract_ref is not None else None
                    if abstract is None:
                        raise ValueError(f"Missing native numbering definition at {name} paragraph {index}")
                    level = num_pr.find(qn("w:ilvl"))
                    level_id = level.get(qn("w:val")) if level is not None else "0"
                    if not any(e.get(qn("w:ilvl")) == level_id for e in abstract.findall(qn("w:lvl"))):
                        raise ValueError(f"Missing native numbering level at {name} paragraph {index}")
            text = "".join(e.text or "" for e in paragraph.iter(qn("w:t")))
            instructions = "".join(e.text or "" for e in paragraph.iter(qn("w:instrText")))
            if "FILENAME" in instructions.upper():
                continue  # Technical filename fields have their own required LTR check.
            if not re.search(r"[\u0590-\u05ff\ufb1d-\ufb4f]", text):
                continue
            location = f"{name} paragraph {index}"
            if not _enabled(_property(paragraph_properties, "w:bidi")):
                direction_errors.append(location + ": Hebrew paragraph lacks effective bidi")
            for run in paragraph.iter(qn("w:r")):
                content = "".join(e.text or "" for e in run.iter(qn("w:t")))
                if not content.strip():
                    continue
                rpr = run.find(qn("w:rPr"))
                run_style = rpr.find(qn("w:rStyle")) if rpr is not None else None
                run_chain = list(_style_chain(styles, run_style.get(qn("w:val")))) if run_style is not None else []
                props = [rpr] + [e.find(qn("w:rPr")) for e in run_chain + chain] + [default_r]
                rtl = _property(props, "w:rtl")
                hebrew = re.search(r"[\u0590-\u05ff\ufb1d-\ufb4f]", content)
                latin = re.search(r"[A-Za-z]", content)
                if hebrew and not _enabled(rtl):
                    direction_errors.append(location + ": Hebrew run lacks effective rtl")
                if latin and (rtl is None or _enabled(rtl) or hebrew):
                    direction_errors.append(location + ": Latin text needs a separate LTR run")
                lang = _property(props, "w:lang")
                if hebrew and (lang is None or not any((lang.get(qn(attr)) or "").lower().startswith("he") for attr in ("w:val", "w:bidi"))):
                    direction_errors.append(location + ": Hebrew run lacks language metadata")
    return {"status": "failed" if direction_errors else "passed", "findings": direction_errors,
            "scope": "Declared paragraph/run bidi and language, including table cells; not rendered appearance"}


def inspect_docx_references(package, project_root=None, document_path=None):
    """Check package hyperlink identities; external targets need separate checks."""
    findings = []
    relationship_ns = "{http://schemas.openxmlformats.org/package/2006/relationships}"
    parts = {name: ET.fromstring(package.read(name)) for name in package.namelist()
             if re.fullmatch(r"word/(document|header\d+|footer\d+|footnotes|endnotes|comments)\.xml", name)}
    all_bookmarks = {e.get(qn("w:name")) for root in parts.values() for e in root.iter(qn("w:bookmarkStart"))}
    for name, root in parts.items():
        bookmarks = [e.get(qn("w:name")) for e in root.iter(qn("w:bookmarkStart"))]
        relationships = _package_xml(package, "word/_rels/" + name.split("/")[-1] + ".rels")
        by_id = {e.get("Id"): e for e in (relationships if relationships is not None else []) if e.tag == relationship_ns + "Relationship"}
        for link in root.iter(qn("w:hyperlink")):
            anchor, reference = link.get(qn("w:anchor")), link.get(qn("r:id"))
            if reference:
                relationship = by_id.get(reference)
                if relationship is None or not (relationship.get("Type") or "").endswith("/hyperlink"):
                    findings.append({"part": name, "reference": reference, "status": "broken", "reason": "Missing hyperlink relationship"})
                else:
                    from local_document_links import check_local_reference
                    findings.append({"part": name, **check_local_reference(project_root, document_path, relationship.get("Target"), anchor)})
            elif anchor:
                cross_part = not bookmarks.count(anchor) and anchor in all_bookmarks
                findings.append({"part": name, "reference": anchor,
                                 "status": "valid" if bookmarks.count(anchor) == 1 else "not_checked" if cross_part else "broken",
                                 "reason": "Unique in-part bookmark" if bookmarks.count(anchor) == 1 else "Cross-part bookmark navigation requires separate verification" if cross_part else "Missing or duplicate bookmark"})
            else:
                findings.append({"part": name, "status": "broken", "reason": "Hyperlink has no target"})
        instructions = [e.text or "" for e in root.iter(qn("w:instrText"))]
        instructions += [e.get(qn("w:instr"), "") for e in root.iter(qn("w:fldSimple"))]
        if "HYPERLINK" in "".join(instructions).upper():
            findings.append({"part": name, "status": "not_checked", "reason": "Field-based hyperlink requires separate inspection"})
    status = "failed" if any(f["status"] == "broken" for f in findings) else "not_checked" if any(f["status"] == "not_checked" for f in findings) else "passed"
    return {"status": status, "findings": findings, "scope": "Package hyperlinks, bookmarks and supported project-local targets; not evidence verification"}


def validate_docx(source, template=None, project_root=None, document_path=None):
    before = hashlib.sha256(source.read_bytes()).hexdigest()
    report = {"sourceSha256": before, "structure": {"status": "passed"},
              "template": {"status": "not_checked", "reason": "No template supplied" if template is None else "Structure validation must pass before template comparison"},
              "references": {"status": "not_checked"},
              "directionality": {"status": "not_checked"},
              "visual": {"status": "not_checked"}}
    try:
        with zipfile.ZipFile(source) as package:
            if sum(item.file_size for item in package.infolist()) > 128 * 1024 * 1024:
                raise ValueError("DOCX XML validation limit exceeded")
            if not {"word/document.xml", "[Content_Types].xml"} <= set(package.namelist()):
                raise ValueError("DOCX is missing required package parts")
            for name in package.namelist():
                if name.endswith((".xml", ".rels")):
                    ET.fromstring(package.read(name))
            report["directionality"] = inspect_docx_text_properties(package)
            report["references"] = inspect_docx_references(package, project_root, document_path or source)
        validate_filename_fields(Document(source))
    except (ValueError, KeyError, zipfile.BadZipFile, ET.ParseError) as error:
        report["structure"] = {"status": "failed", "reason": str(error)}
    if template is not None and report["structure"]["status"] == "passed":
        try:
            validate_structure(template, source)
            report["template"] = {"status": "passed"}
        except (ValueError, KeyError, zipfile.BadZipFile, ET.ParseError) as error:
            report["template"] = {"status": "failed", "reason": str(error)}
    if hashlib.sha256(source.read_bytes()).hexdigest() != before:
        raise ValueError("DOCX changed during validation")
    return report
