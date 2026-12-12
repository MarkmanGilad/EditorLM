"""PowerPoint layout edits. Coordinates, font sizes and margins are in points."""
from math import isfinite
import re

from office_word_ooxml import OfficeEditError

LAYOUT_OPS = {"format_shape", "add_text_box", "add_shape", "set_background", "move_slide"}
GEOMETRY = ("left", "top", "width", "height")
TEXT = {"font_name", "font_size", "font_color", "bold", "italic", "underline", "align", "direction",
        "vertical_align", "wrap", "padding", "space_before", "space_after", "line_spacing"}
COLOR = {"font_color", "fill_color", "line_color"}
ALLOWED = {
    "align": ("left", "center", "right", "justify"),
    "vertical_align": ("top", "middle", "bottom"),
    "direction": ("rtl", "ltr"),
    "layer": ("front", "back", "forward", "backward"),
    "shape_type": ("rectangle", "rounded_rectangle", "oval"),
}
NUMERIC = {"left": (-100000, 100000), "top": (-100000, 100000),
           "width": (.01, 100000), "height": (.01, 100000), "rotation": (-360, 360),
           "font_size": (1, 4000), "line_width": (0, 1584), "padding": (0, 10000),
           "space_before": (0, 1584), "space_after": (0, 1584), "line_spacing": (.2, 10)}


def refuse(message):
    raise OfficeEditError("office_layout_invalid", message)


def validate_layout(request):
    operations = request.get("operations")
    if not isinstance(operations, list) or not any(isinstance(op, dict) and op.get("type") in LAYOUT_OPS for op in operations):
        return False
    if not re.fullmatch("[0-9a-f]{64}", str(request.get("expected_version", ""))):
        raise OfficeEditError("office_version_required", "Repeat the version from a fresh PowerPoint read in expected_version.")
    for op in operations:
        if not isinstance(op, dict):
            refuse("Each layout change must be an object.")
        kind = op.get("type")
        if kind not in LAYOUT_OPS:
            continue
        if not isinstance(op.get("slide"), int):
            refuse("Use the slide ID from the read.")
        if kind == "format_shape" and not isinstance(op.get("shape"), int):
            refuse("Use the shape ID from the read.")
        if kind in ("add_text_box", "add_shape") and not all(field in op for field in GEOMETRY):
            refuse("Provide left, top, width and height in points.")
        if kind == "move_slide" and (type(op.get("index")) != int or op["index"] < 1):
            refuse("Specify a 1-based final index for the slide.")
        style = op.get("style", {})
        if not isinstance(style, dict) or set(style) - (TEXT | {"line_color", "line_width", "fill_color"}):
            refuse("Unknown PowerPoint style property. Set only the style attributes to change.")
        if kind == "set_background" and (set(style) != {"fill_color"} or style["fill_color"] == "none"):
            refuse("Use a solid fill_color for the slide background.")
        if kind == "format_shape" and not style and not set(op).intersection((*GEOMETRY, "rotation", "layer")):
            refuse("Specify the geometry, layer or style to change.")
        if kind == "format_shape" and "text" in op:
            refuse("Use set_text with expected_text to change the wording.")
        if "shape_type" in op and kind != "add_shape":
            refuse("shape_type belongs to add_shape.")
        for key, value in {**op, **style}.items():
            if key in NUMERIC:
                low, high = NUMERIC[key]
                if type(value) not in (float, int) or not low <= value <= high or not isfinite(value):
                    refuse("Invalid point size or value for " + key)
            if key in ALLOWED and value not in ALLOWED[key]:
                refuse("Invalid " + key)
            if key in ("bold", "italic", "underline", "wrap") and type(value) != bool:
                refuse("Use true or false for " + key)
            if key in COLOR and not (key != "font_color" and value == "none"):
                if not isinstance(value, str) or not re.fullmatch("#[0-9A-Fa-f]{6}", value):
                    refuse("Use an explicit #RRGGBB color for " + key)
            if key == "font_name" and (not isinstance(value, str) or not 1 <= len(value.strip()) <= 128):
                refuse("Use a non-empty font name.")
    return True


def read_geometry(shape, layer):
    result = {"layer": layer, "kind": str(shape.shape_type).split(" ")[0].lower()}
    for attr in GEOMETRY:
        length = getattr(shape, attr, None)
        if length is not None:
            result[attr] = round(length.pt, 4)
    result["rotation"] = round(shape.rotation, 3)
    # Read XML without instantiating text or line properties on untouched shapes.
    from pptx.oxml.ns import qn
    props = shape._element.find(qn("p:spPr"))
    style = {}
    def color(node, key):
        if node is not None:
            rgb = node.find(qn("a:solidFill") + "/" + qn("a:srgbClr"))
            if rgb is not None and rgb.get("val"):
                style[key] = "#" + rgb.get("val")
            if node.find(qn("a:noFill")) is not None:
                style[key] = "none"
    if props is not None:
        color(props, "fill_color")
        line = props.find(qn("a:ln"))
        color(line, "line_color")
        if line is not None and line.get("w", "").isdigit():
            style["line_width"] = round(int(line.get("w")) / 12700, 3)
    body = shape._element.find(qn("p:txBody"))
    if body is not None:
        body_props = body.find(qn("a:bodyPr"))
        if body_props is not None:
            if body_props.get("anchor") in ("t", "ctr", "b"):
                style["vertical_align"] = {"t": "top", "ctr": "middle", "b": "bottom"}[body_props.get("anchor")]
            if "wrap" in body_props.attrib:
                style["wrap"] = body_props.get("wrap") != "none"
        para = body.find(qn("a:p"))
        if para is not None:
            ppr = para.find(qn("a:pPr"))
            if ppr is not None:
                if ppr.get("algn") in ("l", "ctr", "r", "just"):
                    style["align"] = {"l":"left", "ctr":"center", "r":"right", "just":"justify"}[ppr.get("algn")]
                if "rtl" in ppr.attrib:
                    style["direction"] = "rtl" if ppr.get("rtl") in ("1","true") else "ltr"
            run = para.find(qn("a:r") + "/" + qn("a:rPr"))
            if run is None and ppr is not None:
                run = ppr.find(qn("a:defRPr"))
            if run is not None:
                color(run, "font_color")
                font = run.find(qn("a:latin"))
                if font is not None:
                    style["font_name"] = font.get("typeface")
                if run.get("sz", "").isdigit():
                    style["font_size"] = int(run.get("sz")) / 100
                for key, name in (("bold", "b"), ("italic", "i")):
                    if name in run.attrib:
                        style[key] = run.get(name) in ("1", "true")
                if "u" in run.attrib:
                    style["underline"] = run.get("u") != "none"
    if style:
        result["style"] = style
    return result

def paint(fill, color):
    from pptx.dml.color import RGBColor
    if color == "none":
        fill.background()
    else:
        fill.solid()
        fill.fore_color.rgb = RGBColor.from_string(color[1:].upper())


def set_typeface(font, style):
    from pptx.dml.color import RGBColor
    from pptx.oxml.ns import qn
    from pptx.util import Pt
    for attr in ("bold", "italic", "underline"):
        if attr in style:
            setattr(font, attr, style[attr])
    if "font_size" in style:
        font.size = Pt(style["font_size"])
    if "font_color" in style:
        font.color.rgb = RGBColor.from_string(style["font_color"][1:].upper())
    if "font_name" in style:
        font.name = style["font_name"]
        # Set the complex-script face as well as Latin. Otherwise Hebrew can
        # continue to use the theme font while just the numbers change.
        props = font._rPr
        cs = props.find(qn("a:cs"))
        if cs is None:
            cs = props.makeelement(qn("a:cs"), {})
            after = props.find(qn("a:ea"))
            if after is None:
                after = props.find(qn("a:latin"))
            after.addnext(cs)
        cs.set("typeface", style["font_name"])


def format_text(frame, style):
    from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
    from pptx.util import Pt
    if "vertical_align" in style:
        frame.vertical_anchor = getattr(MSO_ANCHOR, style["vertical_align"].upper())
    if "wrap" in style:
        frame.word_wrap = style["wrap"]
    if "padding" in style:
        for side in GEOMETRY[:2] + ("right", "bottom"):
            setattr(frame, "margin_" + side, Pt(style["padding"]))
    for paragraph in frame.paragraphs:
        if "align" in style:
            paragraph.alignment = getattr(PP_ALIGN, style["align"].upper())
        if "direction" in style:
            paragraph._p.get_or_add_pPr().set("rtl", "1" if style["direction"] == "rtl" else "0")
        for key in ("space_before", "space_after"):
            if key in style:
                setattr(paragraph, key, Pt(style[key]))
        if "line_spacing" in style:
            paragraph.line_spacing = float(style["line_spacing"])
        if set(style).intersection(("font_name", "font_size", "font_color", "bold", "italic", "underline")):
            set_typeface(paragraph.font, style)
            for run in paragraph.runs:
                set_typeface(run.font, style)


def reposition(slide, shape, layer):
    current = shape._element
    items = [s._element for s in slide.shapes]
    index = items.index(current)
    desired = {"front": len(items)-1, "back": 0, "forward": min(index+1, len(items)-1), "backward": max(index-1, 0)}[layer]
    if desired > index:
        items[desired].addnext(current)
    elif desired < index:
        items[desired].addprevious(current)


def apply_layout(document, operation):
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Pt
    from pptx.enum.text import MSO_AUTO_SIZE
    slide = document.slide(operation["slide"])
    style = operation.get("style", {})
    action = operation["type"]
    if action == "move_slide":
        items = document.prs.slides._sldIdLst
        if operation["index"] > len(items):
            refuse("The new slide index exceeds the number of slides.")
        entry = next(item for item in items if int(item.get("id")) == slide.slide_id)
        items.remove(entry)
        items.insert(operation["index"] - 1, entry)
        return
    if action == "set_background":
        paint(slide.background.fill, style["fill_color"])
        return
    if action == "format_shape":
        shape = document.shape(slide, operation["shape"])
        if "expected_text" in operation:
            if not shape.has_text_frame:
                refuse("The selected shape has no text frame.")
            document.expect(shape.text_frame.text, operation, "shape")
        # Prevent PowerPoint from fitting the frame back to its text on open.
        if ("width" in operation or "height" in operation) and shape.has_text_frame:
            if shape.text_frame.auto_size == MSO_AUTO_SIZE.SHAPE_TO_FIT_TEXT:
                shape.text_frame.auto_size = MSO_AUTO_SIZE.NONE
        for attr in GEOMETRY:
            if attr in operation:
                setattr(shape, attr, Pt(operation[attr]))
    else:
        box = [Pt(operation[attr]) for attr in GEOMETRY]
        if action == "add_text_box":
            shape = slide.shapes.add_textbox(*box)
            shape.text_frame.auto_size = MSO_AUTO_SIZE.NONE
        else:
            kind = getattr(MSO_SHAPE, operation.get("shape_type", "rectangle").upper())
            shape = slide.shapes.add_shape(kind, *box)
        if "text" in operation:
            shape.text = operation["text"]
    if "rotation" in operation:
        shape.rotation = operation["rotation"]
    if "layer" in operation:
        reposition(slide, shape, operation["layer"])
    if "fill_color" in style:
        if not hasattr(shape, "fill"):
            refuse("This object does not have a shape fill.")
        paint(shape.fill, style["fill_color"])
    if "line_color" in style or "line_width" in style:
        if not hasattr(shape, "line"):
            refuse("This object has no editable outline.")
        if "line_color" in style:
            paint(shape.line.fill, style["line_color"])
        if "line_width" in style:
            shape.line.width = Pt(style["line_width"])
    if TEXT.intersection(style):
        if not shape.has_text_frame:
            refuse("Use text styling on a shape with a text frame.")
        format_text(shape.text_frame, style)
