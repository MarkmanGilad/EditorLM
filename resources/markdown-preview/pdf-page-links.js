// Use VS Code's existing link opener and EditorLM PDF view identities. This
// script changes only the clicked DOM link, never the Markdown source.
(() => {
  if (window.__editorlmPdfPageLinks) return;
  const state = { source: undefined };
  window.__editorlmPdfPageLinks = state;

  function sourceUri() {
    return state.source ?? JSON.parse(document.getElementById("vscode-markdown-preview-data")
      ?.getAttribute("data-settings") ?? "{}").source;
  }

  // Native previews can change documents without replacing their webview.
  window.addEventListener("message", event => {
    if (event.data?.type === "updateContent" && typeof event.data.source === "string") {
      state.source = event.data.source;
    }
  });

  // Window capture runs before Markdown's document-capture link resolver,
  // which discards the query when resolving a relative file link.
  window.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0) return;
    const anchor = event.target?.closest?.("a[href]");
    if (!anchor) return;
    const originalHref = anchor.getAttribute("href");
    const originalDataHref = anchor.getAttribute("data-href");
    const raw = originalDataHref ?? originalHref;
    if (!raw) return;
    try {
      // Root-relative Markdown links have workspace-root semantics. Leave them
      // to the native resolver, along with external URLs and non-page links.
      if (raw.startsWith("/") || raw.includes("\\")) return;
      const source = new URL(sourceUri());
      if (!["file:", "vscode-remote:"].includes(source.protocol)) return;
      const target = new URL(raw, source);
      if (!["file:", "vscode-remote:"].includes(target.protocol)
        || !/\.pdf$/i.test(target.pathname) || target.search) return;
      const pageText = /^page=([1-9]\d*)$/i.exec(decodeURIComponent(target.hash.slice(1)))?.[1];
      if (!pageText || !Number.isSafeInteger(Number(pageText))) return;
      // A new identity on EVERY click also handles returning to a citation
      // after manually scrolling an already-open PDF tab.
      target.search = new URLSearchParams({ editorlmPdfView: crypto.randomUUID(), page: pageText }).toString();
      target.hash = "";
      const href = target.toString();
      anchor.setAttribute("href", href);
      anchor.setAttribute("data-href", href);
      // Let the native webview forward this absolute local URI. No command
      // permissions, extra host bridge, or replacement preview is required.
      setTimeout(() => {
        if (anchor.getAttribute("href") !== href) return;
        anchor.setAttribute("href", originalHref);
        if (originalDataHref === null) anchor.removeAttribute("data-href");
        else anchor.setAttribute("data-href", originalDataHref);
      }, 0);
    } catch {
      // Unsupported/malformed links retain the native behavior.
    }
  }, true);
})();
