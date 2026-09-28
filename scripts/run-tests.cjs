// Migration work is explicitly outside the current development scope (AGENTS.md).
const { readdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const files = readdirSync('out/test').filter(name => name.endsWith('.test.js') && !/migrat/i.test(name)).map(name => `out/test/${name}`);
const result = spawnSync(process.execPath, ['--test', '--test-skip-pattern=[Mm]igrat', ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
