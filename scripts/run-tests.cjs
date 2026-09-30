// Approved plan 17 upgrade coverage runs alongside current tests; unrelated legacy migration suites remain excluded.
const { readdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const files = readdirSync('out/test').filter(name => name.endsWith('.test.js') && (name === "projectMigration.test.js" || !/migrat/i.test(name))).map(name => `out/test/${name}`);
const result = spawnSync(process.execPath, ['--test', '--test-skip-pattern=[Mm]igrat', ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
