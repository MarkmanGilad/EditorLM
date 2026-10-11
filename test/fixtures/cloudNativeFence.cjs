'use strict';
const assert = require('node:assert/strict');

// Synthetic kernel boundary for the real serialized native adapter. No files
// or real processes are opened by this fixture.
exports.fenceFs = function () {
  const files = new Map(), descriptors = new Map(); let next = 10, fault;
  const info = file => ({ uid: 0, gid: 1000, mode: 0o10620, nlink: 1, dev: 1, ino: file.ino,
    isFIFO: () => true, isSymbolicLink: () => false });
  const api = {
    constants: { O_WRONLY: 1, O_NONBLOCK: 2, O_NOFOLLOW: 4 },
    openSync(path, flags) {
      assert.match(path, /^\/run\/editorlm-idle-fences\/[a-f0-9]{64}-[0-9]+-(claude|codex)\.fifo$/);
      assert.equal(flags, 7);
      if (fault === 'open') throw Error('missing protected FIFO');
      const file = { ino: ++next, vetoes: 0, closed: false }; files.set(path, file); descriptors.set(next, file); return next;
    },
    lstatSync(path) {
      if (path === '/run' || path === '/run/editorlm-idle-fences') return {
        uid: 0, mode: 0o40711, isDirectory: () => true, isSymbolicLink: () => fault === 'parent-link' };
      assert.ok(files.has(path)); return info(files.get(path));
    },
    fstatSync(fd) { assert.ok(descriptors.has(fd)); return info(descriptors.get(fd)); },
    writeSync(fd, bytes) {
      const file = descriptors.get(fd); assert.ok(file && !file.closed);
      assert.deepEqual([...bytes], [1]);
      if (fault === 'write') throw Error('synthetic writer failure');
      file.vetoes++; return 1;
    },
    closeSync(fd) { const file = descriptors.get(fd); assert.ok(file && !file.closed); file.closed = true; },
  };
  return { api, files, fail(value) { fault = value; } };
};
