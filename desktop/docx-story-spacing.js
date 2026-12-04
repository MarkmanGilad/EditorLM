// Called only for intersecting flow rectangles in the pinned DOCX renderer.
// Word can collapse spacing between paragraphs in the same header or footer.
// The retained rectangles include that spacing even after the next line moves up.
(function sharesParagraphSpacing(domain, a, b) {
  if ((domain?.kind !== 'header' && domain?.kind !== 'footer') ||
      a.flowDomainId !== b.flowDomainId || a.kind !== 'paragraph' || b.kind !== 'paragraph') return false;
  const [first, second] = a.flowBounds.yPt <= b.flowBounds.yPt ? [a, b] : [b, a];
  const after = first.spacing.afterPt;
  const before = second.spacing.beforePt;
  if (!(after > 0 || before > 0)) return false;
  const tolerance = 0.000001;
  const nextTextStart = second.flowBounds.yPt + before;
  const previousTextEnd = first.flowBounds.yPt + first.flowBounds.heightPt - after;
  if (previousTextEnd > nextTextStart + tolerance) return false;
  return first.lines.every(line => line.bounds.yPt + line.bounds.heightPt <= nextTextStart + tolerance) &&
    second.lines.every(line => line.bounds.yPt >= nextTextStart - tolerance);
})
