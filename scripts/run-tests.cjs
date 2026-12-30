if (require.main === module) require('./test-report.cjs').superviseEntry('run-tests');
// Approved plan 17 upgrade coverage runs alongside current tests; unrelated legacy migration suites remain excluded.
const { readdirSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const files = readdirSync('out/test').filter(name => name.endsWith('.test.js') && (name === "projectMigration.test.js" || !/migrat/i.test(name))).map(name => `out/test/${name}`);
files.push('test/cloudStorageReader.test.cjs', 'test/projectTagTransferUI.test.cjs', 'scripts/test-ocr-upload-recovery.cjs');
const concurrency = process.env.EDITORLM_TEST_CONCURRENCY;
if (concurrency !== undefined && !/^[1-9]\d*$/.test(concurrency)) throw Error('EDITORLM_TEST_CONCURRENCY must be a positive integer');
const result = spawnSync(process.execPath, ['--test', ...(concurrency ? [`--test-concurrency=${concurrency}`] : []), '--test-skip-pattern=[Mm]igrat', ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
