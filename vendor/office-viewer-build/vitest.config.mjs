import { defineConfig } from 'vitest/config';
import path from 'node:path';
export default defineConfig({
  resolve: { alias: { vitest: path.resolve('node_modules/vitest'), jsdom: path.resolve('node_modules/jsdom/lib/api.js'), jszip: path.resolve('node_modules/jszip/lib/index.js'), 'vscode-uri': path.resolve('node_modules/vscode-uri/lib/esm/index.mjs') } },
  test: {
    include: [
      'providers/baseEditor', 'webview/documentLinks', 'webview/docxAnchors',
      'webview/parserAsset', 'webview/wordReading', 'openDocumentLink', 'webviewHtml', 'webview/findPopup',
    ].map(name => '../office-viewer-source/packages/vscode-extension/src/' + name + '.test.ts'),
  },
});
