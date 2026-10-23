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
import platform
import posixpath
from copy import deepcopy
from urllib.parse import unquote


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


PRESENTATION_MEDIA_TYPES = {
    ns + '/' + kind for ns in (
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'http://purl.oclc.org/ooxml/officeDocument/relationships') for kind in ('audio', 'video')
} | {'http://schemas.microsoft.com/office/2007/relationships/media'}


def presentation_media_relation(part, relation):
    return (part.startswith('ppt/') and part.endswith('.xml.rels')
            and relation.get('Type') in PRESENTATION_MEDIA_TYPES)


def presentation_hyperlink_relation(part, relation):
    return (part.startswith('ppt/') and part.endswith('.xml.rels')
            and relation.get('Type') in {
                'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
                'http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink'})


def presentation_object_relation(part, relation):
    return (part.startswith('ppt/slides/') and part.endswith('.xml.rels')
            and relation.get('Type') in {
                'http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject',
                'http://purl.oclc.org/ooxml/officeDocument/relationships/oleObject'})


def relationship_part_target(relpart, target):
    folder = posixpath.dirname(posixpath.dirname(relpart))
    return posixpath.normpath(posixpath.join(folder, unquote(target))) if not target.startswith('/') else unquote(target)[1:]


def check_package(archive, fail, depth=0, passive_word_links=False, passive_word_template=False,
                  passive_presentation_media=False):
    """Only passive OOXML parts; chart workbooks are checked recursively."""
    if depth > 1:
        fail('office_active_content')
    if len(archive.namelist()) != len(set(archive.namelist())) or sum(i.file_size for i in archive.infolist()) > 512000000:
        fail('office_resource_limit')
    passive_objects = set()
    if passive_presentation_media:
        for name in archive.namelist():
            if not name.startswith('ppt/slides/') or not name.endswith('.xml.rels'): continue
            data = archive.read(name)
            if b'<!DOCTYPE' in data.replace(b'\0', b'').upper() or b'<!ENTITY' in data.replace(b'\0', b'').upper():
                fail('office_active_content')
            for relation in ET.fromstring(data):
                if presentation_object_relation(name, relation) and relation.get('TargetMode', '').lower() != 'external':
                    target = relationship_part_target(name, relation.get('Target', ''))
                    if target.startswith('ppt/embeddings/') and target.endswith('.bin'):
                        passive_objects.add(target)
    for entry in archive.infolist():
        lower = entry.filename.lower()
        if any(part in lower for part in ('vbaproject', '/activex/')):
            fail('office_active_content')
        if '/embeddings/' in lower:
            if entry.filename in passive_objects:
                continue  # Removed in full; only the checked cached picture reaches Office.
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
                    if passive_presentation_media and (presentation_media_relation(entry.filename, rel)
                                                       or presentation_hyperlink_relation(entry.filename, rel)):
                        continue  # Removed from a private rendering input before Office starts.
                    if (passive_word_links and lower.startswith('word/') and lower.endswith('.xml.rels')
                        and rel.get('Type') == 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'):
                        continue
                    if (passive_word_template and lower == 'word/_rels/settings.xml.rels'
                        and rel.get('Type') == 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate'):
                        continue
                    fail('office_external_reference')


def presentation_info(source, fail, *, passive_media=False):
    """Reject active/link-bearing packages before launching Office, without fetching."""
    with zipfile.ZipFile(source) as archive:
        check_package(archive, fail, passive_presentation_media=passive_media)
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


def prepare_presentation_copy(source, target, fail):
    """Create a passive disposable render input, preserving posters and text.

    Media/links are disabled; OLE binaries are removed and replaced only when
    an unambiguous local cached preview and frame geometry are available.
    The sanitized archive is checked again with no exemptions before use.
    """
    # python-pptx already requires lxml. Preserve namespace declarations used
    # by OOXML mc:Requires/Ignorable values, which ElementTree drops on write.
    from lxml import etree as ET
    with zipfile.ZipFile(source) as archive:
        check_package(archive, fail, passive_presentation_media=True)
        parts = {entry.filename: archive.read(entry) for entry in archive.infolist()}
        excluded = []
        disabled_links = []
        excluded_objects = []
        remove_parts = set()
        for name, data in list(parts.items()):
            if not name.startswith('ppt/') or not name.endswith('.xml.rels'): continue
            rels = ET.fromstring(data)
            removed = set()
            media_ids = set()
            folder, filename = posixpath.split(name)
            part = posixpath.join(posixpath.dirname(folder), filename[:-5])
            for relation in list(rels):
                is_media = presentation_media_relation(name, relation)
                is_link = presentation_hyperlink_relation(name, relation)
                is_object = presentation_object_relation(name, relation)
                if not is_media and not is_link and not is_object: continue
                media_target = relation.get('Target', '')
                external = relation.get('TargetMode', '').lower() == 'external' or bool(
                    re.match(r'^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|\\)', media_target))
                resolved = relationship_part_target(name, media_target)
                if is_link and not external: continue
                if is_object:
                    if external or not resolved.startswith('ppt/embeddings/') or not resolved.endswith('.bin'):
                        fail('office_active_content')
                    remove_parts.add(resolved)
                    excluded_objects.append(dict(sourcePart=part, relationshipId=relation.get('Id'),
                        coverage='cached-preview-only', target=media_target))
                elif is_media:
                    media_ids.add(relation.get('Id'))
                    excluded.append(dict(sourcePart=part, relationshipId=relation.get('Id'), target=media_target,
                        referenceKind='external' if external else 'internal',
                        assetPresent=False if external else resolved in parts, coverage='not-reviewed'))
                else:
                    disabled_links.append(dict(sourcePart=part, relationshipId=relation.get('Id'), target=media_target))
                removed.add(relation.get('Id'))
                rels.remove(relation)
            if not removed: continue
            if part not in parts: fail('office_invalid_presentation')
            tree = ET.fromstring(parts[part])
            drawing = ('http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main')
            presentation = ('http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main')
            remove_tags = {'{' + ns + '}' + tag for ns in drawing for tag in ('videoFile', 'audioFile', 'quickTimeFile', 'wavAudioFile', 'snd')}
            remove_tags |= {'{http://schemas.microsoft.com/office/powerpoint/2010/main}media'}
            if media_ids: remove_tags |= {'{' + ns + '}timing' for ns in presentation}
            rel_ns = ('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships')
            def clean(parent):
                for child in list(parent):
                    if child.tag in {'{' + ns + '}graphicFrame' for ns in presentation} and any(
                            node.tag in {'{' + ns + '}oleObj' for ns in presentation} for node in child.iter()):
                        pictures = [pic for obj in child.iter() if obj.tag in {'{' + ns + '}oleObj' for ns in presentation}
                                    for pic in obj if pic.tag in {'{' + ns + '}pic' for ns in presentation}]
                        if len(pictures) != 1: fail('office_object_preview_missing')
                        picture = deepcopy(pictures[0])
                        blips = [node for node in picture.iter() if node.tag in {'{' + ns + '}blip' for ns in drawing}]
                        picture_ids = [node.get('{' + ns + '}embed') for node in blips for ns in rel_ns if node.get('{' + ns + '}embed')]
                        if not picture_ids: fail('office_object_preview_missing')
                        for identity in picture_ids:
                            image = next((r for r in rels if r.get('Id') == identity), None)
                            if image is None or not image.get('Type', '').endswith('/image') or image.get('TargetMode', '').lower() == 'external' or relationship_part_target(name, image.get('Target', '')) not in parts:
                                fail('office_object_preview_missing')
                        # Preserve the frame's position/size in its passive replacement.
                        transform = next((node for node in child if node.tag in {'{' + ns + '}xfrm' for ns in presentation}), None)
                        properties = next((node for node in picture if node.tag in {'{' + ns + '}spPr' for ns in presentation}), None)
                        if transform is None or properties is None: fail('office_object_preview_missing')
                        for node in list(properties):
                            if node.tag in {'{' + ns + '}xfrm' for ns in drawing}: properties.remove(node)
                        transform = deepcopy(transform)
                        namespace_index = presentation.index(child.tag.split('}')[0][1:])
                        transform.tag = '{' + drawing[namespace_index] + '}xfrm'
                        properties.insert(0, transform)
                        position = list(parent).index(child)
                        parent.remove(child); parent.insert(position, picture)
                        clean(picture)
                        continue
                    is_hyperlink = child.tag in {'{' + ns + '}' + tag for ns in drawing for tag in ('hlinkClick', 'hlinkMouseOver')}
                    disabled_hyperlink = is_hyperlink and (child.get('action', '').lower().startswith('ppaction://media')
                        or any(child.get('{' + ns + '}id') in removed for ns in rel_ns))
                    if child.tag in remove_tags or disabled_hyperlink:
                        parent.remove(child)
                    else:
                        clean(child)
            clean(tree)
            if any(value in removed and any(key.startswith('{' + ns + '}') for ns in rel_ns)
                   for node in tree.iter() for key, value in node.attrib.items()):
                fail('office_unsupported_media_reference')
            parts[part] = ET.tostring(tree, encoding='utf-8', xml_declaration=True)
            parts[name] = ET.tostring(rels, encoding='utf-8', xml_declaration=True)
        for name in remove_parts: parts.pop(name, None)
        if remove_parts:
            content_types = ET.fromstring(parts['[Content_Types].xml'])
            for node in list(content_types):
                if node.get('PartName', '').lstrip('/') in remove_parts: content_types.remove(node)
            parts['[Content_Types].xml'] = ET.tostring(content_types, encoding='utf-8', xml_declaration=True)
        with zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED) as derivative:
            for name, data in parts.items(): derivative.writestr(name, data)
    with zipfile.ZipFile(target) as derivative:
        check_package(derivative, fail)
    return dict(scope='static-slides-only', excludedMedia=excluded, disabledHyperlinks=disabled_links,
                embeddedObjects=excluded_objects,
                note='Video/audio playback and dynamic content are not covered; posters are static images only.',
                renderInputSha256=hashlib.sha256(Path(target).read_bytes()).hexdigest())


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
        count, width, height = presentation_info(source, self.fail, passive_media=True)
        with tempfile.TemporaryDirectory(prefix='lo-', dir=self.directory, ignore_cleanup_errors=True) as profile:
            temporary_source = Path(profile) / source.name
            static_source = Path(profile) / 'static-input.pptx'
            self.media_coverage = prepare_presentation_copy(source, static_source, self.fail)
            prepare_theme_copy(static_source, temporary_source, self.theme_policy)
            self.media_coverage['renderInputSha256'] = hashlib.sha256(temporary_source.read_bytes()).hexdigest()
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


def document_font_environment():
    """Fingerprint available font files, without installing or substituting fonts."""
    if os.name == 'nt':
        roots = [Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts',
                 Path(os.environ.get('LOCALAPPDATA', str(Path.home() / 'AppData/Local'))) / 'Microsoft/Windows/Fonts']
    elif platform.system() == 'Darwin':
        roots = [Path('/System/Library/Fonts'), Path('/Library/Fonts'), Path.home() / 'Library/Fonts']
    else:
        roots = [Path('/usr/share/fonts'), Path('/usr/local/share/fonts'), Path.home() / '.fonts', Path.home() / '.local/share/fonts']
    fonts, unavailable = [], []
    for root in roots:
        if not root.is_dir(): continue
        try:
            for file in sorted(root.rglob('*')):
                if not file.is_file() or file.suffix.lower() not in ('.ttf', '.otf', '.ttc', '.otc'): continue
                digest = hashlib.sha256()
                with file.open('rb') as stream:
                    for block in iter(lambda: stream.read(1024 * 1024), b''): digest.update(block)
                fonts.append({'path': str(file), 'sha256': digest.hexdigest()})
        except OSError:
            unavailable.append(str(root))
    return {'platform': platform.platform(), 'files': fonts, 'unavailableRoots': unavailable,
            'substitutionPolicy': 'none; actual Writer font selection is not verified'}


def document_renderer_environment(executable):
    """Fingerprint renderer file identities/timestamps, including resources.

    Version text alone cannot detect an in-place library/configuration update.
    The compact digest is independent of filesystem enumeration order.
    """
    executable = Path(executable).resolve(strict=True)
    root = executable.parent.parent
    files = []
    total = 0
    def traversal_error(error): raise error
    for directory, children, names in os.walk(root, followlinks=False, onerror=traversal_error):
        for name in children:
            child = Path(directory) / name
            if child.is_symlink() or getattr(child, 'is_junction', lambda: False)(): raise ValueError('writer_environment_directory_link')
        for name in names:
            file = Path(directory) / name
            if not file.is_file(): raise ValueError('writer_environment_special_file')
            stat = file.stat()
            total += stat.st_size
            if len(files) >= 50000 or total > 4 * 1024 * 1024 * 1024: raise ValueError('writer_environment_resource_limit')
            files.append((file.relative_to(root).as_posix(), stat.st_size,
                          str(stat.st_mtime_ns), str(stat.st_ctime_ns), str(stat.st_ino)))
    digest = hashlib.sha256()
    for row in sorted(files):
        digest.update(json.dumps(row, ensure_ascii=False, separators=(',', ':')).encode('utf-8') + b'\n')
    return {'schemaVersion': 1, 'basis': 'file-metadata-v1', 'executable': str(executable), 'installationRoot': str(root),
            'fileCount': len(files), 'sizeBytes': total, 'sha256': digest.hexdigest()}


def select_current_document_view(root, source_part, fail, source_paths=None):
    """Normalize supported revisions/comments only in a private rendering copy."""
    from lxml import etree as XML
    w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    old_properties = {w + n for n in ('rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange',
        'trPrChange', 'tcPrChange', 'tblGridChange', 'tblPrExChange', 'numberingChange')}
    excluded = {w + n for n in ('del', 'moveFrom', 'comment', 'commentReference', 'commentRangeStart', 'commentRangeEnd',
        'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd', 'trackRevisions', 'revisionView')} | old_properties
    included = {w + 'ins', w + 'moveTo'}
    records = []
    original_paths = source_paths if source_paths is not None else {node: root.getroottree().getpath(node) for node in root.iter() if isinstance(node.tag, str)}

    def visit(node):
        if not isinstance(node.tag, str): return [node]
        local = XML.QName(node).localname
        if node.tag == '{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent':
            fallbacks = node.findall('{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback')
            if len(fallbacks) != 1: fail('writer_alternate_fallback_unavailable')
            records.append({'sourcePart': source_part, 'structuralPath': original_paths[node],
                            'component': local, 'action': 'selected_supported_fallback'})
            replacements = []
            for child in list(fallbacks[0]): replacements.extend(visit(child))
            return replacements
        if node.tag.startswith(w) and (local in ('cellDel', 'cellIns', 'cellMerge') or local.startswith('customXml') and 'Range' in local):
            fail('writer_revision_structure_unverified')
        if node.tag in (w + 'del', w + 'moveFrom') and node.getparent() is not None and node.getparent().tag in (w + 'rPr', w + 'trPr', w + 'tcPr'):
            fail('writer_revision_structure_unverified')
        if node.tag in excluded:
            records.append({'sourcePart': source_part, 'structuralPath': original_paths[node], 'component': local, 'action': 'excluded_from_current_view'})
            return []
        for child in list(node):
            replacements = visit(child); index = node.index(child); node.remove(child)
            for replacement in replacements: node.insert(index, replacement); index += 1
        if node.tag in included:
            records.append({'sourcePart': source_part, 'structuralPath': original_paths[node], 'component': local, 'action': 'retained_current_content'})
            return list(node)
        return [node]

    visit(root)
    return records


def freeze_document_fields(root, source_part, fail, source_paths=None):
    """Retain cached field results as ordinary XML; never evaluate instructions."""
    from lxml import etree as XML
    w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    if not any(node.tag in {w + t for t in ('fldSimple', 'fldChar', 'instrText', 'delInstrText')} for node in root.iter()): return []
    records = []
    original_paths = source_paths if source_paths is not None else {node: root.getroottree().getpath(node) for node in root.iter() if isinstance(node.tag, str)}
    independent = {w + n for n in ('footnote', 'endnote', 'comment', 'txbxContent')}
    content = {w + n for n in ('t', 'tab', 'br', 'cr', 'noBreakHyphen', 'softHyphen', 'drawing', 'pict', 'object', 'sym')}

    def story(story_root):
        stack = []

        def visit(node):
            if not isinstance(node.tag, str): return [node]
            if node is not story_root and node.tag in independent:
                story(node)
                return [node]
            location = {'sourcePart': source_part, 'structuralPath': original_paths[node]}
            if node.tag == w + 'delInstrText': fail('writer_revision_field_unverified')
            if node.tag == w + 'fldSimple':
                frame = {'phase': 'result', 'seen': False, 'kind': 'simple', **location}
                stack.append(frame)
                children = []
                for child in list(node): children.extend(visit(child))
                if not stack or stack[-1] is not frame: fail('writer_invalid_field_structure')
                stack.pop()
                if not frame['seen']: fail('writer_field_result_missing')
                records.append({**location, 'kind': 'simple'})
                return children
            if node.tag == w + 'fldChar':
                kind = node.get(w + 'fldCharType')
                if kind == 'begin': stack.append({'phase': 'instruction', 'seen': False, 'kind': 'complex', **location})
                elif kind == 'separate':
                    if not stack or stack[-1]['kind'] != 'complex' or stack[-1]['phase'] != 'instruction': fail('writer_invalid_field_structure')
                    stack[-1]['phase'] = 'result'
                elif kind == 'end':
                    if not stack or stack[-1]['kind'] != 'complex': fail('writer_invalid_field_structure')
                    frame = stack.pop()
                    if frame['phase'] != 'result' or not frame['seen']: fail('writer_field_result_missing')
                    records.append({k: frame[k] for k in ('sourcePart', 'structuralPath', 'kind')})
                else: fail('writer_invalid_field_structure')
                return []
            if node.tag == w + 'instrText':
                if not stack or stack[-1]['kind'] != 'complex' or stack[-1]['phase'] != 'instruction': fail('writer_invalid_field_structure')
                return []
            if node.tag in content:
                if node.tag != w + 't' or node.text:
                    for frame in stack:
                        if frame['phase'] == 'result': frame['seen'] = True
                if any(frame['phase'] != 'result' for frame in stack): return []
            for child in list(node):
                replacements = visit(child)
                index = node.index(child)
                node.remove(child)
                for replacement in replacements:
                    node.insert(index, replacement); index += 1
            return [node]

        visit(story_root)
        if stack: fail('writer_invalid_field_structure')

    story(root)
    return records


def prepare_document_copy(data, fail, detach_template=False):
    """Prepare a private current-content view without loading or updating fields.

    The resulting package must pass the unchanged strict package check. Field
    results are frozen; absent or structurally ambiguous results stay blocked.
    """
    from lxml import etree as XML
    ns_w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    ns_r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        check_package(archive, fail, passive_word_links=True, passive_word_template=detach_template)
        if 'word/document.xml' not in archive.namelist(): fail('writer_invalid_document')
        files = {entry.filename: archive.read(entry) for entry in archive.infolist()}
        if any(n.startswith('/') or '\\' in n or '..' in n.split('/') for n in files): fail('writer_invalid_part_path')
        parser = XML.XMLParser(resolve_entities=False, load_dtd=False, no_network=True)
        frozen_fields, view_changes = [], []
        for name, content in files.items():
            if name.endswith('.rels'):
                owner = '' if name == '_rels/.rels' else name.replace('/_rels/', '/')[:-5]
                for relation in XML.fromstring(content, parser):
                    if relation.get('TargetMode', '').lower() == 'external': continue
                    target = unquote(relation.get('Target', '').split('#', 1)[0])
                    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(owner), target)) if not target.startswith('/') else target[1:]
                    if '\\' in target or resolved not in files: fail('writer_invalid_internal_reference')
            if name.startswith('word/') and name.endswith('.xml'):
                root = XML.fromstring(content, parser)
                source_paths = {node: root.getroottree().getpath(node) for node in root.iter() if isinstance(node.tag, str)}
                changes = select_current_document_view(root, name, fail, source_paths)
                view_changes.extend(changes)
                records = freeze_document_fields(root, name, fail, source_paths)
                if records or changes:
                    frozen_fields.extend(records)
                    files[name] = XML.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
        removed = []
        for name in list(files):
            if not name.startswith('word/') or not name.endswith('.xml.rels'): continue
            rels = XML.fromstring(files[name], parser)
            external = [r for r in rels if r.get('TargetMode', '').lower() == 'external'
                        or re.match(r'^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|\\)', r.get('Target', ''))]
            if not external: continue
            # word/_rels/header1.xml.rels -> word/header1.xml
            owner = name.replace('/_rels/', '/')[:-5]
            if owner not in files: fail('writer_invalid_link_owner')
            root = XML.fromstring(files[owner], parser)
            ids = [r.get('Id') for r in rels]
            if any(not key for key in ids) or len(ids) != len(set(ids)): fail('writer_invalid_link_identity')
            for relation in external:
                key = relation.get('Id'); occurrences = 0
                attached = (detach_template and owner == 'word/settings.xml' and
                    relation.get('Type') == ns_r + '/attachedTemplate')
                for node in root.iter():
                    for attribute, value in list(node.attrib.items()):
                        if attribute.startswith('{' + ns_r + '}') and value == key:
                            if attached and node.tag == '{' + ns_w + '}attachedTemplate' and attribute == '{' + ns_r + '}id':
                                node.getparent().remove(node); occurrences += 1
                                continue
                            if node.tag != '{' + ns_w + '}hyperlink' or attribute != '{' + ns_r + '}id':
                                fail('writer_nonpassive_hyperlink_reference')
                            del node.attrib[attribute]; occurrences += 1
                rels.remove(relation)
                removed.append({'sourcePart': owner, 'relationshipId': key, 'occurrences': occurrences,
                                **({'kind': 'attachedTemplate'} if attached else {})})
            files[owner] = XML.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
            files[name] = XML.tostring(rels, xml_declaration=True, encoding='UTF-8', standalone=True)
        output = io.BytesIO()
        if removed or frozen_fields or view_changes:
            with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as copy:
                for name, content in files.items(): copy.writestr(name, content)
            prepared = output.getvalue()
        else: prepared = data
        with zipfile.ZipFile(io.BytesIO(prepared)) as copy: check_package(copy, fail)
        return prepared, {'policy': 'passive-word-links-removed-v1; stored-field-results-v1',
                          'removedLinks': removed, 'frozenFields': frozen_fields,
                          'currentViewChanges': view_changes,
                          'viewPolicy': 'current-content-without-comments-v1; structural revision exceptions remain blocked',
                          'fieldResultStatus': 'stored-content-only; currency and meaning require source review',
                          'renderInputSha256': hashlib.sha256(prepared).hexdigest()}


def prepare_spreadsheet_copy(data, fail):
    """Freeze stored cell results in a private XLSX, never evaluate formulas.

    This is a rendering input, not a corrected or complete source. Unsupported
    active content and absent cached results prevent rendering altogether.
    """
    from lxml import etree as XML
    ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    rel_ns = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    parser = XML.XMLParser(resolve_entities=False, load_dtd=False, no_network=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or len(names) > 10000 or sum(i.file_size for i in archive.infolist()) > 128000000:
            fail('calc_resource_limit')
        if any(n.startswith('/') or '\\' in n or '..' in n.split('/') for n in names): fail('calc_invalid_part_path')
        files = {n: archive.read(n) for n in names}
    if 'xl/workbook.xml' not in files: fail('calc_invalid_workbook')
    trees = {}
    for name, content in files.items():
        lower = name.lower()
        if any(key in lower for key in ('vbaproject', '/activex/', '/embeddings/', '/externallinks/', '/querytables/', '/connections.', '/webextensions/', '/pivot')):
            fail('calc_active_content')
        if lower.endswith(('.xml', '.rels')):
            if b'<!DOCTYPE' in content.replace(b'\0', b'').upper() or b'<!ENTITY' in content.replace(b'\0', b'').upper(): fail('calc_active_content')
            trees[name] = XML.fromstring(content, parser)
    workbook = trees['xl/workbook.xml']
    if workbook.tag != '{' + ns + '}workbook': fail('calc_invalid_workbook')
    frozen, removed, shown, alternatives = [], [], [], []
    mc = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'
    for name, root in trees.items():
        paths = {node: root.getroottree().getpath(node) for node in root.iter() if isinstance(node.tag, str)}
        def select(parent):
            for node in list(parent):
                if node.tag != mc + 'AlternateContent':
                    select(node)
                    continue
                fallbacks = node.findall(mc + 'Fallback')
                if len(fallbacks) != 1: fail('calc_unsupported_alternate_content')
                fallback = fallbacks[0]
                alternatives.append({'sourcePart': name, 'structuralPath': paths[node], 'selected': 'Fallback'})
                # Visit only the selected branch, exactly like the inventory.
                select(fallback)
                index = parent.index(node)
                for child in list(fallback):
                    fallback.remove(child); parent.insert(index, child); index += 1
                parent.remove(node)
        select(root)
    for name, root in trees.items():
        if name.endswith('.rels'):
            owner = '' if name == '_rels/.rels' else name.replace('/_rels/', '/')[:-5]
            ids = [r.get('Id') for r in root]
            if any(not key for key in ids) or len(ids) != len(set(ids)): fail('calc_invalid_relationship')
            for relation in list(root):
                target = relation.get('Target', '')
                external = relation.get('TargetMode', '').lower() == 'external' or re.match(r'^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|\\)', target)
                if external:
                    if (not owner.startswith('xl/worksheets/') or owner not in trees
                            or relation.get('Type') != rel_ns + '/hyperlink'): fail('calc_external_reference')
                    references = [(node, attr) for node in trees[owner].iter() for attr, value in node.attrib.items()
                                  if attr.startswith('{' + rel_ns + '}') and value == relation.get('Id')]
                    if any(node.tag != '{' + ns + '}hyperlink' or attr != '{' + rel_ns + '}id' for node, attr in references): fail('calc_nonpassive_hyperlink')
                    for node, _ in references: node.getparent().remove(node)
                    removed.append({'sourcePart': owner, 'relationshipId': relation.get('Id'), 'occurrences': len(references)})
                    root.remove(relation)
                else:
                    target = unquote(target.split('#', 1)[0])
                    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(owner), target)) if not target.startswith('/') else target[1:]
                    if '\\' in target or resolved not in files: fail('calc_invalid_internal_reference')
        for node in list(root.iter()):
            if node.tag in tuple('{' + ns + '}' + name for name in
                                ('definedName', 'calculatedColumnFormula', 'totalsRowFormula', 'formula', 'formula1', 'formula2')):
                fail('calc_unsupported_formula_context')
            if node.tag == '{http://schemas.openxmlformats.org/drawingml/2006/chart}f':
                # Chart addresses may refer only to a literal local sheet/range.
                # Names, external books and expression/function references need
                # a separate fidelity policy, not calculation during viewing.
                if not re.fullmatch(r"(?:'[^\[\]]*(?:''[^\[\]]*)*'|[A-Za-z_][A-Za-z0-9_ ]*)!\$?[A-Z]{1,3}\$?[1-9][0-9]{0,6}(?::\$?[A-Z]{1,3}\$?[1-9][0-9]{0,6})?", node.text or ''):
                    fail('calc_unsupported_chart_reference')
            if node.tag != '{' + ns + '}f': continue
            cell = node.getparent()
            if not name.startswith('xl/worksheets/') or cell.tag != '{' + ns + '}c': fail('calc_unsupported_formula_context')
            values = cell.findall('{' + ns + '}v')
            if len(values) != 1 or values[0].text is None: fail('calc_missing_stored_formula_result')
            kind, value = cell.get('t', 'n'), values[0].text
            if kind not in ('n', 'str', 'b', 'e'): fail('calc_unsupported_formula_result')
            frozen.append({'sourcePart': name, 'cell': cell.get('r'), 'formula': node.text or '', 'type': kind, 'storedValue': value})
            cell.remove(node)
            if kind == 'str':
                cell.remove(values[0]); cell.set('t', 'inlineStr')
                inline = XML.SubElement(cell, '{' + ns + '}is')
                text = XML.SubElement(inline, '{' + ns + '}t'); text.text = value
                text.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    for sheet in workbook.findall('{' + ns + '}sheets/{' + ns + '}sheet'):
        if sheet.get('state', 'visible') != 'visible':
            shown.append({'sheetName': sheet.get('name'), 'originalState': sheet.get('state')})
            sheet.set('state', 'visible')
    calc = workbook.find('{' + ns + '}calcPr')
    if calc is not None: workbook.remove(calc)
    XML.SubElement(workbook, '{' + ns + '}calcPr', calcMode='manual', fullCalcOnLoad='0', forceFullCalc='0')
    # A stale calculation chain must not trigger formula repair/reconstruction.
    files.pop('xl/calcChain.xml', None); trees.pop('xl/calcChain.xml', None)
    for name, root in trees.items():
        if name.endswith('.rels'):
            for relation in list(root):
                if relation.get('Type') == rel_ns + '/calcChain': root.remove(relation)
        if name == '[Content_Types].xml':
            for entry in list(root):
                if entry.get('PartName') == '/xl/calcChain.xml': root.remove(entry)
        files[name] = XML.tostring(root, encoding='UTF-8', xml_declaration=True)
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items(): archive.writestr(name, content)
    prepared = output.getvalue()
    with zipfile.ZipFile(io.BytesIO(prepared)) as archive: check_package(archive, fail)
    return prepared, {'policy': 'stored-cell-results-only-v1; passive-links-removed; hidden-sheets-shown; alternate-fallback-v1',
                      'frozenFormulas': frozen, 'removedLinks': removed, 'shownSheets': shown,
                      'alternateChoices': alternatives,
                      'renderInputSha256': hashlib.sha256(prepared).hexdigest(),
                      'resultStatus': 'Stored results may be stale; no formula was evaluated by this preparation.'}


class DocumentRenderer:
    """Writer derivative only. Logical component mapping remains a separate review."""
    OPTIONS = {'ExportNotes': {'type': 'boolean', 'value': 'false'}}

    def __init__(self, directory, fail, *, detach_template=False):
        self.directory, self.fail = Path(directory), fail
        self.detach_template = detach_template
        self.exe = find_soffice()
        if not self.exe: fail('office_renderer_missing')
        with tempfile.TemporaryDirectory(prefix='writer-', dir=self.directory, ignore_cleanup_errors=True) as profile:
            result = run_office(self.exe, ['-env:UserInstallation=' + Path(profile).as_uri(), '--version'], 10, fail, 'writer')
        match = re.search(r'^LibreOffice (\d+(?:\.\d+){1,3})(?: [0-9a-f]{7,40})?\s*$', result.stdout.strip(), re.MULTILINE)
        if not match: fail('office_version_unidentified')
        self.version = match[1]

    def environment(self):
        try: return document_renderer_environment(self.exe)
        except (OSError, ValueError): self.fail('writer_environment_unavailable')

    def render(self, source, directory):
        from pypdf import PdfReader
        source, directory = Path(source), Path(directory)
        before = source.read_bytes()
        source_sha = hashlib.sha256(before).hexdigest()
        prepared, link_policy = prepare_document_copy(before, self.fail, self.detach_template)
        renderer_environment = self.environment()
        fonts = document_font_environment()
        # Fresh private output prevents stale PDF reuse after converter failure.
        with tempfile.TemporaryDirectory(prefix='writer-', dir=self.directory, ignore_cleanup_errors=True) as profile:
            profile = Path(profile)
            copy = profile / 'source.docx'; copy.write_bytes(prepared)
            output_dir = profile / 'output'; output_dir.mkdir()
            run_office(self.exe, ['-env:UserInstallation=' + (profile / 'profile').as_uri(), '--headless', '--norestore', '--nodefault',
                '--convert-to', 'pdf:writer_pdf_Export:' + json.dumps(self.OPTIONS, separators=(',', ':')),
                '--outdir', str(output_dir), str(copy)], 120, self.fail, 'writer')
            output = output_dir / 'source.pdf'
            if not output.is_file() or not 0 < output.stat().st_size <= 128000000: self.fail('writer_render_failed')
            reader = PdfReader(output, strict=True)
            if reader.is_encrypted or not 1 <= len(reader.pages) <= 10000: self.fail('writer_invalid_pdf')
            pages = []
            for i, page in enumerate(reader.pages, 1):
                width, height = float(page.mediabox.width), float(page.mediabox.height)
                if not 0 < width <= 14400 or not 0 < height <= 14400: self.fail('writer_invalid_pdf')
                pages.append({'page': i, 'widthPoints': width, 'heightPoints': height})
            data = output.read_bytes()
        if source.read_bytes() != before: self.fail('writer_source_changed')
        if document_font_environment() != fonts: self.fail('writer_fonts_changed')
        if self.environment() != renderer_environment: self.fail('writer_environment_changed')
        pdf_sha = hashlib.sha256(data).hexdigest()
        provenance = {'schemaVersion': 1, 'sourceSha256': source_sha, 'pdfSha256': pdf_sha,
            'renderer': 'LibreOffice Writer', 'rendererVersion': self.version, 'options': self.OPTIONS,
            'rendererEnvironment': renderer_environment,
            'revisionPolicy': 'current-text-without-deletions; agreement requires visual verification',
            'linkPolicy': link_policy,
            'fontEnvironment': fonts, 'pages': pages, 'mappingStatus': 'unresolved', 'visualVerified': False}
        identity = hashlib.sha256(json.dumps(provenance, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
        target = directory / ('writer-' + identity + '.pdf')
        if target.exists():
            if target.read_bytes() != data: self.fail('writer_derivative_changed')
        else:
            with target.open('xb') as stream: stream.write(data)
        return {'path': str(target), 'derivativeId': identity, **provenance}


class SpreadsheetRenderer(DocumentRenderer):
    """Calc view of frozen stored results; original sheet/anchor mapping is separate."""
    OPTIONS = {'SinglePageSheets': {'type': 'boolean', 'value': 'true'}}

    def render(self, source, directory):
        from pypdf import PdfReader
        source, directory = Path(source), Path(directory)
        before = source.read_bytes()
        prepared, policy = prepare_spreadsheet_copy(before, self.fail)
        environment, fonts = self.environment(), document_font_environment()
        with tempfile.TemporaryDirectory(prefix='calc-', dir=self.directory, ignore_cleanup_errors=True) as temporary:
            temporary = Path(temporary)
            copy = temporary / 'source.xlsx'; copy.write_bytes(prepared)
            output_dir = temporary / 'output'; output_dir.mkdir()
            run_office(self.exe, ['-env:UserInstallation=' + (temporary / 'profile').as_uri(), '--headless', '--norestore', '--nodefault',
                '--convert-to', 'pdf:calc_pdf_Export:' + json.dumps(self.OPTIONS, separators=(',', ':')),
                '--outdir', str(output_dir), str(copy)], 120, self.fail, 'calc')
            output = output_dir / 'source.pdf'
            if not output.is_file() or not 0 < output.stat().st_size <= 128000000: self.fail('calc_render_failed')
            reader = PdfReader(output, strict=True)
            if reader.is_encrypted or not 1 <= len(reader.pages) <= 10000: self.fail('calc_invalid_pdf')
            pages = []
            for i, page in enumerate(reader.pages, 1):
                width, height = float(page.mediabox.width), float(page.mediabox.height)
                if not 0 < width <= 14400 or not 0 < height <= 14400: self.fail('calc_invalid_pdf')
                pages.append({'page': i, 'widthPoints': width, 'heightPoints': height})
            data = output.read_bytes()
        if source.read_bytes() != before: self.fail('calc_source_changed')
        if document_font_environment() != fonts or self.environment() != environment: self.fail('calc_environment_changed')
        provenance = {'schemaVersion': 1, 'sourceSha256': hashlib.sha256(before).hexdigest(),
            'pdfSha256': hashlib.sha256(data).hexdigest(), 'renderer': 'LibreOffice Calc', 'rendererVersion': self.version,
            'rendererEnvironment': environment, 'fontEnvironment': fonts, 'options': self.OPTIONS,
            'preparation': policy, 'pages': pages, 'mappingStatus': 'unresolved', 'visualVerified': False,
            'locationBasis': 'Temporary Calc pages of stored results, including exposed hidden sheets; retain original worksheet/anchor locations.'}
        identity = hashlib.sha256(json.dumps(provenance, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
        target = directory / ('calc-' + identity + '.pdf')
        if target.exists():
            if target.read_bytes() != data: self.fail('calc_derivative_changed')
        else:
            with target.open('xb') as stream: stream.write(data)
        return {'path': str(target), 'derivativeId': identity, **provenance}
