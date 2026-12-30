"""Offline publication benchmark for both PDF routes. No OCR provider or embeddings.

Default to a reproducible 100-page mixed text and table control. Supply --corpus
with local D01, D20 and D51 PDFs from the published sample for the Word workload.
Run one warmup and five counterbalanced samples in fresh child processes.
"""
import argparse
import contextlib
import hashlib
import io
import json
from pathlib import Path
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

from pypdf import PdfReader, PdfWriter

from pdf_tables_test import table_pdf
from pdf_text_extraction_test import PdfTextExtractor, digital_pdf, direct, local_project, ocr, saved


def make_inputs(temp, corpus):
    if corpus:
        sample = (Path(__file__).resolve().parents[1] / 'Docs/Future_Plans/Hebrew_PDF_Text_Extraction_Sample_HE.md'
                  ).read_text(encoding='utf-8')
        for key in ('D01', 'D20', 'D51'):
            file = corpus / (key + '.pdf')
            digest = hashlib.sha256(file.read_bytes()).hexdigest()
            if not any(line.startswith('| ' + key + ' |') and digest in line for line in sample.splitlines()):
                raise ValueError('Unexpected reference PDF: ' + key)
        doc = PdfReader(corpus / 'D01.pdf')
        pages = [doc.pages[n % len(doc.pages)] for n in range(100)]
        others = [corpus / 'D20.pdf', corpus / 'D51.pdf']
    else:
        def paint(commands, draw, separate):
            for n in range(10):
                draw('מסמך מקורי לבדיקה של סדר המילים בעברית'[::-1], 270, 720 - 55*n)
                draw('source page - 19% - 21/02/2026', 70, 700 - 55*n)
        digital_pdf(temp / 'text.pdf', paint=paint)
        table_pdf(temp / 'tables.pdf')
        doc, table = (PdfReader(temp / name) for name in ('text.pdf', 'tables.pdf'))
        pages = [table.pages[n % 2] if n % 5 == 0 else doc.pages[int(n % 10 == 1)] for n in range(100)]
        others = []
    long_pdf = temp / '100.pdf'
    with PdfWriter() as writer:
        for page in pages:
            writer.add_page(page)
        writer.write(long_pdf)
    return [long_pdf, *others]


def by_length(self, number):
    page = self.reader.pages[number-1]
    layout = page.extract_text(extraction_mode='layout') or ''
    plain = page.extract_text() or ''
    value = plain if len(ocr.clean(plain)) > len(ocr.clean(layout)) else layout
    return value, {'method': 'by-length', 'version': 0}


def peak_mib():
    if sys.platform != 'win32':
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024**2 if sys.platform == 'darwin' else 1024)
    import ctypes as ct

    class MemoryCounters(ct.Structure):
        _fields_ = [('cb', ct.c_ulong), ('faults', ct.c_ulong), ('peak', ct.c_size_t), ('other', ct.c_size_t * 7)]

    counters = MemoryCounters()
    counters.cb = ct.sizeof(counters)
    # Use local prototypes. The inventory reader configures its own counters.
    handle = ct.WinDLL('kernel32').GetCurrentProcess
    handle.restype = ct.c_void_p
    query = ct.WinDLL('psapi').GetProcessMemoryInfo
    query.argtypes = [ct.c_void_p, ct.POINTER(MemoryCounters), ct.c_ulong]
    if not query(handle(), ct.byref(counters), counters.cb):
        raise ct.WinError()
    return counters.peak / 1024**2


def publish(file, route, method):
    baseline = patch.object(PdfTextExtractor, 'page', by_length) if method == 'length' else contextlib.nullcontext()
    with tempfile.TemporaryDirectory() as directory, baseline, contextlib.redirect_stdout(io.StringIO()):
        root = Path(directory).resolve()
        original, rel, registry, state = local_project(root, factory=lambda p: shutil.copyfile(file, p))
        with patch.object(ocr.azure_ocr, 'prepare', side_effect=AssertionError('Unexpected OCR request')):
            start = time.perf_counter()
            if route == 'auto':
                ocr.process_ocr(root, rel, original, registry)
            else:
                with patch.object(sys, 'argv', ['extract-source.py', '--project-root', directory, '--source', rel]):
                    direct.main()
            elapsed = time.perf_counter() - start
            peak = peak_mib()
        record = ocr.read_registry(state)['sources'][rel]
        text, mapping = saved(root, record)
        pages = {entry.get('pageNumber') for entry in mapping['entries']}
        if not text or not set(range(1, mapping['pageCount']+1)).issubset(pages):
            raise ValueError('Text or locations missing')
        if file.stem == '100' and (mapping['pageCount'] != 100 or method == 'spatial' and
                                   'מסמך מקורי' not in text and 'נוהל בחינות אוניברסיטאי' not in text):
            raise ValueError('Failed 100-page text control')
        return {'document': file.stem, 'route': route, 'method': method, 'seconds': elapsed, 'peakMiB': peak,
                'pages': mapping['pageCount'], 'bytes': len(text.encode('utf-8'))}


def benchmark(files, output):
    rows = []
    for iteration in range(6):
        for route in ('auto', 'direct'):
            order = ('length', 'spatial')
            for method in order if iteration % 2 == 0 else reversed(order):
                for file in files:
                    child = subprocess.run([sys.executable, '-B', '-X', 'utf8', __file__, '--worker', str(file), route, method],
                                           check=True, stdout=subprocess.PIPE, timeout=900 if route == 'auto' else 120)
                    row = dict(json.loads(child.stdout), iteration=iteration)
                    print(json.dumps(row), flush=True)
                    rows.append(row)
                    if output:
                        output.write_text(json.dumps(rows, indent=2), encoding='utf-8')
    passed = True
    for route in ('auto', 'direct'):
        times, peaks = {}, {}
        for method in ('length', 'spatial'):
            results = [r for r in rows if r['route'] == route and r['method'] == method and r['iteration']]
            times[method] = statistics.median(sum(r['seconds'] for r in results if r['iteration'] == i) for i in range(1, 6))
            peaks[method] = max(r['peakMiB'] for r in results if r['document'] == '100')
        factor = times['spatial'] / times['length']
        delta = peaks['spatial'] - peaks['length']
        print(json.dumps(dict(route=route, medianSeconds=times, peakMiB=peaks, factor=factor, deltaMiB=delta)))
        passed = passed and factor <= 1.5 and delta <= 128
    if not passed:
        raise SystemExit('PDF time or memory limit exceeded')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--corpus', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--worker', nargs=3, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.worker:
        print(json.dumps(publish(Path(args.worker[0]), *args.worker[1:])))
    else:
        if args.output and args.output.exists():
            parser.error('Benchmark report already exists')
        with tempfile.TemporaryDirectory() as temp:
            benchmark(make_inputs(Path(temp).resolve(), args.corpus), args.output)
