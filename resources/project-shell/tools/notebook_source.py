"""Extract stored notebook content without executing cells or active output."""
import base64
import binascii
import json
import re

from visual_source_contract import VisualAssets, SCHEMA_VERSION, valid_visual_map

DEFAULT_LIMITS = {"max_output_lines": 2000, "max_output_bytes": 256000, "max_total_output_bytes": 2000000}
MAX_LIMITS = {"max_output_lines": 1000000, "max_output_bytes": 64000000, "max_total_output_bytes": 128000000}
MAX_ASSET_BYTES = 32000000


def output_limits(value=None):
    if value is None:
        return dict(DEFAULT_LIMITS)
    if not isinstance(value, dict) or set(value) - set(DEFAULT_LIMITS):
        raise ValueError("Invalid notebook_output_limits fields.")
    result = dict(DEFAULT_LIMITS)
    for name, limit in value.items():
        if type(limit) is not int or not 0 < limit <= MAX_LIMITS[name]:
            raise ValueError("Invalid notebook output limit.")
        result[name] = limit
    return result


def text_value(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list) and all(isinstance(part, str) for part in value):
        return "".join(value)
    raise ValueError("Notebook text must be a string or string array.")


def decode_image(value, mime):
    raw = text_value(value)
    if mime == "image/svg+xml":
        data = raw.encode("utf-8")
    else:
        # Notebook base64 is allowed to contain line wrapping, not arbitrary junk.
        raw = re.sub(r"\s", "", raw)
        if len(raw) > (MAX_ASSET_BYTES + 2) // 3 * 4:
            raise ValueError("Notebook image exceeds the decoded asset limit.")
        try:
            data = base64.b64decode(raw, validate=True)
        except binascii.Error as error:
            raise ValueError("Invalid notebook image encoding.") from error
    if not data or len(data) > MAX_ASSET_BYTES:
        raise ValueError("Notebook image exceeds the decoded asset limit.")
    if mime == "image/png" and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Notebook PNG signature mismatch.")
    if mime == "image/jpeg" and not data.startswith(b"\xff\xd8\xff"):
        raise ValueError("Notebook JPEG signature mismatch.")
    return data


def extract_notebook(path, limits=None):
    limits = output_limits(limits)
    with path.open(encoding="utf-8-sig") as stream:
        notebook = json.load(stream)
    if (not isinstance(notebook, dict) or type(notebook.get("nbformat")) is not int
            or notebook["nbformat"] != 4 or not isinstance(notebook.get("cells"), list)):
        raise ValueError("Expected an nbformat 4 notebook with cells.")
    lines, entries, assets, warnings = [], [], VisualAssets(), []
    remaining = limits["max_total_output_bytes"]
    metadata = notebook.get("metadata", {})
    if not isinstance(metadata, dict):
        raise ValueError("Invalid notebook metadata.")
    colab = metadata.get("colab", {})
    title = colab.get("name", path.name) if isinstance(colab, dict) else path.name
    if not isinstance(title, str) or not title.strip():
        title = path.name
    lines.append("# " + " ".join(title.split())[:256])
    language = metadata.get("language_info", {}).get("name", "") if isinstance(metadata.get("language_info", {}), dict) else ""
    if not isinstance(language, str) or not re.fullmatch(r"[A-Za-z0-9_+-]{0,40}", language):
        language = ""

    def append(text, location, kind):
        if not text:
            return
        if lines:
            lines.append("")
        start = len(lines) + 1
        lines.extend(text.splitlines())
        entries.append({**location, "kind": kind, "parsedTextLineStart": start,
                        "parsedTextLineEnd": len(lines)})

    def image(bundle, location):
        if not isinstance(bundle, dict):
            raise ValueError("Invalid notebook MIME bundle.")
        for mime in ("image/png", "image/jpeg", "image/svg+xml"):
            if mime in bundle:
                try:
                    return assets.add(decode_image(bundle[mime], mime), mime, location)
                except (ValueError, binascii.Error):
                    return assets.unsupported(bundle, location, "Invalid or oversized stored image")
        return assets.unsupported(bundle, location, "No supported static representation")

    for index, cell in enumerate(notebook["cells"], 1):
        if not isinstance(cell, dict) or cell.get("cell_type") not in ("markdown", "code", "raw"):
            raise ValueError("Invalid notebook cell.")
        cell_id = cell.get("id")
        if cell_id is not None and (not isinstance(cell_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", cell_id)):
            raise ValueError("Invalid notebook cell id.")
        location = {"unitKind": "cell", "unitIndex": index, "sourceLocation": f"cell[{index}]",
                    "elementId": f"cell[{index}]" + (f"/{cell_id}" if cell_id else "")}
        if cell_id:
            location["cellId"] = cell_id
        append(f"# Cell {index}", location, "cell")
        source = text_value(cell.get("source", ""))
        if cell["cell_type"] == "markdown":
            attachments = cell.get("attachments", {})
            if not isinstance(attachments, dict):
                raise ValueError("Invalid notebook attachments.")
            for ordinal, (name, bundle) in enumerate(attachments.items(), 1):
                place = {**location, "elementId": location["elementId"] + f"/attachment[{ordinal}]"}
                marker = image(bundle, place)
                # Even unreferenced attachments must retain a review occurrence.
                source = source.replace("attachment:" + name, marker) if "attachment:" + name in source else source + "\n" + marker
            ordinal = 0
            def inline(match):
                nonlocal ordinal
                ordinal += 1
                mime = match[1]
                place = {**location, "elementId": location["elementId"] + f"/inline[{ordinal}]"}
                if mime not in ("image/png", "image/jpeg", "image/svg+xml"):
                    return assets.unsupported(match[0], place, "Unsupported inline image type")
                try:
                    if len(match[2]) > (MAX_ASSET_BYTES + 2) // 3 * 4:
                        raise ValueError("Inline asset limit")
                    data = (base64.b64decode(match[2], validate=True) if mime == "image/svg+xml"
                            else decode_image(match[2], mime))
                    if not data or len(data) > MAX_ASSET_BYTES:
                        raise ValueError("Inline asset limit")
                    return assets.add(data, mime, place)
                except (ValueError, binascii.Error):
                    return assets.unsupported(match[0], place, "Invalid or oversized inline image")
            source = re.sub(r"data:(image/[A-Za-z0-9.+-]+);base64,([^\s)\"<>]*)", inline, source)
            append(source, location, "markdown")
        else:
            fence = "`" * max(3, max((len(m[0]) + 1 for m in re.finditer(r"`+", source)), default=3))
            append(fence + (language if cell["cell_type"] == "code" else "") + "\n" + source + "\n" + fence, location, cell["cell_type"])
        outputs = cell.get("outputs", [])
        if not isinstance(outputs, list):
            raise ValueError("Invalid notebook outputs.")
        for output_index, output in enumerate(outputs, 1):
            if not isinstance(output, dict):
                raise ValueError("Invalid notebook output.")
            place = {**location, "sourceLocation": f"cell[{index}]/output[{output_index}]",
                     "elementId": location["elementId"] + f"/output[{output_index}]", "outputIndex": output_index}
            kind = output.get("output_type")
            bundle = output.get("data", {})
            text = ""
            if kind == "stream":
                text = text_value(output.get("text", ""))
            elif kind == "error":
                text = str(output.get("ename", "")) + ": " + str(output.get("evalue", ""))
            elif kind in ("display_data", "execute_result") and isinstance(bundle, dict):
                if "text/plain" in bundle:
                    text = text_value(bundle["text/plain"])
                if any(mime.startswith("image/") for mime in bundle):
                    append(image(bundle, place), place, "image")
                elif not text and bundle:
                    append(assets.unsupported(bundle, place, "No supported static representation"), place, "unsupported-output")
            else:
                append(assets.unsupported(output, place, "Unknown output type"), place, "unsupported-output")
            # Count and retain incrementally: never build a list of a giant log's lines.
            kept, total, used = [], 0, 0
            allowance = min(remaining, limits["max_output_bytes"])
            retaining = True
            for match in re.finditer(r"[^\n]*\n|[^\n]+$", text):
                line = match[0]
                total += 1
                size = len(line.encode("utf-8"))
                if retaining and len(kept) < limits["max_output_lines"] and used + size <= allowance:
                    kept.append(line)
                    used += size
                else:
                    retaining = False
            remaining -= used
            append("".join(kept), place, "output-text")
            if len(kept) < total:
                marker = (f"[output truncated: first {len(kept)} of {total} lines kept; "
                          f"full output in the original notebook, cell {index}, output {output_index}]")
                append(marker, place, "output-truncation")
                warnings.append({"unitIndex": index, "outputIndex": output_index, "keptLines": len(kept), "totalLines": total})
    result = {"schemaVersion": SCHEMA_VERSION, "extractionRevision": 2, "format": "notebook", "cellCount": len(notebook["cells"]),
              "entries": entries, "visualAssets": list(assets.records.values()), "outputTruncations": warnings,
              "notebookOutputLimits": limits}
    if not valid_visual_map(result):
        raise ValueError("Invalid notebook location or asset map.")
    return "\n".join(lines) + ("\n" if lines else ""), result, assets.files
