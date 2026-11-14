"""Build an unpacked Linux development image payload from allowlisted assets.

Run under Linux/WSL after npm run compile. Never copy a home, profile, project,
user-data directory, extension registry, or account/capability state wholesale.
This is not a release VSIX and must not be published as an installer.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import posixpath
import subprocess
import tarfile


def prepare_credit_browser(repo, source):
    """Read-only paired browser preparation; only these assets enter the image."""
    result = subprocess.run(['node', str(repo / 'infrastructure/azure/cloud-idle-activity.cjs'),
                             '--prepare-assets', str(source / 'lib/vscode')],
                            capture_output=True, timeout=40)
    if result.returncode or len(result.stdout) > 80 * 1024 * 1024:
        raise ValueError('Credit browser preparation failed')
    files = json.loads(result.stdout)
    allowed = {'out/vs/code/browser/workbench/workbench.js', 'out/vs/code/browser/workbench/workbench.html',
               'out/vs/workbench/contrib/webview/browser/pre/index.html',
               'out/vs/workbench/contrib/webview/browser/pre/service-worker.js',
               'editorlm-cloud-rtl.json', 'editorlm-cloud-idle.json'}
    if not isinstance(files, dict) or set(files) != allowed or any(not isinstance(v, str) or not v for v in files.values()):
        raise ValueError('Credit browser asset inventory invalid')
    return {'lib/vscode/' + name: value.encode('utf-8') for name, value in files.items()}


def prepare_credit_agents(repo, extensions):
    """Prepare metadata adapters without changing cached or installed assets."""
    selected = [(version, folder) for identity, version, folder in extensions if identity == 'anthropic.claude-code']
    if len(selected) != 1 or selected[0][0] != '2.1.292':
        raise ValueError('Credit Claude version unsupported')
    result = subprocess.run(['node', str(repo / 'infrastructure/azure/cloud-claude-activity.cjs'),
                             '--prepare-asset', str(selected[0][1] / 'extension.js')], capture_output=True, timeout=40)
    if result.returncode or not result.stdout or len(result.stdout) > 12 * 1024 * 1024:
        raise ValueError('Credit Claude preparation failed')
    prepared = {'extensions/anthropic.claude-code-2.1.292/extension.js': result.stdout}
    result = subprocess.run(['node', str(repo / 'infrastructure/azure/cloud-claude-funding.cjs'),
                             '--prepare-asset', str(selected[0][1] / 'webview/index.js')], capture_output=True, timeout=40)
    if result.returncode or not result.stdout or len(result.stdout) > 12 * 1024 * 1024:
        raise ValueError('Credit Claude webview preparation failed')
    prepared['extensions/anthropic.claude-code-2.1.292/webview/index.js'] = result.stdout
    selected = [(version, folder) for identity, version, folder in extensions if identity == 'openai.chatgpt']
    if len(selected) != 1 or selected[0][0] != '26.1002.51308':
        raise ValueError('Credit Codex version unsupported')
    result = subprocess.run(['node', str(repo / 'infrastructure/azure/cloud-codex-activity.cjs'),
                             '--prepare-asset', str(selected[0][1] / 'out/extension.js')], capture_output=True, timeout=40)
    if result.returncode or not result.stdout or len(result.stdout) > 12 * 1024 * 1024:
        raise ValueError('Credit Codex preparation failed')
    prepared['extensions/openai.chatgpt-26.1002.51308/out/extension.js'] = result.stdout
    return prepared


def build(repo, tested_assets, output, *, credit_browser=False):
    repo, assets, output = repo.resolve(), tested_assets.resolve(), output.resolve()
    if not output.is_relative_to(repo / '.test-runtime'):
        raise ValueError('Output must be inside the ignored repository test-runtime directory')
    runtime = assets / 'home/.local/share/EditorLM/runtime'
    ext = assets / 'development-extensions'
    sources = [
        (assets / 'code-server-4.140.0-linux-amd64', 'code-server'),
        (runtime / 'python-3.12.10', 'runtime/python-3.12.10'),
        (runtime / 'pandoc-3.10.2', 'runtime/pandoc-3.10.2'),
        (runtime / 'libreoffice-26.8.0', 'runtime/libreoffice-26.8.0'),
        (runtime / 'chromium-155.0.8059.39', 'runtime/chromium-155.0.8059.39'),
    ]
    extensions = [
        ('editorlm.editorlm', '2.6.48', assets / 'development-extension-cfbe4109'),
        ('openai.chatgpt', '26.1002.51308', repo / '.test-runtime/cloud-editor-poc-20261007/codex-linux-26.1002.51308/extension'),
        ('anthropic.claude-code', '2.1.292', assets / 'extensions/anthropic.claude-code-2.1.292'),
        ('editorlm.email-reader', '0.2.7', ext / 'editorlm.email-reader-0.2.7'),
        ('editorlm.office-open-xml-viewer', '0.86.5', assets / 'extensions/editorlm.office-open-xml-viewer-0.86.5'),
        ('editorlm.rtf-markdown-editor', '3.3.8', ext / 'editorlm.rtf-markdown-editor-3.3.8-development'),
        ('editorlm.copilot-rtl', '2.3.9', repo / 'vendor/copilot-rtl'),
        ('pdconsec.vscode-print', '1.6.0', ext / 'pdconsec.vscode-print-1.6.0'),
    ]
    for identity, version, source in extensions:
        manifest = json.loads((source / 'package.json').read_text())
        if f"{manifest['publisher']}.{manifest['name']}".lower() != identity.lower():
            raise ValueError('Unexpected extension asset identity')
        sources.append((source, f'extensions/{identity}-{version}'))
    sources = [(s.resolve(strict=True), dest) for s, dest in sources]
    browser_files = prepare_credit_browser(repo, sources[0][0]) if credit_browser else {}
    from cloud_markdown_preview import BUNDLE, patch as patch_markdown_preview
    preview = BUNDLE.removeprefix('code-server/')
    browser_files[preview] = patch_markdown_preview((sources[0][0] / preview).read_bytes())
    agent_files = prepare_credit_agents(repo, extensions) if credit_browser else {}
    core = 'extensions/editorlm.editorlm-2.6.48'
    # Replace compiled product code/assets from the current repository, not a profile.
    sources.extend([(repo / 'out/src', core + '/out/src'), (repo / 'resources', core + '/resources')])
    metadata = []
    seen = set()
    output.parent.mkdir(parents=True, exist_ok=True)
    blocked = {'.git', '.codex', '.claude', 'auth-workspace', 'user-data', 'globalStorage', 'workspaceStorage', '.env'}
    rtl_config = 'code-server/lib/vscode/out/vs/code/browser/workbench/vscode-copilot-rtl/copilot-rtl-config.json'

    def content(archive, name, data):
        if name in seen:
            raise ValueError('Duplicate archive path: ' + name)
        seen.add(name)
        info = tarfile.TarInfo(name)
        info.size = len(data)
        info.mode = 0o644
        archive.addfile(info, io.BytesIO(data))
        metadata.append({'path': name, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)})

    with tarfile.open(output, 'w:gz', compresslevel=3, dereference=False) as archive:
        for source, destination in sources:
            for current, directories, filenames in os.walk(source, followlinks=False):
                current = Path(current)
                # os.walk reports directory symlinks in directories; preserve rather than follow them.
                for entry in list(directories):
                    if (current / entry).is_symlink():
                        filenames.append(entry)
                        directories.remove(entry)
                for name in sorted(filenames):
                    path = current / name
                    relative = path.relative_to(source)
                    if any(part in blocked for part in relative.parts):
                        continue  # Exclude development-only host settings shipped by dependencies.
                    arcname = destination + '/' + relative.as_posix()
                    if arcname in agent_files:
                        content(archive, arcname, agent_files.pop(arcname))
                        continue
                    if arcname == rtl_config:
                        continue  # Never capture the operator's personal display preferences.
                    if destination == 'code-server' and relative.as_posix() in browser_files:
                        content(archive, arcname, browser_files.pop(relative.as_posix()))
                        continue
                    if destination == core and (relative.parts[0] in {'resources'} or relative.as_posix().startswith('out/src/') or relative.as_posix() == 'package.json'):
                        continue
                    if arcname in seen:
                        raise ValueError('Duplicate archive path: ' + arcname)
                    seen.add(arcname)
                    info = archive.gettarinfo(str(path), arcname)
                    info.uid = info.gid = 0
                    info.uname = info.gname = 'root'
                    info.mtime = 0
                    if info.issym():
                        raw_target = os.readlink(path)
                        if raw_target.startswith('/opt/libreoffice26.8/'):
                            target = (runtime / 'libreoffice-26.8.0' / raw_target.lstrip('/')).resolve(strict=True)
                        else:
                            target = path.resolve(strict=True)
                        mapped = next((d + '/' + target.relative_to(s).as_posix() for s, d in sources if target.is_relative_to(s)), None)
                        if mapped is None:
                            raise ValueError('Symlink escapes allowlisted assets: ' + arcname)
                        info.linkname = posixpath.relpath(mapped, posixpath.dirname(arcname))
                        archive.addfile(info)
                        metadata.append({'path': arcname, 'symlink': info.linkname})
                    elif info.isfile():
                        info.mode = 0o755 if info.mode & 0o111 else 0o644
                        with path.open('rb') as stream:
                            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
                            stream.seek(0)
                            archive.addfile(info, stream)
                        metadata.append({'path': arcname, 'sha256': digest, 'bytes': info.size})
                    else:
                        raise ValueError('Special file forbidden: ' + arcname)
        # New receipts need not have existed in the tested source distribution.
        for name, data in sorted(browser_files.items()):
            content(archive, 'code-server/' + name, data)
        if agent_files:
            raise ValueError('Prepared credit agent missing from source inventory')
        package = json.loads((repo / 'package.json').read_text())
        if package['version'] != '2.6.48':
            raise ValueError('Update the explicit cloud development build version')
        # Preserve optional host declarations; Copilot Chat is built into this code-server version.
        content(archive, core + '/package.json', json.dumps(package, indent=2).encode())
        content(archive, rtl_config, json.dumps({'direction': 'auto', 'fontFamily': 'Vazirmatn', 'fontSize': 13, 'lineHeight': 1.6}).encode())
        content(archive, 'extensions-manifest.json', json.dumps([{'id': i, 'version': v, 'directory': f'{i}-{v}'} for i, v, _ in extensions], indent=2).encode())
        content(archive, 'DEVELOPMENT-BUILD.txt', b'EditorLM cloud branch 2.6.48; unpacked development image, not a published installer.\n')
        content(archive, 'provision/cloud-folder-picker.cjs', (repo/'infrastructure/azure/cloud-folder-picker.cjs').read_bytes())
        content(archive, 'provision/cloud-project-titlebar.cjs', (repo/'infrastructure/azure/cloud-project-titlebar.cjs').read_bytes())
        content(archive, 'provision/cloud-source-hover.cjs', (repo/'infrastructure/azure/cloud-source-hover.cjs').read_bytes())
        if credit_browser:
            content(archive, 'provision/cloud-idle-activity.cjs', (repo/'infrastructure/azure/cloud-idle-activity.cjs').read_bytes())
            content(archive, 'provision/cloud-claude-activity.cjs', (repo/'infrastructure/azure/cloud-claude-activity.cjs').read_bytes())
            content(archive, 'provision/cloud-claude-funding.cjs', (repo/'infrastructure/azure/cloud-claude-funding.cjs').read_bytes())
            content(archive, 'provision/cloud-codex-activity.cjs', (repo/'infrastructure/azure/cloud-codex-activity.cjs').read_bytes())
            content(archive, 'provision/cloud-funding-admission.cjs', (repo/'src/gateway/cloudFundingReader.js').read_bytes())
        content(archive, 'provision/cloud-source-spinner.cjs', (repo/'infrastructure/azure/cloud-source-spinner.cjs').read_bytes())
        content(archive, 'provision/cloud-documents-trust.cjs', (repo/'infrastructure/azure/cloud-documents-trust.cjs').read_bytes())
        content(archive, 'provision/cloud-codex-login.cjs', (repo/'infrastructure/azure/cloud-codex-login.cjs').read_bytes())
        content(archive, 'provision/cloud-claude-login.cjs', (repo/'infrastructure/azure/cloud-claude-login.cjs').read_bytes())
        content(archive, 'provision/cloud-agent-update.cjs', (repo/'infrastructure/azure/cloud-agent-update.cjs').read_bytes())
        content(archive, 'provision/install-cloud-codex-update.py', (repo/'infrastructure/azure/install-cloud-codex-update.py').read_bytes())
        content(archive, 'provision/codex-cloud-release.json', (repo/'infrastructure/azure/codex-cloud-release.json').read_bytes())
        content(archive, 'asset-manifest.json', json.dumps(metadata, separators=(',', ':')).encode())
    with output.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    result = {'file': output.name, 'sha256': digest, 'bytes': output.stat().st_size, 'entries': len(metadata)}
    output.with_suffix('.receipt.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result))

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--tested-assets', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--credit-browser', action='store_true', help='Prepare paired browser idle evidence for the isolated credit image')
    args = parser.parse_args()
    build(args.repo, args.tested_assets, args.output, credit_browser=args.credit_browser)
