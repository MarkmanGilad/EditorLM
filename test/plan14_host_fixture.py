"""Synthetic host fixture: real PDF rasterization, controlled recognition only.

Invoked by plan14_host_fixture.cjs after initializing/registering a fresh project.
These recognition outputs test routing/publication, never engine accuracy.
"""
from contextlib import ExitStack
import importlib.util
import json
from pathlib import Path
import sys
from unittest.mock import patch

from PIL import Image, ImageDraw
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject, NumberObject


def build(root, count=6):
    writer = PdfWriter()
    font = writer._add_object(DictionaryObject({NameObject('/Type'): NameObject('/Font'),
        NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')}))
    scan_text = [
        ['SCAN ONE: COUNT 17', 'The shipment contains seventeen blue boxes.'],
        ['SCAN TWO: TOTAL 29', 'The receipt records twenty-nine green folders.'],
        ['SCAN THREE: VALUE 42', 'The corrected reading is forty-two, not forty-seven.'],
        ['SCAN FOUR: CLEAN 64', 'The inventory lists sixty-four white envelopes.'],
    ]
    if count != 6:
        scan_text = [[f'SCAN PAGE {number}: VALUE {100 + number}',
                      f'The observed quantity is {100 + number}.'] for number in range(1, count + 1)]
    for number in range(1, count + 1):
        page = writer.add_blank_page(width=600, height=800)
        resources = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
        if count != 6 or number <= 4:
            image = Image.new('RGB', (1200, 1600), 'white')
            draw = ImageDraw.Draw(image)
            for row, text in enumerate(scan_text[number - 1]):
                draw.text((75, 150 + row * 110), text, fill='black', font_size=34 if row == 0 else 27)
            draw.text((75, 1480), f'Controlled physical page {number}', fill='black', font_size=28)
            command = b'q 600 0 0 800 0 0 cm /I Do Q'
        elif number == 5:
            image = Image.new('RGB', (700, 360), 'white'); draw = ImageDraw.Draw(image)
            draw.text((30, 20), 'OBSERVED COUNTS', fill='black', font_size=32)
            draw.rectangle((100, 100, 260, 300), fill='#277ac3')
            draw.rectangle((420, 184, 580, 300), fill='#329e51')
            draw.text((150, 65), '12', fill='black', font_size=30)
            draw.text((470, 150), '7', fill='black', font_size=30)
            draw.text((125, 310), 'ALPHA', fill='black', font_size=28)
            draw.text((450, 310), 'BETA', fill='black', font_size=28)
            command = (b'BT /F1 18 Tf 40 745 Td (Independent chart evidence on physical page five.) Tj '
                       b'0 -30 Td (The image contains the observed category counts.) Tj ET '
                       b'q 500 0 0 257 50 380 cm /I Do Q')
        else:
            image = None
            command = (b'BT /F1 18 Tf 40 745 Td (Vector-only proposal on physical page six.) Tj '
                       b'0 -30 Td (A diagram below has no numerical scale or values.) Tj ET '
                       b'0 0 0 RG 3 w 100 300 m 100 600 l S 100 300 m 500 300 l S '
                       b'0.2 0.4 0.8 rg 150 300 80 230 re f 0.2 0.7 0.3 rg 320 300 80 130 re f')
        if image:
            stream = DecodedStreamObject(); stream.set_data(image.tobytes())
            stream.update({NameObject('/Type'): NameObject('/XObject'), NameObject('/Subtype'): NameObject('/Image'),
                NameObject('/Width'): NumberObject(image.width), NameObject('/Height'): NumberObject(image.height),
                NameObject('/ColorSpace'): NameObject('/DeviceRGB'), NameObject('/BitsPerComponent'): NumberObject(8)})
            resources[NameObject('/XObject')] = DictionaryObject({NameObject('/I'): writer._add_object(stream.flate_encode())})
        page[NameObject('/Resources')] = resources
        content = DecodedStreamObject(); content.set_data(command)
        page[NameObject('/Contents')] = writer._add_object(content)
    source = root / 'sources/host-evidence.pdf'
    writer.write(source); writer.close()


def publish(root, long=False):
    tools = root / '.editorlm/tools'; sys.path.insert(0, str(tools))
    spec = importlib.util.spec_from_file_location('host_fixture_ocr', tools / 'ocr-source.py')
    ocr = importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
    words = {
        1: [],
        2: [{'text': '###@@@', 'confidence': 99}],
        3: [{'text': 'value' if i < 21 else 'word', 'confidence': 69 if i < 21 else 99} for i in range(100)],
        4: [{'text': word, 'confidence': 99} for word in 'SCAN FOUR CLEAN 64 The inventory lists sixty-four white envelopes'.split()],
    }
    texts = {1: '', 2: '@@@###~~~^^^',
        3: 'SCAN THREE: VALUE 47\nThe machine reading is forty-seven. This reading requires checking.',
        4: 'SCAN FOUR: CLEAN 64\nThe inventory lists sixty-four white envelopes.'}
    if long:
        texts = {n: f'SCAN PAGE {n}: VALUE {999 if n <= 5 else 100 + n}\nThe observed quantity is {999 if n <= 5 else 100 + n}.' for n in range(1, 112)}
        words = {n: [{'text': 'quantity', 'confidence': 69 if n <= 5 and i < 21 else 99} for i in range(100)] for n in range(1, 112)}
    def recognize(_root, _image, base, *_args):
        number = int(base.stem.split('-')[-1]); base.parent.mkdir(parents=True, exist_ok=True)
        base.with_suffix('.txt').write_text(texts[number], encoding='utf-8')
        # Real parseable TSV; the production quality function consumes it again.
        header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
        rows = ''.join(f'5\t1\t1\t1\t1\t{i+1}\t0\t0\t10\t10\t{word["confidence"]}\t{word["text"]}\n' for i, word in enumerate(words[number]))
        base.with_suffix('.tsv').write_text(header + rows, encoding='utf-8')
        return texts[number], words[number]
    registry_path = root / '.editorlm/state/source-registry.json'
    registry = json.loads(registry_path.read_text(encoding='utf-8'))
    with ExitStack() as patches:
        patches.enter_context(patch.object(ocr, 'verify_runtime', return_value=('controlled-host-fixture', None, 'controlled-recognizer-v1', 'controlled-host-fixture-v1')))
        patches.enter_context(patch.object(ocr, 'language_data_provenance', return_value=[]))
        patches.enter_context(patch.object(ocr, 'orient_image', side_effect=lambda _root, image, *_args: (image, 0)))
        patches.enter_context(patch.object(ocr, 'ocr_image', side_effect=recognize))
        ocr.process_ocr(root, 'sources/host-evidence.pdf', root / 'sources/host-evidence.pdf', registry)


if __name__ == '__main__':
    phase, directory = sys.argv[1:]; root = Path(directory).resolve()
    {'build': build, 'publish': publish, 'build-long': lambda p: build(p,111), 'publish-long': lambda p: publish(p,True)}[phase](root)
