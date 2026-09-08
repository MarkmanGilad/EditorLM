"""Local synthetic feasibility trial; never installed into EditorLM projects.

Run with EditorLM's private Python, --soffice PATH and --output NEW_DIRECTORY.
No source documents, network requests, package installs or project shell required.
"""
import argparse
import hashlib
import html
import importlib.metadata
import json
import platform
import re
import subprocess
import sys
import time
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject
import pypdfium2 as pdfium


def document(body):
    return '''<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8">
<style>@page {size: A4; margin: 20mm;} body {font-family: Arial; font-size: 11pt;
direction:rtl;text-align:right;} h1 {font-size:20pt;} p {margin:0 0 9pt;}
table {width:100%;border-collapse:collapse;} td {vertical-align:top;padding:5pt;
border-bottom:1px solid #ddd;} .num {width:45pt;text-align:center;}
a {color:#17365d;text-decoration:underline;} .ltr {direction:ltr;unicode-bidi:embed;}
</style></head><body>''' + body + '</body></html>'


def prefix(kind):
    return 'editorlm://target/' if kind == 'private' else 'https://editorlm.invalid/target/'


def index_html(kind, count, targets=None):
    targets = targets or {}
    rows = []
    for s in ('s1', 's2'):
        key = f'{s}/0'
        rows.append(f'<tr><td><a href="{prefix(kind)}{key}">חלק {s} — ממצאים לבדיקה</a></td>'
                    f'<td class="num">{targets.get(key, 0)}</td></tr>')
        for n in range(1, count + 1):
            key = f'{s}/{n}'
            # Long mixed-direction, escaped text deliberately wraps into several rectangles.
            reason = html.escape('ממצא לדוגמה: בדיקת רציפות והקשר בעברית & באנגלית <Trial>. '
                                 'הנימוק המלא נשמר גם כאשר השורה מתפרסת על יותר משורה אחת.')
            rows.append(f'<tr><td><a href="{prefix(kind)}{key}">דוח בדיקה — '
                        f'<span class="ltr">sources/report-{s}.pdf</span> — עמוד מקור {n}: '
                        f'{reason}</a></td><td class="num">{targets.get(key, 0)}</td></tr>')
    return document('<h1>מפתח ראיות — ניסוי מקומי</h1><table>' + ''.join(rows) + '</table>')


def inspect(path, expected=()):
    reader = PdfReader(path)
    links = []
    for pno, page in enumerate(reader.pages, 1):
        for ref in page.get('/Annots', []):
            annotation = ref.get_object()
            action = annotation.get('/A', {})
            if annotation.get('/Subtype') == '/Link':
                rect = list(map(float, annotation['/Rect']))
                assert 0 <= rect[0] < rect[2] <= float(page.mediabox.width)
                assert 0 <= rect[1] < rect[3] <= float(page.mediabox.height)
                links.append({'page': pno, 'uri': str(action.get('/URI', '')), 'rect': rect})
    sizes = [[round(float(p.mediabox.width), 2), round(float(p.mediabox.height), 2)] for p in reader.pages]
    seen = {item['uri'] for item in links}
    return {'pages': len(reader.pages), 'sizes': sizes, 'links': links,
            'missing': sorted(set(expected) - seen), 'unexpected': sorted(seen - set(expected)),
            'a4': all(abs(w - 595.28) < 2 and abs(h - 841.89) < 2 for w, h in sizes)}


def convert(exe, root, label, inputs, infilter=False, export='pdf'):
    folder = root / label
    folder.mkdir()
    out = folder / 'pdf'
    out.mkdir()
    command = [str(exe), '-env:UserInstallation=' + (folder / 'profile').as_uri(),
               '--headless', '--norestore', '--nodefault']
    if infilter:
        command += ['--infilter=HTML (StarWriter)']
    command += ['--convert-to', export, '--outdir', str(out), *map(str, inputs)]
    started = time.perf_counter()
    result = subprocess.run(command, capture_output=True, timeout=90)
    elapsed = time.perf_counter() - started
    outputs = [out / (p.stem + '.pdf') for p in inputs]
    if result.returncode or not all(p.exists() for p in outputs):
        raise RuntimeError(f'{label}: failed {result.returncode}: {result.stderr!r} {result.stdout!r}')
    print(json.dumps({'run': label, 'seconds': round(elapsed, 3)}, ensure_ascii=False), flush=True)
    return outputs, {'label': label, 'seconds': elapsed, 'command': command,
                     'stdout': result.stdout.decode('utf-8', errors='replace')}


def assemble(index, covers, count, target_map, output, uri_kind):
    started = time.perf_counter()
    writer = PdfWriter()
    ir = PdfReader(index)
    for page in ir.pages:
        writer.add_page(page)
    source = output.with_suffix('.source.pdf')
    fixture = PdfWriter()
    for n in range(1, count + 1):
        fixture.add_blank_page(width=300 + n, height=400)
    fixture.write(source)
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    original = PdfReader(source)
    for section, cover in zip(('s1', 's2'), covers):
        assert len(writer.pages) + 1 == target_map[f'{section}/0']
        cover_start = len(writer.pages)
        for page in PdfReader(cover).pages:
            writer.add_page(page)
        writer.add_outline_item(f'חלק {section}', cover_start)
        for n in range(1, count + 1):
            assert len(writer.pages) + 1 == target_map[f'{section}/{n}']
            # Distinct page widths make synthetic evidence order independently checkable.
            writer.add_page(original.pages[n - 1])
    checks = []
    for pno in range(len(ir.pages)):
        for ref in writer.pages[pno].get('/Annots', []):
            annotation = ref.get_object()
            if annotation.get('/Subtype') != '/Link':
                continue
            uri = str(annotation['/A']['/URI'])
            assert uri.startswith(prefix(uri_kind)), uri
            key = uri[len(prefix(uri_kind)):]
            target = target_map[key] - 1
            rect = list(map(float, annotation['/Rect']))
            annotation[NameObject('/A')] = DictionaryObject({
                NameObject('/S'): NameObject('/GoTo'),
                NameObject('/D'): ArrayObject([writer.pages[target].indirect_reference, NameObject('/Fit')])})
            checks.append((pno, key, target, rect))
    writer.write(output)
    reopened = PdfReader(output)
    expected = iter(checks)
    for pno in range(len(ir.pages)):
        for ref in reopened.pages[pno].get('/Annots', []):
            ann = ref.get_object()
            if ann.get('/Subtype') != '/Link':
                continue
            ep, key, target, rect = next(expected)
            assert pno == ep and list(map(float, ann['/Rect'])) == rect
            action = ann['/A']
            assert action['/S'] == '/GoTo' and '/URI' not in action
            actual = reopened.get_page_number(action['/D'][0].get_object())
            assert actual == target, (key, actual, target)
    assert next(expected, None) is None
    assert {key for _, key, _, _ in checks} == set(target_map)
    for key, page in target_map.items():
        section, n = key.split('/')
        if int(n):
            assert float(reopened.pages[page - 1].mediabox.width) == 300 + int(n)
            assert float(reopened.pages[page - 1].mediabox.height) == 400
    assert [reopened.get_destination_page_number(x) + 1 for x in reopened.outline] == [target_map['s1/0'], target_map['s2/0']]
    assert hashlib.sha256(source.read_bytes()).hexdigest() == source_hash
    return {'seconds': time.perf_counter() - started, 'links_verified': len(checks),
            'logical_targets': len(target_map), 'pages': len(reopened.pages),
            'sha256': hashlib.sha256(output.read_bytes()).hexdigest()}


def render(path, destination, pages=None):
    destination.mkdir(exist_ok=True)
    pdf = pdfium.PdfDocument(path)
    for n in pages if pages is not None else range(len(pdf)):
        page = pdf[n]
        bitmap = page.render(scale=1.3)
        bitmap.to_pil().save(destination / f'page-{n + 1:03}.png')
        bitmap.close()
        page.close()
    pdf.close()


def analyze(root):
    """Verify printed page numbers from rendered PDF text, independently of HTML."""
    root = Path(root)
    data = json.loads((root / 'results.json').read_text(encoding='utf-8'))
    for case in data['cases']:
        pdf = pdfium.PdfDocument(root / (case['label'] + '-packet.pdf'))
        numbers = []
        for n in range(case['passes'][-1]['pages']):
            page = pdf[n]
            text = page.get_textpage()
            column = text.get_text_bounded(left=0, bottom=0, right=90, top=page.get_height())
            numbers.extend(map(int, re.findall(r'\d+', column)))
            text.close()
            page.close()
        pdf.close()
        expected = list(case['passes'][-1]['targets'].values())
        assert numbers == expected, (case['label'], numbers, expected)
        case['printed_numbers_verified'] = len(numbers)
    (root / 'results.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    return [{'label': c['label'], 'seconds': round(c['total_seconds'], 3),
             'covers': c['cover_counts'], 'passes': [p['pages'] for p in c['passes']],
             'links': c['verified']['links_verified'], 'targets': c['printed_numbers_verified'],
             'pages': c['verified']['pages']} for c in data['cases']]


def measure_startup(exe, root):
    samples = []
    for n in range(3):
        profile = Path(root) / f'startup-profile-{n + 1}'
        if profile.exists():
            raise ValueError(f'Use a fresh startup profile: {profile}')
        command = [str(exe), '-env:UserInstallation=' + profile.as_uri(),
                   '--headless', '--terminate_after_init']
        start = time.perf_counter()
        subprocess.run(command, capture_output=True, timeout=30, check=True)
        samples.append({'seconds': time.perf_counter() - start, 'command': command})
    result = Path(root) / 'results.json'
    data = json.loads(result.read_text(encoding='utf-8'))
    data['startup'] = samples
    result.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    return samples


def renderer_version(exe):
    """Probe the selected executable, without letting diagnostics hide a failure."""
    try:
        output = subprocess.check_output([str(exe), '--version'], timeout=10,
                                         stderr=subprocess.DEVNULL).decode('utf-8', errors='replace')
    except (OSError, subprocess.SubprocessError):
        return 'LibreOffice unknown (version probe failed)'
    match = re.search(r'^LibreOffice \d+(?:\.\d+){1,3}(?: [0-9a-f]{7,40})?\s*$',
                      output.strip(), re.MULTILINE)
    return match.group().strip() if match else 'LibreOffice unknown (unrecognized version output)'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--soffice', type=Path, required=True)
    ap.add_argument('--output', type=Path, required=True)
    args = ap.parse_args()
    version = renderer_version(args.soffice)
    try:
        run_trial(args, version)
    except Exception as error:
        raise RuntimeError(f'Evidence rendering trial failed [{version}]: '
                           f'{type(error).__name__}: {error}') from error


def run_trial(args, version):
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=False)
    data = {'environment': {'python': sys.version, 'platform': platform.platform(),
                           'packages': {n: importlib.metadata.version(n) for n in ('pypdf', 'pypdfium2', 'Pillow')},
                           'libreoffice': version},
            'matrix': [], 'cases': []}
    (root / 'environment.json').write_text(json.dumps(data['environment'], indent=2), encoding='utf-8')
    for kind in ('private', 'https'):
        source = root / f'matrix-{kind}.html'
        source.write_text(index_html(kind, 24), encoding='utf-8')
        expected = [prefix(kind) + f'{s}/{n}' for s in ('s1', 's2') for n in range(25)]
        for explicit in (False, True):
            label = f'matrix-{kind}-' + ('writer' if explicit else 'auto')
            outputs, timing = convert(args.soffice, root, label, [source], explicit)
            record = {**timing, 'kind': kind, 'explicit': explicit, **inspect(outputs[0], expected)}
            data['matrix'].append(record)
            render(outputs[0], root / (label + '-preview'), [0])
    passing = [m for m in data['matrix'] if m['a4'] and not m['missing'] and not m['unexpected']]
    if not passing:
        (root / 'results.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        raise RuntimeError('No baseline passed; inspect installed export filter options before declaring a blocker.')
    # Pilot visual review: auto preserves the declared heading/font/row spacing better.
    selected = sorted(passing, key=lambda m: (m['kind'] != 'https', m['explicit']))[0]
    data['selected'] = {'kind': selected['kind'], 'explicit': selected['explicit'], 'export': 'pdf'}
    (root / 'results.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    for size, count in (('small', 4), ('large', 52)):
        for repeat in range(3):
            label = f'{size}-{repeat + 1}'
            started = time.perf_counter()
            cover_inputs = []
            for s, paragraphs in (('s1', 2), ('s2', 38 if size == 'large' else 3)):
                f = root / f'{label}-cover-{s}.html'
                f.write_text(document(f'<h1>שער חלק {s}</h1><p>טקסט מלווה שהוכן לאסופה — ניסוי בלבד</p>' +
                                     ''.join(f'<p>{i + 1}. תיאור ממצאים בעברית לצורך בדיקת העימוד. '
                                             'זהו טקסט סינתטי לבדיקת רציפות ושוליים. English 123.</p>'
                                             for i in range(paragraphs))), encoding='utf-8')
                cover_inputs.append(f)
            covers, cover_timing = convert(args.soffice, root, label + '-covers', cover_inputs, selected['explicit'])
            cover_counts = [len(PdfReader(p).pages) for p in covers]
            index_count = 0
            passes = []
            source = root / f'{label}-index.html'
            for iteration in range(4):
                targets = {}
                cursor = index_count + 1
                for s, c in zip(('s1', 's2'), cover_counts):
                    targets[f'{s}/0'] = cursor
                    cursor += c
                    for n in range(1, count + 1):
                        targets[f'{s}/{n}'] = cursor
                        cursor += 1
                source.write_text(index_html(selected['kind'], count, targets), encoding='utf-8')
                outputs, timing = convert(args.soffice, root, label + f'-index-{iteration + 1}', [source], selected['explicit'])
                found = inspect(outputs[0], [prefix(selected['kind']) + k for k in targets])
                assert found['a4'] and not found['missing'] and not found['unexpected']
                passes.append({**timing, 'pages': found['pages'], 'used_offset': index_count, 'targets': targets})
                stable = found['pages'] == index_count
                index_count = found['pages']
            assert stable, 'Pagination did not converge after four passes'
            packet = root / f'{label}-packet.pdf'
            verified = assemble(outputs[0], covers, count, targets, packet, selected['kind'])
            total = time.perf_counter() - started
            data['cases'].append({'label': label, 'count_per_section': count, 'cover_counts': cover_counts,
                                  'covers': cover_timing, 'passes': passes, 'verified': verified, 'total_seconds': total})
            if repeat == 0:
                generated = list(range(index_count))
                for s, c in zip(('s1', 's2'), cover_counts):
                    generated.extend(range(targets[f'{s}/0'] - 1, targets[f'{s}/0'] - 1 + c))
                render(packet, root / (label + '-preview'), generated)
            (root / 'results.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'results': str(root / 'results.json'), 'selected': data['selected']}, ensure_ascii=False))
    analyze(root)
    measure_startup(args.soffice, root)


if __name__ == '__main__':
    main()
