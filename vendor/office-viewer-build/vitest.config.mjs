import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({
  resolve: { alias: { vitest: path.resolve('node_modules/vitest'), jsdom: path.resolve('node_modules/jsdom/lib/api.js'), jszip: path.resolve('node_modules/jszip/lib/index.js'), 'vscode-uri': path.resolve('node_modules/vscode-uri/lib/esm/index.mjs') } },
  test: { include: ['../office-viewer-source/packages/vscode-extension/src/webview/pptxMedia.test.ts', '../office-viewer-source/packages/vscode-extension/src/pptxMediaPlayback.test.ts', '../office-viewer-source/packages/vscode-extension/src/providers/baseEditor.test.ts', '../office-viewer-source/packages/vscode-extension/src/webview/documentLinks.test.ts', '../office-viewer-source/packages/vscode-extension/src/webview/docxAnchors.test.ts', '../office-viewer-source/packages/vscode-extension/src/webview/parserAsset.test.ts', '../office-viewer-source/packages/vscode-extension/src/openDocumentLink.test.ts'] }
});
