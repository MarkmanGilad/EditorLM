"""Local image recognition primitives. No source registration or review policy."""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from functools import wraps

class ImageOcrError(RuntimeError):
    pass

def _ocr_errors(operation):
    @wraps(operation)
    def call(*args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except ImageOcrError:
            raise
        except Exception as error:
            raise ImageOcrError(str(error)) from error
    return call


def clean(value):
    return re.sub(r"\s+", " ", str(value)).strip()

@_ocr_errors
def _invoke_tesseract(command, tessdata, arguments, cwd=None):
    result = subprocess.run(
        command + arguments,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env={**os.environ, "TESSDATA_PREFIX": str(tessdata)},
        cwd=str(cwd) if cwd else None,
    )
    if result.returncode != 0:
        detail = clean(result.stderr or result.stdout)[:500]
        raise ImageOcrError(f"Tesseract OCR failed: {detail or 'unknown error'}")
    return result


@_ocr_errors
def run_tesseract(command, tessdata, arguments, cwd=None, invoke=None):
    invoke = invoke or _invoke_tesseract
    # Tesseract's Windows file APIs do not reliably support long paths, even
    # when Python can create the artifact directories. Keep final paths intact;
    # stage only this invocation's input/output in the project's temporary area.
    image_path = Path(cwd or Path.cwd()) / arguments[0]
    output_base = None if arguments[1] == "stdout" else Path(cwd or Path.cwd()) / arguments[1]
    paths = [image_path, *([output_base] if output_base else [])]
    if sys.platform != "win32" or all(len(str(value.resolve())) < 240 for value in paths):
        return invoke(command, tessdata, arguments, cwd)
    temporary_root = Path(cwd or Path.cwd()) / ".editorlm" / "tmp"
    temporary_root.mkdir(parents=True, exist_ok=True)
    # Windows may briefly retain a handle after Tesseract exits. Cleanup must
    # not replace the engine's result/error; orientation failures are recoverable.
    with tempfile.TemporaryDirectory(prefix="ocr-", dir=temporary_root, ignore_cleanup_errors=True) as temporary:
        stage = Path(temporary)
        if len(str(stage / "input.png")) >= 240:
            raise ImageOcrError("The project path is too long for the installed Windows OCR engine. Use a shorter project path.")
        shutil.copyfile(image_path, stage / "input.png")
        staged_arguments = ["input.png", "stdout" if output_base is None else "output", *arguments[2:]]
        result = invoke(command, tessdata, staged_arguments, stage)
        if output_base is not None:
            for suffix in (".txt", ".tsv"):
                generated = stage / ("output" + suffix)
                if generated.is_file():
                    shutil.copyfile(generated, output_base.with_suffix(suffix))
        return result


def relative_tesseract_path(project_root, path):
    try:
        return str(path.relative_to(project_root))
    except ValueError:
        return str(path)


def orient_image(project_root, image, image_path, command, tessdata, run=None):
    run = run or run_tesseract
    try:
        result = run(command, tessdata, [
            relative_tesseract_path(project_root, image_path), "stdout", "--tessdata-dir", str(tessdata),
            "-l", "osd", "--psm", "0",
        ], project_root)
        match = re.search(r"Rotate:\s*(0|90|180|270)", result.stdout + "\n" + result.stderr)
        rotation = int(match.group(1)) if match else 0
        if rotation:
            image = image.rotate(-rotation, expand=True)
            image.save(image_path, format="PNG")
        return image, rotation
    except RuntimeError:
        return image, 0


@_ocr_errors
def parse_tsv(path):
    words = []
    if not path.is_file():
        return words
    with path.open("r", encoding="utf-8-sig", errors="replace") as handle:
        next(handle, None)
        for line in handle:
            fields = line.rstrip("\r\n").split("\t", 11)
            if len(fields) != 12 or fields[0] != "5":
                continue
            text = clean(fields[11])
            if not text:
                continue
            try:
                confidence = float(fields[10])
                left, top, width, height = map(int, fields[6:10])
            except ValueError:
                continue
            if confidence < 0:
                continue
            words.append({
                "text": text,
                "confidence": confidence,
                "bbox": {"left": left, "top": top, "width": width, "height": height},
            })
    return words


@_ocr_errors
def ocr_image(project_root, image_path, raw_base, command, tessdata, languages, run=None):
    run = run or run_tesseract
    raw_base.parent.mkdir(parents=True, exist_ok=True)
    run(command, tessdata, [
        relative_tesseract_path(project_root, image_path), relative_tesseract_path(project_root, raw_base), "--tessdata-dir", str(tessdata),
        "-l", languages, "--oem", "1", "--psm", "3", "txt", "tsv",
    ], project_root)
    text_path = raw_base.with_suffix(".txt")
    tsv_path = raw_base.with_suffix(".tsv")
    if not text_path.is_file() or not tsv_path.is_file():
        raise ImageOcrError("Tesseract did not create the required text and TSV artifacts.")
    return text_path.read_text(encoding="utf-8", errors="replace"), parse_tsv(tsv_path)


