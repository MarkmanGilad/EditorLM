const fs = require('node:fs');

// Follow the path across atomic replacements, including in synced folders.
// Node shares the stat watcher between listeners on the same local file.
function watchLocalFile(uri, onChange, onDelete) {
  if (uri.scheme !== 'file') return { dispose() {} };
  let deleteTimer;
  let disposed = false;
  const changed = (now, previous) => {
    clearTimeout(deleteTimer);
    if (onDelete && now.nlink === 0n && previous.isFile()) {
      // A save may briefly remove the old file before moving the new one in.
      deleteTimer = setTimeout(() => fs.stat(uri.fsPath, error => {
        if (!disposed && error?.code === 'ENOENT') onDelete();
      }), 1800);
    }
    if (now.isFile() && (now.mtimeNs !== previous.mtimeNs || now.ctimeNs !== previous.ctimeNs ||
        now.ino !== previous.ino || now.size !== previous.size)) onChange();
  };
  fs.watchFile(uri.fsPath, { bigint: true, persistent: false, interval: 800 }, changed);
  return { dispose() {
    disposed = true;
    clearTimeout(deleteTimer);
    fs.unwatchFile(uri.fsPath, changed);
  } };
}

// The preview renderer uses uri, version, lineCount and getText(). A reopened
// TextDocument may start at version 1 again. Negative revisions also bypass
// the Markdown parser's shared cache of positive TextDocument versions.
async function markdownSnapshot(workspace, document, previous) {
  let text;
  const version = document.version;
  if (!document.isDirty) {
    const bytes = await workspace.fs.readFile(document.uri);
    text = await workspace.decode(bytes, { encoding: document.encoding });
  }
  if (text === undefined || document.isDirty || document.version !== version) text = document.getText();
  if (previous && previous.getText() === text) return previous;
  return {
    uri: document.uri,
    version: (previous?.version ?? 0) - 1,
    lineCount: text.split(/\r\n|\r|\n/).length,
    getText: () => text,
  };
}

module.exports = { watchLocalFile, markdownSnapshot };
