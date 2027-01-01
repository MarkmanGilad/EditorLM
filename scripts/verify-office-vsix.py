"""Check the offline viewer package's identity, required assets and exclusions."""
import json
import sys
from pathlib import Path
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    names = archive.namelist()
    manifest = json.loads(archive.read('extension/package.json'))
    assert (manifest['publisher'], manifest['name']) == ('editorlm', 'office-open-xml-viewer')
    assert manifest["version"] in ("0.86.5", "0.86.6", "0.92.0", "0.92.1", "0.92.2", "0.92.3", "0.92.4")
    for name in ('LICENSE.txt', 'JSZIP_LICENSE.md', 'THIRD_PARTY_NOTICES.md', 'dist/extension.js', 'dist/webview.js'):
        assert len(archive.read('extension/' + name)) > 0, name
    for file_type in ('docx', 'xlsx', 'pptx'):
        wasm = archive.read(f'extension/dist/{file_type}_parser_bg.wasm')
        assert wasm.startswith(b'\x00asm\x01\x00\x00\x00'), file_type
    webview = archive.read('extension/dist/webview.js').decode()
    assert 'Office viewer component could not load' in webview
    assert 'readAsDataURL' in webview
    assert not any('/node_modules/' in name or name.endswith(('.ts', '.map')) for name in names)
    script = archive.read('extension/dist/extension.js').decode()
    if manifest['version'] in ('0.86.6', '0.92.0', '0.92.1', '0.92.2', '0.92.3', '0.92.4'):
        for token in ('editorlm-reading-tags/v1', 'wordReadingApi', 'trackWord'):
            assert token in script, token
        for token in ('editorlm-reading-tags/v1', 'elm-reading-chip', 'collectPageRuns', 'elm-word-selected', 'afterprint'):
            assert token in webview, token
    if manifest['version'] in ('0.92.0', '0.92.1', '0.92.2', '0.92.3', '0.92.4'):
        import re
        assert manifest['contributes']['configuration']['properties']['ooxmlViewer.mcpServer.enabled']['default'] == 'never'
        refresh = 'extension/dist/editorlm-preview-refresh.cjs'
        assert b'closedOfficePackage' in archive.read(refresh) and 'editorlm-preview-refresh.cjs' in script
        assert script.count('.watchLocalFile') == 1 and 'bytes=0-' in webview
        workers = [archive.read('extension/dist/' + name)
                   for name in set(re.findall(r'assets/render-worker-[\w-]+\.js', webview))]
        word, = [worker for worker in workers if b'word/document.xml' in worker and b'flowBounds' in worker]
        assert webview.count('function sharesParagraphSpacing') == word.count(b'function sharesParagraphSpacing') == 1
        assert 'KeyF' in webview and 'scrollToSlide' in webview
        if manifest['version'] in ('0.92.1', '0.92.2', '0.92.3', '0.92.4'):
            assert all(marker in webview for marker in ('w:rtl', 'xml:space', 'Invalid DOCX preview XML.'))
        if manifest['version'] in ('0.92.2', '0.92.3', '0.92.4'):
            assert 'editorlmWordPan' in webview
        if manifest['version'] == '0.92.4':
            assert 'body:has(>.elm-reading-ui' in webview and '#viewer-root' in webview
    if len(sys.argv) > 2:
        assert manifest['version'] in ('0.86.6', '0.92.0', '0.92.1', '0.92.2', '0.92.3', '0.92.4')
        built_dist = Path(sys.argv[2])
        # Newly built sources include navigation; the old pinned archive gets
        # the same implementation from the desktop adapter during staging.
        assert 'onCommand:ooxmlViewer.openSlide' in manifest['activationEvents']
        for command in ('ooxmlViewer.openSlide', 'editorlm.openSlideEvidenceLink', 'editorlm.openSlideAt', 'editorlm-show-slide'):
            assert command in script, command
        for event in ('editorlm-slides-ready', 'editorlm-show-slide', 'editorlm-slide-result'):
            assert event in webview, event
        for asset in built_dist.rglob('*'):
            if asset.is_file():
                packaged_name = 'extension/dist/' + asset.relative_to(built_dist).as_posix()
                assert archive.read(packaged_name) == asset.read_bytes(), f'Stale packaged asset: {packaged_name}'
    for command in ('editorlm.openPdfAtPage', 'editorlm-rtf-markdown-editor.openAnchor', 'open-document-link'):
        assert command in script, command
print('Office VSIX identity, navigation, license and asset checks passed.')
