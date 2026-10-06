import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const rtl = require(resolve('vendor/copilot-rtl/patch.cjs'));
const htmlKey = 'vs/code/electron-browser/workbench/workbench.html';
const otherKey = 'vs/code/electron-browser/workbench/workbench.js';

function fixture(t: any, patched = true) {
  const root = mkdtempSync(join(tmpdir(), 'editorlm-rtl-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const source = join(root, 'source');
  const html = '<!DOCTYPE html>\r\n<head>\r\n\t</head>\r\n<body></body>\r\n';
  const product = { commit: 'same-vscode-build', version: '1.139.1', nameShort: 'Code', checksums: {
    [htmlKey]: rtl.checksum(Buffer.from(html)), [otherKey]: rtl.checksum(Buffer.from('original script')),
  } };
  const write = (name: string, value: string | Buffer) => {
    const file = join(app, name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, value);
  };
  write('product.json.copilot-rtl-bak', JSON.stringify(product));
  const live = structuredClone(product);
  if (patched) delete (live.checksums as Record<string, string>)[htmlKey];
  write('product.json', JSON.stringify(live));
  write('out/' + htmlKey, patched ? html.replace('</head>', rtl.block + '</head>') : html);
  write('out/' + htmlKey + '.copilot-rtl-bak', html);
  write('out/' + otherKey, 'original script');
  mkdirSync(join(source, 'fonts'), { recursive: true });
  writeFileSync(join(source, 'rtl-fix.js'), '// fixture asset');
  writeFileSync(join(source, 'fonts/Vazirmatn-Variable.woff2'), 'fixture font');
  return { app, source, html, product, write };
}

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  function visit(dir: string, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) visit(join(dir, entry.name), name + '/');
      else result[name] = readFileSync(join(dir, entry.name)).toString('base64');
    }
  }
  visit(root);
  return result;
}

test('RTL preparation still supports a clean existing VS Code installation', t => {
  const f = fixture(t, false);
  assert.equal(rtl.apply(f.app, f.source), true);
  assert.equal(rtl.inspect(f.app, true, f.source).changed, false);
});

test('RTL preparation accepts the exact upstream patch with verified same-build backups', t => {
  const f = fixture(t);
  const before = snapshot(f.app);
  assert.equal(rtl.inspect(f.app, true, f.source).changed, true);
  assert.deepEqual(snapshot(f.app), before, 'inspection must be read-only');
  assert.equal(rtl.apply(f.app, f.source), true);
  const product = JSON.parse(readFileSync(join(f.app, 'product.json'), 'utf8'));
  assert.equal(Object.keys(product.checksums).length, 2);
  for (const [name, digest] of Object.entries(product.checksums)) {
    assert.equal(rtl.checksum(readFileSync(join(f.app, 'out', name))), digest);
  }
  assert.equal(rtl.apply(f.app, f.source), false, 'rerunning preparation must succeed without changes');
  assert.equal(rtl.apply(f.app, f.source, false), true);
  assert.equal(readFileSync(join(f.app, 'out', htmlKey), 'utf8'), f.html);
  assert.deepEqual(JSON.parse(readFileSync(join(f.app, 'product.json'), 'utf8')), f.product);
  assert.equal(readFileSync(join(f.app, 'product.json.copilot-rtl-bak')).toString('base64'), before['product.json.copilot-rtl-bak']);
});

test('installer CLI requests closed windows, prepares the verified backup case and passes a repeated check', t => {
  const f = fixture(t);
  const helper = join(f.source, 'patch.cjs');
  copyFileSync(resolve('vendor/copilot-rtl/patch.cjs'), helper);
  const run = (action: string) => spawnSync(process.execPath, [helper, action, f.app], { encoding: 'utf8' });
  const before = snapshot(f.app);
  const check = run('--check');
  assert.equal(check.status, 3, check.stderr);
  assert.deepEqual(snapshot(f.app), before);
  const prepare = run('--prepare');
  assert.equal(prepare.status, 0, prepare.stderr);
  const repeated = run('--check');
  assert.equal(repeated.status, 0, repeated.stderr);
});

const invalid: Record<string, (f: ReturnType<typeof fixture>) => void> = {
  'missing product backup': f => rmSync(join(f.app, 'product.json.copilot-rtl-bak')),
  'missing HTML backup': f => rmSync(join(f.app, 'out', htmlKey + '.copilot-rtl-bak')),
  'malformed product backup': f => f.write('product.json.copilot-rtl-bak', '{'),
  'backup from another VS Code build': f => f.write('product.json.copilot-rtl-bak', JSON.stringify({ ...f.product, commit: 'different-build' })),
  'backup changes unrelated product metadata': f => f.write('product.json.copilot-rtl-bak', JSON.stringify({ ...f.product, nameShort: 'other product' })),
  'another integrity entry was removed': f => f.write('product.json', JSON.stringify({ ...f.product, checksums: {} })),
  'HTML backup does not match its checksum': f => f.write('out/' + htmlKey + '.copilot-rtl-bak', 'changed'),
  'HTML contains additional edits': f => f.write('out/' + htmlKey, f.html.replace('</head>', rtl.block + '<script>unknown()</script></head>')),
  'HTML has duplicate RTL markers': f => f.write('out/' + htmlKey, f.html.replace('</head>', rtl.block + rtl.block + '</head>')),
  'missing checksum without the known RTL patch': f => f.write('out/' + htmlKey, f.html),
  'unrelated VS Code file is damaged': f => f.write('out/' + otherKey, 'changed'),
  'present invalid checksum is not replaced from backup': f => f.write('product.json', JSON.stringify({ ...f.product, checksums: { ...f.product.checksums, [htmlKey]: 'invalid' } })),
};
for (const [name, mutate] of Object.entries(invalid)) {
  test('RTL backup recovery refuses ' + name + ' without writes', t => {
    const f = fixture(t);
    mutate(f);
    const before = snapshot(f.app);
    assert.throws(() => rtl.apply(f.app, f.source));
    assert.deepEqual(snapshot(f.app), before);
  });
}
