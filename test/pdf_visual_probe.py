"""Controlled mixed PDF with shared raster charts, vectors and a scanned page."""
from pathlib import Path
from io import BytesIO
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, NumberObject, DecodedStreamObject, ArrayObject, TextStringObject
from PIL import Image, ImageDraw


def build_fixture(directory):
    directory = Path(directory); directory.mkdir(parents=True, exist_ok=True)
    writer = PdfWriter()
    font = writer._add_object(DictionaryObject({NameObject('/Type'): NameObject('/Font'),
        NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')}))
    def raster(scanned=False):
        image = Image.new('RGB', (300, 180), 'white'); draw = ImageDraw.Draw(image)
        if scanned: draw.text((20, 60), 'SCANNED EVIDENCE 42', fill='black')
        else:
            draw.text((10, 5), 'RASTER CHART', fill='black')
            draw.rectangle((40, 45, 100, 150), fill='blue'); draw.rectangle((160, 90, 220, 150), fill='green')
            draw.text((45, 155), '12', fill='black'); draw.text((170, 155), '7', fill='black')
        stream = DecodedStreamObject(); stream.set_data(image.tobytes())
        stream.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
            NameObject('/Width'): NumberObject(300), NameObject('/Height'): NumberObject(180),
            NameObject('/ColorSpace'): NameObject('/DeviceRGB'), NameObject('/BitsPerComponent'): NumberObject(8)})
        image.close()
        return writer._add_object(stream.flate_encode())
    shared, scanned = raster(), raster(True)
    contents = [
        b'BT /F1 18 Tf 50 740 Td (Selectable evidence page one) Tj ET\nq 300 0 0 180 50 480 cm /Shared Do Q\n',
        b'BT /F1 18 Tf 50 740 Td (Vector evidence page two) Tj ET\nq 150 0 0 90 50 580 cm /Shared Do Q\n0 0 0 RG 2 w 50 100 m 50 400 l 400 400 l S\n0.2 0.6 0.9 rg 80 130 60 210 re f\n0.2 0.8 0.4 rg 200 230 60 110 re f\n',
        b'q 600 0 0 360 6 300 cm /Scan Do Q\n',
    ]
    for index, content in enumerate(contents):
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font}),
            NameObject('/XObject'): DictionaryObject({NameObject('/Shared'): shared, NameObject('/Scan'): scanned})})
        stream = DecodedStreamObject(); stream.set_data(content)
        page[NameObject('/Contents')] = writer._add_object(stream)
        if index == 1:
            page[NameObject('/Rotate')] = NumberObject(90)
            page[NameObject('/CropBox')] = ArrayObject([NumberObject(v) for v in (20, 30, 580, 760)])
    writer.add_attachment('fixture-note.txt', b'Attachment remains a separate coverage gap.')
    target = directory/'mixed.pdf'; writer.write(target); writer.close()
    return target


def build_annotation_fixture(directory):
    target = build_fixture(directory)
    writer = PdfWriter(clone_from=target)
    annotation = DictionaryObject({NameObject('/Type'): NameObject('/Annot'), NameObject('/Subtype'): NameObject('/Text'),
        NameObject('/Rect'): ArrayObject([NumberObject(n) for n in (20, 20, 40, 40)]),
        NameObject('/Contents'): TextStringObject('An annotation contains separate evidence 99.')})
    writer.pages[0][NameObject('/Annots')] = ArrayObject([writer._add_object(annotation)])
    writer.write(target); writer.close()
    return target
