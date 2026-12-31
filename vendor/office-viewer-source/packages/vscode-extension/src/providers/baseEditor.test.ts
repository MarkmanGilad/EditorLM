import { expect, it, vi } from 'vitest';
import { URI } from 'vscode-uri';
vi.mock('vscode', async () => ({
  Uri: Object.assign((await import('vscode-uri')).URI, { joinPath: (await import('vscode-uri')).Utils.joinPath }),
}));
const disk = vi.hoisted(() => ({
  refresh: () => {},
  dispose: vi.fn(),
}));
vi.mock('../../../../../../resources/preview-refresh.cjs', () => ({
  watchLocalFile: (_uri: URI, refresh: () => void) => {
    disk.refresh = refresh;
    disk.dispose.mockClear();
    return disk;
  },
}));
vi.mock('../config', () => ({ shouldUseGoogleFonts: () => false }));
vi.mock('../webviewHtml', () => ({ getWebviewHtml: (...args: unknown[]) => String(args[4]) }));
vi.mock('../openDocumentLink', () => ({ openDocumentLink: vi.fn() }));
import { BaseEditorProvider, refreshAllWebviews } from './baseEditor';

it.each(['docx', 'xlsx', 'pptx'] as const)('reinitializes a recreated %s webview and rejects stale sessions', async fileType => {
  class Provider extends BaseEditorProvider { protected readonly fileType = fileType; }
  let receive: (message: unknown) => Promise<void> = async () => {};
  let dispose = () => {};
  const postMessage = vi.fn().mockResolvedValue(true);
  let html = '';
  const webview = {
    options: {},
    asWebviewUri: (uri: URI) => uri,
    onDidReceiveMessage: (listener: typeof receive) => { receive = listener; },
    postMessage,
    get html() { return html; },
    set html(value: string) {
      html = value;
      // A fast bootstrap must not race listener registration.
      void receive({ type: 'webview-ready', selectionSession: Number(value) });
    },
  };
  const panel = { webview, onDidDispose: (listener: () => void) => { dispose = listener; } };
  const selection = { update: vi.fn(), updateView: vi.fn(), dispose: vi.fn() };
  const provider = new Provider({ extensionUri: URI.file('/extension') } as never,
    { track: () => selection } as never);
  await provider.resolveCustomEditor({ uri: URI.file(`/test.${fileType}`) } as never, panel as never);
  expect(postMessage).toHaveBeenCalledTimes(1);
  // Switching away destroys the iframe; returning runs the same HTML again.
  await receive({ type: 'webview-ready', selectionSession: 1 });
  expect(postMessage).toHaveBeenCalledTimes(2);
  expect(postMessage.mock.calls[1][0]).toMatchObject({ type: 'ooxml-init', fileType, selectionSession: 1 });
  // A delivery lost while hidden must not prevent the next runtime from loading.
  postMessage.mockResolvedValueOnce(false);
  await receive({ type: 'webview-ready', selectionSession: 1 });
  await receive({ type: 'webview-ready', selectionSession: 1 });
  expect(postMessage).toHaveBeenCalledTimes(4);
  postMessage.mockClear();
  refreshAllWebviews();
  expect(postMessage).toHaveBeenCalledTimes(1);
  await receive({ type: 'webview-ready', selectionSession: 1 });
  expect(postMessage).toHaveBeenCalledTimes(1);
  disk.refresh();
  expect(postMessage).toHaveBeenCalledTimes(2);
  expect(postMessage.mock.calls[1][0]).toMatchObject({ type: 'ooxml-init', fileType, selectionSession: 3 });
  dispose();
  expect(disk.dispose).toHaveBeenCalledOnce();
  await receive({ type: 'webview-ready', selectionSession: 3 });
  expect(postMessage).toHaveBeenCalledTimes(2);
});
