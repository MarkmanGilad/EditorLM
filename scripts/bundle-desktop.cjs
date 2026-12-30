'use strict';

// Desktop packaging only. Keep the individual modules for the MCP server,
// workers and native startup helpers, which run outside the extension host.
const {readFileSync, writeFileSync} = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const marker = '// EditorLM desktop activation bundle';
const modules = path.resolve(__dirname, '../out/src');
async function bundleDesktopEntry(root = modules) {
  const entry = path.join(root, 'extension.js');
  const result = await esbuild.build({
    absWorkingDir: root, entryPoints: ['extension.js'], target: 'node22', platform: 'node', format: 'cjs',
    write: false, metafile: true, bundle: true, external: ['vscode', '@dqbd/tiktoken'],
    banner: {js: marker + '\n"use strict";\nconst editorlmModulesRoot = __dirname;'},
    plugins: [{
      name: 'module-directories',
      setup(build) {
        // Bundling would otherwise move every __dirname to out/src. Restore
        // the original *relative* directory without embedding machine paths.
        build.onLoad({filter: /\.js$/}, ({path: file}) => {
          const relative = path.relative(root, file).split(path.sep).join('/');
          if (!/^(?:[\w-]+\/)*[\w.-]+\.js$/.test(relative) || relative.startsWith('impairmentSchedule/'))
            throw Error('Unexpected module in the Desktop entry: ' + relative);
          const source = readFileSync(file, 'utf8');
          if (source.startsWith(marker) || /\b__filename\b/.test(source))
            throw Error('Review the compiled Desktop module: ' + relative);
          const dir = path.posix.dirname(relative);
          if (dir === '.' || !/\b__dirname\b/.test(source)) return {contents:source};
          return {contents:'const __dirname = require("node:path").join(editorlmModulesRoot, ' +
            JSON.stringify(dir) + ');\n' + source};
        });
      },
    }],
  });
  const inputs = Object.keys(result.metafile.inputs);
  if (result.warnings.length || result.outputFiles.length !== 1 ||
      inputs.some(file => !file.endsWith('.js') || file.includes('..') || file.startsWith('impairmentSchedule/')) ||
      !['extension.js','project/projectAssets.js','usage/usageService.js','integrations/desktopStartup.js']
        .every(file => inputs.includes(file))) throw Error('Review the Desktop activation bundle');
  const bytes = result.outputFiles[0].contents;
  writeFileSync(entry, bytes);
  console.info('EditorLM Desktop activation includes %d modules in %d bytes', inputs.length, bytes.length);
}

if (require.main === module && !process.env.GITHUB_WORKFLOW_REF?.includes('/.github/workflows/cloud-release-candidate.yml@')) {
  bundleDesktopEntry().catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = {bundleDesktopEntry};
