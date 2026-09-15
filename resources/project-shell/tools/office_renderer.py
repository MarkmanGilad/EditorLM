"""Shared isolated LibreOffice process; format-specific validation stays with callers."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import json
import io
import re
import tempfile
import zipfile
import xml.etree.ElementTree as ET
import hashlib


def theme_font_policy():
    """Only the installed Latin families verified by the RTL experiment.

    Unknown families/platforms retain their original theme; never guess glyph
    coverage or silently substitute an unrelated Hebrew/Arabic font.
    """
    fonts = Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts'
    result = {}
    if os.name == 'nt':
        for family, filename in [('Calibri', 'calibri.ttf'), ('Calibri Light', 'calibril.ttf')]:
            path = fonts / filename
            if path.is_file():
                result[family] = hashlib.sha256(path.read_bytes()).hexdigest()
    return {'version': 1, 'fonts': result}


def prepare_theme_copy(source, target, policy):
    """Patch empty cs only, preserving all non-theme ZIP member bytes."""
    ns = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
    with zipfile.ZipFile(source) as original, zipfile.ZipFile(target, 'w') as derivative:
        for member in original.infolist():
            data = original.read(member)
            if member.filename.startswith('ppt/theme/') and member.filename.endswith('.xml'):
                root = ET.fromstring(data)
                changed = False
                for group in [*root.iter(ns + 'majorFont'), *root.iter(ns + 'minorFont')]:
                    latin, cs = group.find(ns + 'latin'), group.find(ns + 'cs')
                    scripts = {font.get('script') for font in group.findall(ns + 'font')}
                    if (latin is not None and cs is not None and not cs.get('typeface')
                            and latin.get('typeface') in policy['fonts'] and 'Hebr' in scripts):
                        cs.set('typeface', latin.get('typeface'))
                        changed = True
                if changed:
                    data = ET.tostring(root, encoding='utf-8', xml_declaration=True)
            derivative.writestr(member, data)


def find_soffice():
    candidates = [shutil.which('soffice'), shutil.which('soffice.exe')]
    candidates += [str(p / 'LibreOffice/program/soffice.exe') for p in
                   (Path.home() / 'AppData/Local/Programs', Path('C:/Program Files'), Path('C:/Program Files (x86)'))]
    candidates += ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
    exe = next((Path(p) for p in candidates if p and Path(p).is_file()), None)
    if exe and os.name == 'nt' and exe.with_suffix('.com').is_file():
        exe = exe.with_suffix('.com')
    return exe



def run_office(exe, args, timeout, fail, prefix="office"):
    try:
        with subprocess.Popen([str(exe), *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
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
                fail(prefix + '_timeout')
            result = subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)
    except OSError:
        fail(prefix + '_render_failed')
    if result.returncode:
        fail(prefix + '_render_failed')
    return result


def check_package(archive, fail, depth=0):
    """Only passive OOXML parts; chart workbooks are checked recursively."""
    if depth > 1:
        fail('office_active_content')
    if len(archive.namelist()) != len(set(archive.namelist())) or sum(i.file_size for i in archive.infolist()) > 512000000:
        fail('office_resource_limit')
    for entry in archive.infolist():
        lower = entry.filename.lower()
        if any(part in lower for part in ('vbaproject', '/activex/')):
            fail('office_active_content')
        if '/embeddings/' in lower:
            if not lower.endswith('.xlsx'):
                fail('office_active_content')
            with zipfile.ZipFile(io.BytesIO(archive.read(entry))) as workbook:
                check_package(workbook, fail, depth + 1)
        if lower.endswith('.xml'):
            data = archive.read(entry)
            declaration = data.replace(b'\0', b'').upper()
            if b'<!DOCTYPE' in declaration or b'<!ENTITY' in declaration:
                fail('office_active_content')
        if lower.endswith('.rels'):
            data = archive.read(entry)
            declaration = data.replace(b'\0', b'').upper()
            if b'<!DOCTYPE' in declaration or b'<!ENTITY' in declaration:
                fail('office_active_content')
            for rel in ET.fromstring(data):
                if rel.get('TargetMode', '').lower() == 'external' or re.match(r'^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|\\)', rel.get('Target', '')):
                    fail('office_external_reference')


def presentation_info(source, fail):
    """Reject active/link-bearing packages before launching Office, without fetching."""
    with zipfile.ZipFile(source) as archive:
        check_package(archive, fail)
        data = archive.read('ppt/presentation.xml')
        declaration = data.replace(b'\0', b'').upper()
        if b'<!DOCTYPE' in declaration or b'<!ENTITY' in declaration:
            fail('office_active_content')
        root = ET.fromstring(data)
        ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main'}
        count = len(root.findall('p:sldIdLst/p:sldId', ns))
        size = root.find('p:sldSz', ns)
        if count < 1 or size is None:
            fail('office_invalid_presentation')
        width, height = int(size.get('cx', '0')) / 12700, int(size.get('cy', '0')) / 12700
        if width <= 0 or height <= 0:
            fail('office_invalid_presentation')
        return count, width, height


class PresentationRenderer:
    OPTIONS = {'ExportHiddenSlides': {'type': 'boolean', 'value': 'true'},
               'ExportNotesPages': {'type': 'boolean', 'value': 'false'},
               'ExportOnlyNotesPages': {'type': 'boolean', 'value': 'false'}}

    def __init__(self, directory, fail):
        self.directory, self.fail = directory, fail
        self.theme_policy = theme_font_policy()
        self.exe = find_soffice()
        if not self.exe:
            fail('office_renderer_missing')
        with tempfile.TemporaryDirectory(prefix='lo-', dir=directory, ignore_cleanup_errors=True) as profile:
            result = run_office(self.exe, ['-env:UserInstallation=' + Path(profile).as_uri(), '--version'], 10, fail)
        match = re.search(r'^LibreOffice (\d+(?:\.\d+){1,3})(?: [0-9a-f]{7,40})?\s*$', result.stdout.strip(), re.MULTILINE)
        if not match:
            fail('office_version_unidentified')
        self.version = match[1]

    def render(self, source, directory):
        from pypdf import PdfReader
        count, width, height = presentation_info(source, self.fail)
        with tempfile.TemporaryDirectory(prefix='lo-', dir=self.directory, ignore_cleanup_errors=True) as profile:
            temporary_source = Path(profile) / source.name
            prepare_theme_copy(source, temporary_source, self.theme_policy)
            run_office(self.exe, ['-env:UserInstallation=' + Path(profile).as_uri(), '--headless', '--norestore', '--nodefault',
                       '--convert-to', 'pdf:impress_pdf_Export:' + json.dumps(self.OPTIONS, separators=(',', ':')),
                       '--outdir', str(directory), str(temporary_source)], min(600, max(80, count * 5)), self.fail)
        output = directory / (source.stem + '.pdf')
        if not output.is_file() or output.stat().st_size > 128000000:
            self.fail('office_render_failed')
        reader = PdfReader(output)
        if reader.is_encrypted or len(reader.pages) != count:
            self.fail('office_slide_mapping_failed')
        for page in reader.pages:
            if abs(float(page.mediabox.width) - width) > 2 or abs(float(page.mediabox.height) - height) > 2:
                self.fail('office_slide_mapping_failed')
        return output
