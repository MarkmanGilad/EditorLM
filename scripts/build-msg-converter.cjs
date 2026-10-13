// Build the automatic converter from the same maintained parser as Email Reader.
// Dependencies must already be installed; this build never downloads packages.
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '..');
const modules = process.env.EDITORLM_EMAIL_NODE_MODULES || path.join(root, 'vendor/email-reader/node_modules');
const dependency = createRequire(path.join(modules, '../package.json'));
dependency('esbuild').buildSync({
  absWorkingDir: root, nodePaths: [modules], bundle: true,
  entryPoints: ['vendor/email-reader/out/convertMsg.js'],
  outfile: path.join(root, 'resources/project-shell/tools/msg-converter.cjs'),
  format: 'cjs', platform: 'node', target: 'node18', minify: true,
  legalComments: 'eof', logLevel: 'warning',
});
