"""Reproducible group-07 RTF comparison; reports gaps, never certifies a renderer.

Run with an already available --pandoc executable. No installation or network.
Successful execution means the comparison ran, not that either route is faithful.
"""
import argparse
import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile


FIXTURE = br"""{\rtf1\ansi\ansicpg1255
{\header Header evidence}
{\footer Footer evidence}
Body evidence\par
Hebrew: \'f9\'ec\'e5\'ed\par
Unicode: \u1488?\u1489?\u1490?\par
Before note{\footnote Footnote evidence}After note\par
{\*\annotation Annotation evidence}
{\field{\*\fldinst DATE}{\fldrslt Field result evidence}}\par
{\object{\*\objclass Package}{\*\objdata 01020304}}
Last body evidence}
"""
EXPECTED = {
    "body": "Body evidence",
    "header": "Header evidence",
    "footer": "Footer evidence",
    "hebrew_code_page": "שלום",
    "hebrew_unicode": "אבג",
    "footnote": "Footnote evidence",
    "annotation": "Annotation evidence",
    "field_result": "Field result evidence",
    "after_note": "After note",
    "last_body": "Last body evidence",
}


def inspect_text(text, entries=None):
    lines = text.splitlines()
    found = {}
    for label, token in EXPECTED.items():
        found[label] = {
            "present": token in text,
            "locations": [e["sourceLocation"] for e in entries or []
                          if token in "\n".join(lines[e["parsedTextLineStart"] - 1:e["parsedTextLineEnd"]])],
        }
    return {"text": text, "expected_content": found,
            "missing": [label for label, result in found.items() if not result["present"]]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pandoc", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    tools = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
    sys.path.insert(0, str(tools))
    extract = runpy.run_path(str(tools / "extract-source.py"))["extract_rtf"]
    version = subprocess.run([str(args.pandoc), "--version"], capture_output=True,
                             text=True, encoding="utf-8", check=True, timeout=30).stdout.splitlines()[0]
    with tempfile.TemporaryDirectory(prefix="editorlm-rtf-comparison-") as directory:
        source = Path(directory) / "evidence.rtf"
        source.write_bytes(FIXTURE)
        original_hash = hashlib.sha256(FIXTURE).hexdigest()
        text, entries = extract(source)
        alternative = subprocess.run([str(args.pandoc), "-f", "rtf", "-t", "plain", str(source)],
                                     capture_output=True, text=True, encoding="utf-8", timeout=30)
        assert hashlib.sha256(source.read_bytes()).hexdigest() == original_hash, "Source modified"
        report = {
            "fixture_sha256": original_hash,
            "fixture_rtf": FIXTURE.decode("ascii"),
            "original_unchanged": True,
            "managed_parser": {**inspect_text(text, entries), "entries": entries},
            "available_converter": {"version": version, "executable": str(args.pandoc),
                                    "exit_code": alternative.returncode, "stderr": alternative.stderr,
                                    **inspect_text(alternative.stdout)},
            "limitations": ["Synthetic fixture only; no visual or rendered-page verification.",
                            "Converter plain text supplies no original-source location map.",
                            "Embedded object bytes must remain an explicit coverage gap; they are not body text."],
        }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"managed_missing": report["managed_parser"]["missing"],
                      "converter_missing": report["available_converter"]["missing"],
                      "converter_exit": alternative.returncode, "report": str(args.output)}))


if __name__ == "__main__":
    main()
