'use strict';
// Generate this list from independently verified, unpacked staging directories,
// never from the candidate component archive that is going to be checked.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validComponentPath, compare } = require('../access/updates.cjs');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const checksum = /^[a-f0-9]{64}$/;
const format = 'editorlm.reviewed-component-files.v1';
const core = 'editorlm.editorlm';
const office = 'editorlm.office-open-xml-viewer';

function collect(directories, installed = false) {
  const files = [];
  for (const directory of directories) {
    assert(fs.lstatSync(directory).isDirectory(), 'Expected a real extension directory');
    const manifest = path.join(directory, 'package.json');
    assert(fs.lstatSync(manifest).isFile(), 'Expected an extension manifest');
    const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (installed) assert.equal(path.basename(directory), pkg.publisher + '.' + pkg.name, 'Wrong installation folder');
    function visit(parent, prefix) {
      for (const name of fs.readdirSync(parent)) {
        const absolute = path.join(parent, name);
        const relative = prefix + '/' + name;
        const stat = fs.lstatSync(absolute);
        if (stat.isDirectory()) visit(absolute, relative);
        else {
          assert(stat.isFile(), 'Unexpected linked or special file ' + relative);
          files.push({path:relative, bytes:fs.readFileSync(absolute), executable:!!(stat.mode & 0o111)});
        }
      }
    }
    visit(directory, pkg.publisher + '.' + pkg.name);
  }
  return describe(files, file => file.bytes);
}

function describe(files, contents = file => {
  assert(typeof file.data === 'string', 'Missing component data ' + file.path);
  return Buffer.from(file.data, 'base64');
}) {
  const groups = new Map(), seen = new Set();
  for (const file of files) {
    const name = file.path;
    assert(validComponentPath(name), 'Invalid component file ' + name);
    assert(file.executable === undefined || typeof file.executable === 'boolean', 'Invalid file attributes');
    assert(!seen.has(name.toLowerCase()), 'Duplicate component file ' + name);
    seen.add(name.toLowerCase());
    const id = name.split('/')[0];
    if (!groups.has(id)) groups.set(id, {id, files:[]});
    const group = groups.get(id);
    const bytes = contents(file);
    if (name === id + '/package.json') {
      const pkg = JSON.parse(bytes);
      assert.equal(pkg.publisher + '.' + pkg.name, id, 'Unexpected component identity');
      compare(pkg.version, pkg.version);
      group.version = pkg.version;
    }
    group.files.push({path:name, sha256:sha256(bytes), executable:file.executable === true});
  }
  assert(groups.size, 'Empty component list');
  for (const group of groups.values()) {
    assert(group.version, 'Missing manifest for ' + group.id);
    group.files.sort((a,b) => a.path < b.path ? -1 : 1);
  }
  return {format, extensions:[...groups.values()].sort((a,b) => a.id < b.id ? -1 : 1)};
}

function verifyList(actual, receipt) {
  assert(checksum.test(receipt.sha256), 'Missing independent SHA-256 for the reviewed file list');
  assert(fs.lstatSync(receipt.file).isFile(), 'Expected a regular file list');
  const bytes = fs.readFileSync(receipt.file);
  assert.equal(sha256(bytes), receipt.sha256, 'Reviewed file list checksum mismatch');
  const expected = JSON.parse(bytes);
  assert.equal(expected.format, format);
  // Compare all files and all manifests, not just added or retired names.
  assert.deepEqual(actual, expected, 'Component differs from the independently reviewed file list');
}

function verifyTransition(oldFiles, newFiles, receipt) {
  const previous = describe(oldFiles), next = describe(newFiles);
  const after = new Map(next.extensions.map(group => [group.id,group]));
  for (const prior of previous.extensions) {
    const current = after.get(prior.id);
    assert(current, 'Dropped previous extension ' + prior.id);
    if (JSON.stringify(prior.files) === JSON.stringify(current.files)) continue;
    assert(compare(current.version, prior.version) > 0, 'Changed extension needs a newer version ' + prior.id);
    const currentNames = new Set(current.files.map(file => file.path));
    for (const file of prior.files) {
      if (currentNames.has(file.path)) continue;
      const viewer = prior.id === office || file.path.startsWith(core + '/resources/pdf-viewer/');
      assert(receipt && viewer, 'Dropped prior component file ' + file.path);
    }
  }
  for (const name of ['desktop-service.json','desktop-ocr.json']) {
    const file = core + '/' + name;
    const prior = oldFiles.find(row => row.path === file);
    const current = newFiles.find(row => row.path === file);
    assert(prior && current && prior.data === current.data, 'Missing or changed ' + name);
  }
  if (receipt) verifyList(next, receipt);
  return next;
}

function verifyInstalled(root, description) {
  const actual = collect(description.extensions.map(({id}) => path.join(root,id)), true);
  assert.deepEqual(actual, description, 'Stale, missing or altered files in the installed component');
}

module.exports = {collect,verifyTransition,verifyInstalled};
if (require.main === module) {
  const [output,...directories] = process.argv.slice(2);
  assert(output && directories.length, 'Expected output path and independently staged extension directories');
  const bytes = Buffer.from(JSON.stringify(collect(directories), null, 2) + '\n');
  fs.writeFileSync(output, bytes, {flag:'wx'});
  console.log(sha256(bytes));
}
