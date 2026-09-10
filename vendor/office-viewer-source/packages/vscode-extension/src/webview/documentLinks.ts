type Target = { kind: 'external'; url: string } | { kind: 'internal'; ref: string };

/** The host owns external navigation; bookmark resolution remains document-local. */
export function createDocumentLinkHandler(
  openExternal: (url: string) => void,
  resolveBookmark: (ref: string) => Promise<number | undefined>,
  scrollToPage: (page: number) => void,
  reportError: (error: unknown) => void,
) {
  let generation = 0;
  let disposed = false;
  return {
    async click(target: Target): Promise<void> {
      if (disposed) return;
      const current = ++generation;
      try {
        if (target.kind === 'external') { openExternal(target.url); return; }
        const page = await resolveBookmark(target.ref);
        if (!disposed && generation === current && page !== undefined) scrollToPage(page);
      } catch (error) {
        if (!disposed && generation === current) reportError(error);
      }
    },
    dispose() { disposed = true; generation++; },
  };
}
