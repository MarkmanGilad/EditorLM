"""Evidence selection, local HTML rendering and verified PDF navigation."""
import hashlib
import html
import json
import math
import os
import re
import shutil
import signal
import subprocess
import tempfile
import time
import unicodedata
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

URI_PREFIX = 'https://editorlm.invalid/target/'


class EvidenceError(RuntimeError):
    def __init__(self, code, version=None, version_status=None):
        super().__init__(code)
        self.code = code
        self.version = version
        self.version_status = version_status


def check(condition, code='invalid_evidence_selection'):
    if not condition:
        raise EvidenceError(code)


def text(value):
    return isinstance(value, str) and bool(value.strip()) and not any(ord(c) < 32 and c not in '\n\r\t' for c in value)


def relative(value, root, suffix):
    check(isinstance(value, str) and value == value.strip() and '\\' not in value and ':' not in value
          and not any(ord(c) < 32 for c in value), 'invalid_evidence_path')
    value = unicodedata.normalize('NFC', value)
    parts = value.split('/')
    check(len(parts) > 1 and parts[0] == root and all(p not in ('', '.', '..') for p in parts)
          and value.lower().endswith(suffix), 'invalid_evidence_path')
    return value


def fields(value, required, optional=()):
    check(isinstance(value, dict) and set(required) <= set(value) <= set(required) | set(optional))


def integer(value):
    return type(value) in (int, float) and math.isfinite(value) and value == int(value)


def validate_selection(value):
    fields(value, ('schemaVersion', 'outputPath'), ('pages', 'sections', 'index'))
    check(integer(value['schemaVersion']) and value['schemaVersion'] in (3, 4))
    value['outputPath'] = relative(value['outputPath'], 'work', '.pdf')
    check(('pages' in value) != ('sections' in value))
    if 'index' in value:
        fields(value['index'], ('title',))
        check(text(value['index']['title']))
    if 'sections' in value:
        groups = value['sections']
        check(isinstance(groups, list) and len(groups) > 0)
    else:
        groups = [{'id': 'flat', 'pages': value['pages']}]
    if value['schemaVersion'] == 4:
        check('sections' in value and 'index' in value)
    seen_ids = set()
    for group in groups:
        if 'sections' in value:
            fields(group, ('id', 'title', 'summary', 'pages'), ('documents',) if value['schemaVersion'] == 4 else ())
            check(isinstance(group['id'], str) and re.fullmatch(r'[A-Za-z0-9_-]+', group['id'])
                  and group['id'] != 'flat' and group['id'] not in seen_ids)
            check(text(group['title']) and text(group['summary']))
        seen_ids.add(group['id'])
        check(isinstance(group['pages'], list) and len(group['pages']) > 0)
        seen = set()
        for page in group['pages']:
            fields(page, ('sourcePath', 'pageNumber', 'reason'))
            page['sourcePath'] = relative(page['sourcePath'], 'sources', '.pdf')
            check(page['sourcePath'].split('/')[1].lower() not in ('starter', 'examples', 'templates', 'excluded'), 'invalid_evidence_path')
            check(integer(page['pageNumber']) and 1 <= page['pageNumber'] <= 9007199254740991 and text(page['reason']))
            page['pageNumber'] = int(page['pageNumber'])
            key = (page['sourcePath'], page['pageNumber'])
            check(key not in seen, 'duplicate_evidence_page')
            seen.add(key)
        if value['schemaVersion'] == 4:
            docs = group.get('documents')
            check(isinstance(docs, list) and len(docs) > 0)
            covered_through, previous_first, ids = 0, 1, set()
            for doc in docs:
                fields(doc, ('id', 'title', 'date', 'dateType', 'summary', 'sourceLabel', 'kind', 'firstOccurrence', 'lastOccurrence', 'summaryBasis'))
                for key, limit in [('id', 80), ('title', 140), ('date', 80), ('summary', 300), ('sourceLabel', 100), ('summaryBasis', 1000)]:
                    check(text(doc[key]) and len(doc[key]) <= limit)
                check(doc['id'] not in ids and re.fullmatch(r'[A-Za-z0-9_-]+', doc['id']))
                ids.add(doc['id'])
                check(not doc['sourceLabel'].startswith('sources/') and '/' not in doc['sourceLabel'] and '\\' not in doc['sourceLabel'])
                check(doc['dateType'] in ('visit', 'test', 'interpretation', 'document', 'followup', 'updated', 'unknown'))
                check(doc['kind'] in ('document', 'followup', 'record-sequence'))
                check(integer(doc['firstOccurrence']) and integer(doc['lastOccurrence'])
                      and previous_first <= doc['firstOccurrence'] <= covered_through + 1
                      and doc['firstOccurrence'] <= doc['lastOccurrence'] <= len(group['pages']))
                doc['firstOccurrence'] = int(doc['firstOccurrence'])
                doc['lastOccurrence'] = int(doc['lastOccurrence'])
                selected = group['pages'][doc['firstOccurrence'] - 1:doc['lastOccurrence']]
                check(len({p['sourcePath'] for p in selected}) == 1)
                covered_through = max(covered_through, doc['lastOccurrence'])
                previous_first = doc['firstOccurrence']
            check(covered_through == len(group['pages']))
    return groups


def sha256(path, deadline=None):
    digest = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            if deadline:
                deadline.check()
            digest.update(block)
    return digest.hexdigest()


class Deadline:
    def __init__(self, seconds=90):
        self.end = time.monotonic() + seconds

    def check(self):
        check(time.monotonic() < self.end, 'evidence_timeout')

    def remaining(self, limit):
        self.check()
        return min(limit, self.end - time.monotonic())


def find_soffice():
    candidates = [shutil.which('soffice'), shutil.which('soffice.exe')]
    candidates += [str(p / 'LibreOffice/program/soffice.exe') for p in
                   (Path.home() / 'AppData/Local/Programs', Path('C:/Program Files'), Path('C:/Program Files (x86)'))]
    candidates += ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
    exe = next((Path(p) for p in candidates if p and Path(p).is_file()), None)
    if exe and os.name == 'nt' and exe.with_suffix('.com').is_file():
        exe = exe.with_suffix('.com')
    return exe


class Renderer:
    def __init__(self, directory, deadline):
        self.directory, self.deadline = directory, deadline
        self.version, self.version_status = 'unknown', 'probe_failed'
        self.exe = find_soffice()
        if not self.exe:
            self.version_status = 'renderer_missing'
            self.fail('evidence_renderer_missing')
        try:
            with tempfile.TemporaryDirectory(prefix='lo-', dir=self.directory.parent, ignore_cleanup_errors=True) as profile:
                result = self.run(['-env:UserInstallation=' + Path(profile).as_uri(), '--version'], 10)
            match = re.search(r'^LibreOffice (\d+(?:\.\d+){1,3})(?: [0-9a-f]{7,40})?\s*$', result.stdout.strip(), re.MULTILINE)
            self.version_status = 'identified' if match else 'unrecognized'
            if match:
                self.version = match.group(1)
        except EvidenceError:
            pass  # Version lookup must not obscure the actual rendering failure.
        self.calls = 0

    def fail(self, code):
        raise EvidenceError(code, self.version, self.version_status)

    def run(self, args, limit=30):
        try:
            timeout = self.deadline.remaining(limit)
            with subprocess.Popen([str(self.exe), *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, encoding='utf-8', errors='replace', start_new_session=os.name != 'nt',
                                  creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0) as process:
                try:
                    stdout, stderr = process.communicate(timeout=timeout)
                except subprocess.TimeoutExpired:
                    # soffice.com starts soffice.bin; killing only the launcher leaves
                    # the child holding the profile and possibly writing after failure.
                    try:
                        if os.name == 'nt':
                            subprocess.run(['taskkill.exe', '/PID', str(process.pid), '/T', '/F'],
                                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5,
                                           creationflags=subprocess.CREATE_NO_WINDOW, check=True)
                        else:
                            os.killpg(process.pid, signal.SIGKILL)
                    except (OSError, subprocess.SubprocessError):
                        process.kill()
                    try:
                        process.communicate(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.stdout.close()
                        process.stderr.close()
                    self.fail('evidence_timeout')
                result = subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)
        except OSError:
            self.fail('evidence_render_failed')
        if result.returncode:
            self.fail('evidence_render_failed')
        return result

    def render(self, inputs):
        from pypdf import PdfReader
        self.calls += 1
        folder = self.directory / f'render-{self.calls}'
        folder.mkdir()
        # Keep the LO profile shallow: its own long nested paths can crash Windows LO.
        # It remains private to this invocation and under the project's .editorlm/tmp/.
        with tempfile.TemporaryDirectory(prefix='lo-', dir=self.directory.parent, ignore_cleanup_errors=True) as profile:
            modern = any('editorlm-document-navigation' in p.read_text(encoding='utf-8') for p in inputs)
            render_inputs = inputs
            if modern:
                self.run(['-env:UserInstallation=' + Path(profile).as_uri(), '--headless', '--norestore',
                          '--nodefault', '--convert-to', 'odt', '--outdir', str(folder), *map(str, inputs)])
                render_inputs = [folder / (p.stem + '.odt') for p in inputs]
                for odt in render_inputs:
                    keep_table_rows(odt)
            self.run(['-env:UserInstallation=' + Path(profile).as_uri(), '--headless', '--norestore',
                      '--nodefault', '--convert-to', 'pdf', '--outdir', str(folder), *map(str, render_inputs)])
        outputs = [folder / (p.stem + '.pdf') for p in inputs]
        try:
            for p in outputs:
                reader = PdfReader(p)
                check(not reader.is_encrypted and len(reader.pages) > 0, 'evidence_render_failed')
                for page in reader.pages:
                    check(abs(float(page.mediabox.width) - 595.28) < 2 and
                          abs(float(page.mediabox.height) - 841.89) < 2, 'evidence_render_failed')
        except Exception:
            self.fail('evidence_render_failed')
        return outputs


def keep_table_rows(path):
    """Apply Writer's row keep setting explicitly after HTML import."""
    check(path.is_file(), 'evidence_render_failed')
    style = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0'
    table = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0'
    office = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0'
    text_ns = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0'
    fo = 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0'
    with zipfile.ZipFile(path) as source:
        files = [(info, source.read(info.filename)) for info in source.infolist()]
    updated = []
    for info, data in files:
        if info.filename == 'content.xml':
            root = ET.fromstring(data)
            styles = root.find(f'{{{office}}}automatic-styles')
            check(styles is not None, 'evidence_render_failed')
            for i, row in enumerate(root.iter(f'{{{table}}}table-row')):
                name = f'EditorLmKeepRow{i}'
                node = ET.SubElement(styles, f'{{{style}}}style', {f'{{{style}}}name':name, f'{{{style}}}family':'table-row'})
                ET.SubElement(node, f'{{{style}}}table-row-properties', {f'{{{fo}}}keep-together':'always'})
                row.set(f'{{{table}}}style-name', name)
            import copy
            existing = {n.get(f'{{{style}}}name'): n for n in styles}
            for ci, cell in enumerate(root.iter(f'{{{table}}}table-cell')):
                old_style = existing.get(cell.get(f'{{{table}}}style-name'))
                new_style = copy.deepcopy(old_style) if old_style is not None else ET.Element(f'{{{style}}}style', {f'{{{style}}}family':'table-cell'})
                new_style.set(f'{{{style}}}name', f'EditorLmCell{ci}')
                props = new_style.find(f'{{{style}}}table-cell-properties')
                if props is None: props = ET.SubElement(new_style, f'{{{style}}}table-cell-properties')
                props.set(f'{{{fo}}}padding', '0.08in')
                props.set(f'{{{fo}}}border-bottom', '0.3pt solid #dce2e8')
                styles.append(new_style)
                cell.set(f'{{{table}}}style-name', f'EditorLmCell{ci}')
                paragraphs = [n for n in cell.iter() if n.tag in (f'{{{text_ns}}}p', f'{{{text_ns}}}h')]
                for pi, paragraph in enumerate(paragraphs):
                    original_style = existing.get(paragraph.get(f'{{{text_ns}}}style-name'))
                    paragraph_style = copy.deepcopy(original_style) if original_style is not None else ET.Element(f'{{{style}}}style', {f'{{{style}}}family':'paragraph'})
                    name = f'EditorLmParagraph{ci}_{pi}'
                    paragraph_style.set(f'{{{style}}}name', name)
                    props = paragraph_style.find(f'{{{style}}}paragraph-properties')
                    if props is None: props = ET.SubElement(paragraph_style, f'{{{style}}}paragraph-properties')
                    props.set(f'{{{fo}}}keep-together', 'always')
                    if pi < len(paragraphs) - 1: props.set(f'{{{fo}}}keep-with-next', 'always')
                    styles.append(paragraph_style)
                    paragraph.set(f'{{{text_ns}}}style-name', name)
            # Writer requires an empty paragraph after an imported table. Its
            # inherited body spacing can overflow an otherwise complete final
            # page. Minimize only that generated, empty trailing paragraph;
            # never delete source pages or meaningful document content.
            body = root.find(f'{{{office}}}body/{{{office}}}text')
            if body is not None and len(body) >= 2:
                last = body[-1]
                if (body[-2].tag == f'{{{table}}}table' and last.tag == f'{{{text_ns}}}p'
                        and len(last) == 0 and not (last.text or '').strip()):
                    name = 'EditorLmTrailingParagraph'
                    node = ET.SubElement(styles, f'{{{style}}}style', {
                        f'{{{style}}}name': name, f'{{{style}}}family': 'paragraph'})
                    ET.SubElement(node, f'{{{style}}}paragraph-properties', {
                        f'{{{fo}}}margin-top': '0in', f'{{{fo}}}margin-bottom': '0in',
                        f'{{{fo}}}line-height': '1pt', f'{{{fo}}}break-before': 'auto',
                        f'{{{fo}}}break-after': 'auto'})
                    ET.SubElement(node, f'{{{style}}}text-properties', {
                        f'{{{fo}}}font-size': '1pt', f'{{{style}}}font-size-asian': '1pt',
                        f'{{{style}}}font-size-complex': '1pt'})
                    last.set(f'{{{text_ns}}}style-name', name)
            data = ET.tostring(root, encoding='utf-8', xml_declaration=True)
        updated.append((info, data))
    with zipfile.ZipFile(path, 'w') as target:
        for info, data in updated: target.writestr(info, data)


def language(root):
    path = root / '.editorlm/PROJECT_SETTINGS.md'
    if not path.is_file():
        return 'English'
    check(path.resolve().is_relative_to(root), 'invalid_evidence_path')
    match = re.search(r'^artifact_language:\s*(English|Hebrew|French|en|he|fr)\s*$', path.read_text(encoding='utf-8'), re.MULTILINE)
    check(match, 'project_settings_invalid')
    return {'en': 'English', 'he': 'Hebrew', 'fr': 'French'}.get(match[1], match[1])


def document(body, lang):
    rtl = lang == 'Hebrew'
    code = {'Hebrew': 'he', 'English': 'en', 'French': 'fr'}[lang]
    direction = 'rtl' if rtl else 'ltr'
    align = 'right' if rtl else 'left'
    return f'''<!doctype html><html lang="{code}" dir="{direction}"><head><meta charset="utf-8">
<style>@page {{size:A4;margin:20mm;}} body {{font-family:Arial;font-size:11pt;direction:{direction};text-align:{align};}}
h1 {{font-size:20pt;}} p {{margin:0 0 9pt;white-space:pre-wrap;}} table {{width:100%;border-collapse:collapse;}}
tr {{page-break-inside:avoid;}} td {{vertical-align:top;padding:5pt;}} .num {{width:55pt;text-align:center;}}
thead {{display:table-header-group;}} th {{text-align:inherit;border-bottom:1pt solid #b8c2cc;padding:6pt;}} td {{border-bottom:0.5pt solid #dde3e9;}} h1 {{color:#162b42;}} .page-link {{background:#eaf1f9;color:#174879;font-weight:bold;text-decoration:none;padding:5pt;}} .detail {{font-size:10pt;margin:4pt 0;}} a {{color:#17365d;text-decoration:underline;}} .path {{direction:ltr;unicode-bidi:embed;}}</style></head><body>{body}</body></html>'''


def covers_html(groups, directory, lang, targets=None):
    label = {'English': 'Accompanying text prepared for this packet', 'Hebrew': 'טקסט מלווה שהוכן לאסופה',
             'French': 'Texte d’accompagnement préparé pour ce dossier'}[lang]
    inputs = []
    for n, group in enumerate(groups):
        file = directory / f'cover-{n}.html'
        if 'documents' in group:
            file.write_text(section_html(group, targets or {}, lang), encoding='utf-8')
            inputs.append(file)
            continue
        file.write_text(document(f'<h1>{html.escape(group["title"])}</h1><p>{label}</p><p>' +
                                 html.escape(group['summary']).replace('\n', '<br>') + '</p>', lang), encoding='utf-8')
        inputs.append(file)
    return inputs


def target_map(groups, cover_counts, index_count):
    targets, cursor = {}, index_count + 1
    for group in groups:
        sid = group['id']
        if sid in cover_counts:
            targets[f'{sid}/0'] = cursor
            cursor += cover_counts[sid]
        for n, item in enumerate(group['pages'], 1):
            targets[f'{sid}/{n}'] = cursor
            cursor += 1
    return targets


def index_html(title, groups, targets, sources, lang):
    if groups and 'documents' in groups[0]:
        rows = [f'<tr><td>{html.escape(g["title"])}</td><td class="num">{page_link(g["id"] + "/0", targets)}</td></tr>' for g in groups]
        return document('<!-- editorlm-document-navigation --><h1>' + html.escape(title) + '</h1><table width="100%" cellpadding="7">' + ''.join(rows) + '</table>', lang)
    rows = []
    source_page = {'English': 'source page', 'Hebrew': 'עמוד מקור', 'French': 'page source'}[lang]
    for group in groups:
        sid = group['id']
        entries = []
        if f'{sid}/0' in targets:
            entries.append((f'{sid}/0', '<strong>' + html.escape(group['title']) + '</strong>'))
        for n, item in enumerate(group['pages'], 1):
            path = item['sourcePath']
            label = sources[path]['title']
            body = f'{html.escape(label)} — <span class="path">{html.escape(path)}</span> — '
            body += f'{source_page} {item["pageNumber"]}: {html.escape(item["reason"])}'
            entries.append((f'{sid}/{n}', body))
        for key, body in entries:
            rows.append(f'<tr><td><a href="{URI_PREFIX}{key}">{body}</a></td><td class="num">{targets[key]}</td></tr>')
    return document('<h1>' + html.escape(title) + '</h1><table>' + ''.join(rows) + '</table>', lang)


def page_link(key, targets):
    return f'<a class="page-link" href="{URI_PREFIX}{key}">{targets.get(key, 1)}</a>'


def page_ranges(numbers):
    ranges = []
    for number in numbers:
        if ranges and number == ranges[-1][-1] + 1:
            ranges[-1].append(number)
        else:
            ranges.append([number])
    return ', '.join(str(r[0]) if len(r) == 1 else f'{r[0]}-{r[-1]}' for r in ranges)


def section_html(group, targets, lang):
    labels = {
        'Hebrew': ['מסמך וממצא', 'תאריך', 'מקור', 'עמודי מקור', 'עמוד בתיק', 'חזרה לתוכן העניינים'],
        'English': ['Document and finding', 'Date', 'Source', 'Source pages', 'Packet page', 'Contents'],
        'French': ['Document et constat', 'Date', 'Source', 'Pages source', 'Page du dossier', 'Sommaire'],
    }[lang]
    dates = {
        'Hebrew': ['ביקור', 'בדיקה', 'פענוח', 'מסמך', 'מעקבים', 'עודכן', 'לא ידוע'],
        'English': ['Visit', 'Test', 'Interpretation', 'Document', 'Follow-up', 'Updated', 'Unknown'],
        'French': ['Visite', 'Examen', 'Interprétation', 'Document', 'Suivi', 'Mise à jour', 'Inconnue'],
    }[lang]
    date_labels = dict(zip(('visit', 'test', 'interpretation', 'document', 'followup', 'updated', 'unknown'), dates))
    rows = []
    for doc in group['documents']:
        selected = group['pages'][int(doc['firstOccurrence'])-1:int(doc['lastOccurrence'])]
        kind = '' if doc['kind'] == 'document' else ({'Hebrew':'רצף רשומות / מעקבים', 'English':'Record sequence / follow-up', 'French':'Séquence / suivi'}[lang])
        body = '<strong>' + html.escape(doc['title']) + '</strong><div class="detail">' + html.escape(doc['summary']) + '</div>'
        if kind: body += '<div class="detail">' + kind + '</div>'
        date = html.escape(date_labels[doc['dateType']]) + '<br><span dir="ltr" style="white-space:nowrap">' + html.escape(doc['date']) + '</span>'
        source_pages = page_ranges([p['pageNumber'] for p in selected])
        link = page_link(f'{group["id"]}/{doc["firstOccurrence"]}', targets)
        rows.append(f'<tr><td width="43%">{body}</td><td width="20%" nowrap>{date}</td><td width="16%">{html.escape(doc["sourceLabel"])}</td><td width="11%" dir="ltr">{source_pages}</td><td width="10%" class="num">{link}</td></tr>')
    heading = f'<h1>{html.escape(group["title"])}</h1>'
    # Repeat the chapter title and table labels on continuation pages.
    header = '<thead><tr><th colspan="5">' + html.escape(group['title']) + '<br>' + labels[5] + ': ' + page_link('toc', targets) + '</th></tr><tr>' + ''.join('<th>' + label + '</th>' for label in labels[:5]) + '</tr></thead>'
    return document('<!-- editorlm-document-navigation -->' + heading + '<table width="100%" cellpadding="6" cellspacing="0" frame="hsides" rules="rows">' + header + '<tbody>' + ''.join(rows) + '</tbody></table>', lang)


def link_annotations(page):
    return [ref.get_object() for ref in page.get('/Annots', []) if ref.get_object().get('/Subtype') == '/Link']


def rectangle(annotation, page):
    try:
        rect = [round(float(v), 6) for v in annotation['/Rect']]
        check(len(rect) == 4 and all(math.isfinite(v) for v in rect) and
              0 <= rect[0] < rect[2] <= float(page.mediabox.width) and
              0 <= rect[1] < rect[3] <= float(page.mediabox.height), 'evidence_link_invalid')
        return rect
    except (KeyError, TypeError, ValueError):
        raise EvidenceError('evidence_link_invalid')


def replace_links(writer, count, targets, navigation_pages=None):
    from pypdf.generic import ArrayObject, DictionaryObject, NameObject
    annotations = {key: [] for key in targets}
    for number in (navigation_pages if navigation_pages is not None else range(1, count + 1)):
        page = writer.pages[number - 1]
        for annotation in link_annotations(page):
            action = annotation.get('/A', {})
            uri = action.get('/URI', '')
            check(action.get('/S') == '/URI' and isinstance(uri, str) and uri.startswith(URI_PREFIX), 'evidence_link_invalid')
            key = uri[len(URI_PREFIX):]
            check(key in targets, 'evidence_link_invalid')
            rect = rectangle(annotation, page)
            annotations[key].append({'indexPage': number, 'rect': rect})
            annotation.pop('/Dest', None)
            annotation[NameObject('/A')] = DictionaryObject({NameObject('/S'): NameObject('/GoTo'),
                NameObject('/D'): ArrayObject([writer.pages[targets[key] - 1].indirect_reference, NameObject('/Fit')])})
    check(all(annotations.values()), 'evidence_link_invalid')
    return annotations


def verify_links(reader, count, targets, annotations, navigation_pages=None):
    expected = {}
    for key, locations in annotations.items():
        for location in locations:
            identity = (location['indexPage'], tuple(location['rect']), targets[key])
            expected[identity] = expected.get(identity, 0) + 1
    actual = {}
    for number in (navigation_pages if navigation_pages is not None else range(1, count + 1)):
        page = reader.pages[number - 1]
        for ann in link_annotations(page):
            try:
                action = ann['/A']
                check(action['/S'] == '/GoTo' and '/URI' not in action and '/Dest' not in ann, 'evidence_link_invalid')
                dest = action['/D']
                check(len(dest) == 2 and dest[1] == '/Fit', 'evidence_link_invalid')
                page_no = reader.get_page_number(dest[0].get_object())
                check(page_no is not None, 'evidence_link_invalid')
                identity = (number, tuple(rectangle(ann, page)), page_no + 1)
                actual[identity] = actual.get(identity, 0) + 1
            except (KeyError, TypeError, ValueError, AttributeError):
                raise EvidenceError('evidence_link_invalid')
    check(expected == actual, 'evidence_link_invalid')


def page_signature(page):
    """Content streams and geometry; not a claim of byte-identical PDF files."""
    content = page.get_contents()
    # pypdf serializes PDF real numbers at finite precision; sub-micro-point rounding
    # is not a page-order/content change (LO commonly emits more precision).
    return ([round(float(v), 6) for v in page.mediabox], [round(float(v), 6) for v in page.cropbox], int(page.get('/Rotate', 0)),
            hashlib.sha256(content.get_data() if content is not None else b'').hexdigest())
