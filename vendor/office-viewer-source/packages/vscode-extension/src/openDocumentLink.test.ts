import { beforeEach, describe, it, expect, vi } from 'vitest';
import { URI } from 'vscode-uri';
const calls = vi.hoisted(() => ({ executeCommand: vi.fn(), stat: vi.fn(), openExternal: vi.fn(), showErrorMessage: vi.fn() }));
vi.mock('vscode', async () => ({
  Uri: Object.assign((await import('vscode-uri')).URI, { joinPath: (await import('vscode-uri')).Utils.joinPath }),
  commands: { executeCommand: calls.executeCommand },
  workspace: { fs: { stat: calls.stat }, getWorkspaceFolder: () => ({ uri: URI.file('C:/case') }) },
  extensions: { getExtension: () => ({}) },
  env: { openExternal: calls.openExternal },
  window: { showErrorMessage: calls.showErrorMessage },
}));
import { openDocumentLink } from './openDocumentLink';
beforeEach(() => { vi.resetAllMocks(); calls.stat.mockResolvedValue({ type: 1 }); calls.openExternal.mockResolvedValue(true); });
const source = URI.file('C:/case/work/summary.docx');
describe('host document links', () => {
  it('opens EditorLM PDF links without double-decoding', async () => {
    const href = 'vscode://editorlm.editorlm/open-pdf?path=sources%2F%D7%AA%D7%99%D7%A7.pdf&page=17&sourceId=report&versionId=v2&canonicalRevision=3';
    await openDocumentLink(href, source as never);
    expect(calls.executeCommand).toHaveBeenCalledWith('editorlm.openPdfEvidenceLink', href);
  });
  it('opens an HTML regulation with its fragment inside the editor', async () => {
    await openDocumentLink('file:///C:/case/sources/rules.html#section-9', source as never);
    const [command, target, editor] = calls.executeCommand.mock.calls[0];
    expect([command, target.fragment, editor]).toEqual(['vscode.openWith', 'section-9', 'workbench.editor.browser']);
    expect(calls.stat.mock.calls[0][0].fragment).toBe('');
  });
  it('passes the whole slide citation to EditorLM', async () => {
    const href = 'editorlm://editorlm.editorlm/open-slide?sourceId=a&versionId=v1&canonicalRevision=1&slide=26&line=103&projectId=11111111-1111-4111-8111-111111111111';
    await openDocumentLink(href, source as never);
    expect(calls.executeCommand).toHaveBeenCalledWith('editorlm.openSlideEvidenceLink', href);
  });
  it('preserves a local PowerPoint range and decodes the file name only once', async () => {
    await openDocumentLink('../sources/%D7%90%20%23100%25.pptx#slide=26-27', source as never);
    const [command, file, fragment] = calls.executeCommand.mock.calls[0];
    expect([command, file.path.toLowerCase(), file.fragment, fragment]).toEqual(['editorlm.openSlideAt', '/c:/case/sources/א #100%.pptx', '', 'slide=26-27']);
  });
  it('resolves relative markdown links against the document folder', async () => {
    await openDocumentLink('evidence.md#back', source as never);
    const [command, target] = calls.executeCommand.mock.calls[0];
    expect(command).toBe('editorlm-rtf-markdown-editor.openAnchor');
    expect(target.path.toLowerCase()).toBe('/c:/case/work/evidence.md');
    expect(target.fragment).toBe('back');
  });
  it('opens a local PDF at the specified page', async () => {
    await openDocumentLink('../sources/evidence.pdf#page=12', source as never);
    expect(calls.executeCommand).toHaveBeenCalledWith('editorlm.openPdfAtPage', 'sources/evidence.pdf', 12);
  });
  it.each(['javascript:alert(1)', 'command:workbench.action.closeWindow', 'vscode://other.extension/run?path=x&page=1', 'vscode://editorlm.editorlm/open-pdf?path=x&page=0', 'vscode://editorlm.editorlm/open-pdf?path=x&page=1.2'])('rejects unsupported or invalid link %s', async href => {
    await openDocumentLink(href, source as never);
    expect(calls.executeCommand).not.toHaveBeenCalled();
    expect(calls.openExternal).not.toHaveBeenCalled();
    expect(calls.showErrorMessage).toHaveBeenCalled();
  });
  it('reports missing files', async () => {
    calls.stat.mockRejectedValue(new Error('File not found'));
    await openDocumentLink('missing.pdf', source as never);
    expect(calls.executeCommand).not.toHaveBeenCalled();
    expect(calls.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('File not found'));
  });
});
