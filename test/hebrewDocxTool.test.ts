import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);

test("Hebrew DOCX tool preserves styles, emits bidi runs, and restarts native lists", async () => {
  const root = await mkdtemp(join(tmpdir(), "editorlm-hebrew-docx-"));
  const template = join("resources", "templates", "defaults", "Hebrew-Template.docx");
  const output = join(root, "output.docx");
  const tool = join(root, "build_hebrew_docx.py");
  const driver = join(root, "exercise.py");
  const templateBytes = await readFile(template);

  try {
    await copyFile(template, output);
    await copyFile(join("resources", "project-shell", "tools", "build_hebrew_docx.py"), tool);
    await writeFile(driver, String.raw`
import json
import sys
import zipfile
import xml.etree.ElementTree as ET

sys.path.insert(0, sys.argv[1])
from build_hebrew_docx import (
    add_markdown,
    open_template,
    validate_filename_fields,
    validate_structure,
    verify_markdown_content,
)
from docx import Document
from docx.oxml.ns import qn

template_path, output_path = sys.argv[2], sys.argv[3]
document = open_template(output_path)
validate_filename_fields(document)
markdown = """# כותרת בדיקה
כאב עם MRI באזור D5-D6:
‏Reference, MRI — D5-D6
- פריט תבליט
1. פריט ראשון
2. פריט שני

1. רשימה חדשה
2. פריט נוסף
"""
created = add_markdown(document, markdown)
try:
    add_markdown(document, "פסקה עם **הדגשה**")
    inline_markup_rejected = False
except ValueError:
    inline_markup_rejected = True
try:
    verify_markdown_content("טקסט שונה", created)
    mismatch_rejected = False
except ValueError:
    mismatch_rejected = True
first_list = created[4]._p.pPr.find(qn("w:numPr")).find(qn("w:numId")).get(qn("w:val"))
second_list = created[6]._p.pPr.find(qn("w:numPr")).find(qn("w:numId")).get(qn("w:val"))
document.save(output_path)
validate_structure(template_path, output_path)

invalid_path = output_path + ".invalid.docx"
invalid = Document(output_path)
invalid.styles["Normal"].font.bold = True
invalid.save(invalid_path)
try:
    validate_structure(template_path, invalid_path)
    structural_change_rejected = False
except ValueError:
    structural_change_rejected = True

def direct_value(paragraph, tag):
    ppr = paragraph._p.pPr
    element = ppr.find(qn(tag)) if ppr is not None else None
    return element.get(qn("w:val")) if element is not None else None

paragraphs = []
for paragraph in created:
    paragraphs.append({
        "style": paragraph.style.name,
        "bidi": direct_value(paragraph, "w:bidi"),
        "jc": direct_value(paragraph, "w:jc"),
        "numId": (
            paragraph._p.pPr.find(qn("w:numPr")).find(qn("w:numId")).get(qn("w:val"))
            if paragraph._p.pPr is not None and paragraph._p.pPr.find(qn("w:numPr")) is not None
            else None
        ),
        "runs": [{
            "text": run.text,
            "rtl": run._element.rPr.find(qn("w:rtl")).get(qn("w:val")),
            "lang": run._element.rPr.find(qn("w:lang")).get(qn("w:val")),
        } for run in paragraph.runs],
    })

namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
def package_data(path):
    with zipfile.ZipFile(path) as package:
        styles = ET.tostring(ET.fromstring(package.read("word/styles.xml")))
        numbering = ET.fromstring(package.read("word/numbering.xml"))
    abstract = []
    for item in numbering.findall("w:abstractNum", namespace):
        abstract.append((
            item.get(qn("w:abstractNumId")),
            [value.get(qn("w:val")) for value in item.findall(".//w:numFmt", namespace)],
        ))
    starts = {}
    for item in numbering.findall("w:num", namespace):
        num_id = item.get(qn("w:numId"))
        start = item.find("w:lvlOverride/w:startOverride", namespace)
        if start is not None:
            starts[num_id] = start.get(qn("w:val"))
    return styles, abstract, starts

template_styles, template_abstract, _ = package_data(template_path)
output_styles, output_abstract, output_starts = package_data(output_path)

field_state = []
with zipfile.ZipFile(template_path) as package:
    for name in package.namelist():
        if not (name.startswith("word/header") or name.startswith("word/footer")) or not name.endswith(".xml"):
            continue
        root = ET.fromstring(package.read(name))
        for paragraph in root.findall(".//w:p", namespace):
            instruction = "".join(node.text or "" for node in paragraph.findall(".//w:instrText", namespace))
            if "FILENAME" not in instruction.upper():
                continue
            ppr = paragraph.find("w:pPr", namespace)
            bidi = ppr.find("w:bidi", namespace) if ppr is not None else None
            alignment = ppr.find("w:jc", namespace) if ppr is not None else None
            active_rtl = [node for node in paragraph.findall(".//w:rtl", namespace) if node.get(qn("w:val"), "1") != "0"]
            field_state.append({
                "bidi": bidi.get(qn("w:val")) if bidi is not None else None,
                "jc": alignment.get(qn("w:val")) if alignment is not None else None,
                "activeRtl": len(active_rtl),
            })
print(json.dumps({
    "paragraphs": paragraphs,
    "firstList": str(first_list),
    "secondList": str(second_list),
    "stylesUnchanged": template_styles == output_styles,
    "abstractNumberingUnchanged": template_abstract == output_abstract,
    "starts": output_starts,
    "texts": [paragraph.text for paragraph in created],
    "fieldState": field_state,
    "mismatchRejected": mismatch_rejected,
    "inlineMarkupRejected": inline_markup_rejected,
    "structuralChangeRejected": structural_change_rejected,
}, ensure_ascii=False))
`, "utf8");

    const { stdout } = await execFileAsync("python", [driver, root, template, output], {
      encoding: "utf8",
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(stdout) as {
      paragraphs: Array<{
        style: string;
        bidi: string | null;
        jc: string | null;
        numId: string | null;
        runs: Array<{ text: string; rtl: string; lang: string }>;
      }>;
      firstList: string;
      secondList: string;
      stylesUnchanged: boolean;
      abstractNumberingUnchanged: boolean;
      starts: Record<string, string>;
      texts: string[];
      fieldState: Array<{ bidi: string | null; jc: string | null; activeRtl: number }>;
      mismatchRejected: boolean;
      inlineMarkupRejected: boolean;
      structuralChangeRejected: boolean;
    };

    assert.equal(result.stylesUnchanged, true);
    assert.equal(result.abstractNumberingUnchanged, true);
    assert.notEqual(result.firstList, result.secondList);
    assert.equal(result.starts[result.firstList], "1");
    assert.equal(result.starts[result.secondList], "1");
    assert.equal(result.paragraphs[0].style, "Heading 1");
    assert.equal(result.paragraphs[0].jc, null);
    assert.equal(result.paragraphs[0].bidi, "1");
    assert.equal(result.paragraphs[2].bidi, "0");
    assert.equal(result.paragraphs[2].runs.some((run) => run.text.includes("\u200f")), false);
    assert.ok(result.paragraphs[1].runs.some((run) => run.rtl === "1" && run.lang === "he-IL"));
    assert.ok(result.paragraphs[1].runs.some((run) => run.rtl === "0" && run.lang === "en-US"));
    assert.equal(result.paragraphs[3].numId === null, false);
    assert.equal(result.paragraphs[4].numId, result.firstList);
    assert.equal(result.paragraphs[5].numId, result.firstList);
    assert.equal(result.paragraphs[6].numId, result.secondList);
    assert.equal(result.paragraphs[7].numId, result.secondList);
    assert.deepEqual(result.texts, [
      "כותרת בדיקה",
      "כאב עם MRI באזור D5-D6:",
      "Reference, MRI — D5-D6",
      "פריט תבליט",
      "פריט ראשון",
      "פריט שני",
      "רשימה חדשה",
      "פריט נוסף",
    ]);
    assert.equal(result.texts.some((text) => /^[-*+] |^\d+[.)] /.test(text)), false);
    assert.deepEqual(result.fieldState, [{ bidi: "0", jc: "left", activeRtl: 0 }]);
    assert.equal(result.mismatchRejected, true);
    assert.equal(result.inlineMarkupRejected, true);
    assert.equal(result.structuralChangeRejected, true);
    assert.deepEqual(await readFile(template), templateBytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Hebrew DOCX tool rejects missing numbering definitions", async () => {
  const script = await readFile(join("resources", "project-shell", "tools", "build_hebrew_docx.py"), "utf8");
  assert.match(script, /Do not invent one; ask the user to select or update the template/);
  assert.match(script, /requested abstract numbering definition is not in the template/);
  assert.doesNotMatch(script, /OxmlElement\("w:abstractNum"\)/);
});
