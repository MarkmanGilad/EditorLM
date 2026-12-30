// The build embeds this function in the pinned VSCodium installation CLI.
// Use only for verified, single-platform Codex packages. The upstream reader
// is lazy. Permit one pending read and at most four open writers. Keep its
// path, file-mode, cancellation and write handling, including empty directories.
module.exports = function extractVerifiedCodex(zip, destination, options, token, api) {
  const {open, mode, write, mkdir, progress} = api;
  const names = new Set();
  let read = 0, processed = 0, files = 0, writers = 0;
  let pending = false, closed = false, failure;
  return new Promise((resolve, reject) => {
    function finish() {
      if (!closed || writers) return;
      cancel.dispose();
      if (failure) reject(failure);
      else if (processed !== zip.entryCount) reject(new Error('Incomplete extension package'));
      else resolve();
    }
    function stop(error) {
      failure ??= error;
      if (!closed) {
        closed = true;
        try { zip.close(); } catch { /* Preserve the first error. */ }
      }
      finish();
    }
    const cancel = token.onCancellationRequested(() => stop(new Error('Installation cancelled')));
    function next() {
      if (pending || closed || writers >= 4 || (read === zip.entryCount && writers)) return;
      pending = true;
      try { zip.readEntry(); } catch (error) { stop(error); }
    }
    async function extract(entry) {
      if (!options.sourcePathRegex.test(entry.fileName)) return false;
      // The native source prefix is "^extension", without its separator.
      // It installs extension.vsixmanifest at the root as .vsixmanifest.
      const suffix = entry.fileName.replace(options.sourcePathRegex, '');
      if (!suffix.startsWith('/') && suffix !== '.vsixmanifest') throw new Error('Invalid extension prefix');
      const name = suffix === '.vsixmanifest' ? suffix : suffix.slice(1);
      if (!name) return false;
      const directory = name.endsWith('/');
      const relative = directory ? name.slice(0, -1) : name;
      if (/[\\:\0]/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part)))
        throw new Error('Invalid extension path');
      const key = relative.toLowerCase();
      if (names.has(key)) throw new Error('Duplicate extension path');
      names.add(key);
      if (directory) { await mkdir(destination, relative); return false; }
      const stream = await open(zip, entry);
      try {
        if (!closed) await write(stream, name, mode(entry), destination, options, token);
      } finally { stream.destroy(); }
      return true;
    }
    zip.once('error', stop);
    zip.once('close', () => { closed = true; finish(); });
    zip.on('entry', entry => {
      pending = false;
      if (closed) return;
      read++;
      writers++;
      extract(entry).then(written => {
        if (closed) return;
        processed++;
        if (written) files++;
        if (processed === zip.entryCount || processed % 128 === 0 || (written && files === 1))
          progress(files, processed, zip.entryCount);
      }).catch(stop).finally(() => {
        writers--;
        if (closed) finish();
        else next();
      });
      next();
    });
    if (token.isCancellationRequested) stop(new Error('Installation cancelled'));
    else next();
  });
};
