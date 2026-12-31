// Injected into each native Windows system-extension scanner at package time.
// The snapshot is a set of replacements. An omitted Junction must not erase
// a built-in from the catalog, especially the Office activation dependency.
async function editorlmBuiltinCatalog(input, resolve, installedLocation) {
  const snapshot = await resolve(input.location);
  if (input.type !== 0 || input.location.scheme !== 'file' ||
      !/\/User\/globalStorage\/editorlm\.editorlm\/desktop-components\/\d+\.\d+\.\d+\/[0-9a-f]{64}$/i.test(input.location.path))
    return snapshot;

  // Resolve unchanged extensions from the packaged editor itself. Never use
  // a fallback path read from a writable profile or supplied by a link.
  const installed = await resolve(installedLocation());
  if (!installed.children?.length) throw Error('Missing packaged system extensions');
  const allowed = new Set(['editorlm.editorlm', 'editorlm.office-open-xml-viewer',
    'editorlm.email-reader', 'editorlm.rtf-markdown-editor']);
  const changes = new Map();
  for (const item of snapshot.children || []) {
    if (!item.isDirectory || item.isSymbolicLink || !allowed.has(item.name)) continue;
    const slot = item.name === 'editorlm.editorlm' ? 'editorlm' : item.name;
    changes.set(slot, item);
  }
  // A valid optional extension can be entirely new on this base version.
  const children = installed.children.filter(item => !changes.has(item.name));
  children.push(...changes.values());
  return {...snapshot, children};
}
