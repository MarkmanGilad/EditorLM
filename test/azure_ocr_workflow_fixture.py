"""Offline Azure responses for the cross-language workflow regression suite."""
import csv, importlib.util, io, os, sys
from pathlib import Path
script = Path(sys.argv.pop(1)); sys.path.insert(0, str(script.parent))
spec = importlib.util.spec_from_file_location('workflow_ocr', script)
ocr = importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
from azure_ocr_layout import reconstruct

def prepare(root, original, binding, pages, frames, languages):
    words = list(csv.DictReader(io.StringIO(os.environ['FAKE_OCR_TSV']), delimiter='\t', quoting=csv.QUOTE_NONE))
    result = {}
    for number in pages:
        prepared = root / 'fake-ocr-runtime' / f'prepared-{number}.png'
        if original.suffix.lower() == '.pdf':
            ocr.save_pdf_page(original, number - 1, prepared).close()
        else:
            frames[number - 1].save(prepared)
        from PIL import Image
        with Image.open(prepared) as image: width, height = image.size
        raw = dict(pageNumber=number, width=width, height=height, unit='pixel', angle=0,
            lines=[dict(content=os.environ['FAKE_OCR_TEXT'].strip(), polygon=[1,1,7,1,7,1.2,1,1.2])],
            words=[dict(content=w['text'],confidence=float(w['conf'])/100) for w in words])
        layout = reconstruct(raw); layout['preparedImagePath'] = prepared.relative_to(root).as_posix()
        result[number] = raw, layout
        with open(os.environ['FAKE_AZURE_LOG'], 'a', encoding='utf-8') as log:
            log.write(str(number) + '\n')
    return result
ocr.azure_ocr.prepare = prepare
ocr.main()
