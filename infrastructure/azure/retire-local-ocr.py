"""Remove the old cloud image's isolated Tesseract runtime after Azure OCR is installed."""
import json
from pathlib import Path
import shutil


def retire(root):
    root = Path(root)
    if root.is_symlink() or root.resolve() != root:
        raise ValueError('Unexpected runtime root')
    core = root/'extensions/editorlm.editorlm-2.6.48'
    required = [core/'out/src/gateway/ocrGatewayClient.js', core/'out/src/sources/azureOcrWork.js',
                core/'resources/project-shell/tools/azure_ocr.py', core/'resources/project-shell/tools/ocr_review_evidence.py']
    if not all(p.is_file() and not p.is_symlink() for p in required):
        raise ValueError('Install the complete Azure OCR runtime first')
    if 'configureAzureOcr' not in (core/'out/src/extension.js').read_text():
        raise ValueError('Azure OCR is not connected to extension startup')
    target = root/'runtime/ocr'
    if not target.exists():
        return {'removed': False, 'reason': 'not_installed'}
    if (root/'runtime').is_symlink() or target.is_symlink() or target.resolve() != target:
        raise ValueError('Unexpected OCR runtime path')
    if {p.name for p in target.iterdir()} - {'tesseract-5.5.3', 'conda-tesseract-5.5.3'}:
        raise ValueError('Unrecognized OCR runtime contents')
    if root == Path('/opt/editorlm'):
        for comm in Path('/proc').glob('[0-9]*/comm'):
            try:
                if comm.read_text().strip() == 'tesseract':
                    raise RuntimeError('Local OCR is still processing a source')
            except FileNotFoundError:
                pass
    manifest = root/'asset-manifest.json'
    entries = json.loads(manifest.read_bytes())
    retained = [entry for entry in entries if not entry['path'].startswith('runtime/ocr/')]
    # rmtree never follows symlinks inside this checked, isolated software tree.
    shutil.rmtree(target)
    temporary = manifest.with_suffix('.ocr-next')
    temporary.write_text(json.dumps(retained))
    temporary.chmod(manifest.stat().st_mode & 0o777)
    temporary.replace(manifest)
    return {'removed': True, 'manifestEntriesRemoved': len(entries)-len(retained)}


if __name__ == '__main__':
    print(json.dumps(retire(Path('/opt/editorlm'))))
