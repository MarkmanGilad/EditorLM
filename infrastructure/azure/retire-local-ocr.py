"""Remove the old cloud image's isolated Tesseract runtime after Azure OCR is installed."""
import argparse
import json
import re
from pathlib import Path
import shutil


def retire(root, *, overlay=False):
    root = Path(root)
    if root.is_symlink() or root.resolve() != root:
        raise ValueError('Unexpected runtime root')
    if type(overlay) is not bool:
        raise ValueError('Invalid overlay selection')
    if overlay:
        evidence = root/'overlay-manifest.json'
        if evidence.is_symlink() or not evidence.is_file():
            raise ValueError('Verified overlay manifest is required')
        entries = json.loads(evidence.read_bytes())
        cores = {Path(entry['path']).parts[1] for entry in entries if entry['path'].startswith('extensions/')}
        if len(cores) != 1:
            raise ValueError('Overlay core is not uniquely selected')
        selected = {'directory': next(iter(cores))}
    else:
        registry = root/'extensions-manifest.json'
        if registry.is_symlink() or not registry.is_file():
            raise ValueError('Current extension registry is required')
        entries = json.loads(registry.read_bytes())
        selected = [entry for entry in entries if entry.get('id') == 'editorlm.editorlm']
        if len(selected) != 1:
            raise ValueError('Current EditorLM core is not uniquely selected')
        selected = selected[0]
    name = selected.get('directory', '')
    if not isinstance(name, str) or not re.fullmatch(r'editorlm\.editorlm-[0-9]+\.[0-9]+\.[0-9]+(?:-[a-f0-9]{16})?', name):
        raise ValueError('Unexpected EditorLM core directory')
    core = root/'extensions'/name
    if core.resolve() != core or not core.is_dir():
        raise ValueError('Unexpected EditorLM core path')
    package = core/'package.json'
    if package.is_symlink() or not package.is_file():
        raise ValueError('Current EditorLM core identity is missing')
    identity = json.loads(package.read_bytes())
    version = identity.get('version')
    if (identity.get('publisher') != 'editorlm' or identity.get('name') != 'editorlm'
            or not isinstance(version, str) or not overlay and version != selected.get('version')
            or not re.fullmatch(re.escape('editorlm.editorlm-'+version)+r'(?:-[a-f0-9]{16})?', name)):
        raise ValueError('Current EditorLM core identity does not match')
    required = [core/'out/src/gateway/ocrGatewayClient.js', core/'out/src/sources/azureOcrWork.js',
                core/'resources/project-shell/tools/azure_ocr.py', core/'resources/project-shell/tools/ocr_review_evidence.py']
    if not all(p.is_file() and not p.is_symlink() for p in required):
        raise ValueError('Install the complete Azure OCR runtime first')
    if 'configureAzureOcr' not in (core/'out/src/extension.js').read_text(encoding='utf-8'):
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
    parser = argparse.ArgumentParser()
    parser.add_argument('--overlay', action='store_true')
    print(json.dumps(retire(Path('/opt/editorlm'), overlay=parser.parse_args().overlay)))
