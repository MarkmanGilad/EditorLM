// Narrow, fail-closed adapter for the pinned 0.86.1 renderer. Never edit node_modules.
export function patchPptxMedia(source) {
  let result = source.replace(/\r\n/g, '\n');
  const replace = (before, after) => {
    if (result.split(before).length !== 2) throw new Error('Pinned PPTX media patch drift: ' + before.slice(0, 90));
    result = result.replace(before, after);
  };
  replace('\tfor (let e of t) {\n\t\tlet t;\n\t\ttry {\n\t\t\tt = await n.fetchMedia(e.mediaPath);\n\t\t} catch (t) {\n\t\t\tthrow u(), nt(e, t);\n\t\t}',
    `\tfor (let e of t) {
    let t, mediaFailure;
    try {
      t = await n.fetchMedia(checkedMediaPath(n.slideIndex, e));
    } catch (error) {
      if (!(error instanceof PptxMediaUnavailable)) { u(); throw error; }
      mediaFailure = error;
      reportPptxMediaFailure(n.slideIndex, e, error.kind, error);
      t = new Blob();
    }`);
  replace('o = URL.createObjectURL(i), s =', 'o = mediaFailure ? "" : URL.createObjectURL(i), s =');
  replace('s.src = o, s.preload = "metadata"', 'o && (s.src = o), s.preload = "metadata"');
  replace('loadState: "loading",', 'loadState: mediaFailure ? "error" : "loading",');
  replace('l || (p.loadState = "error", d(z(e, s, "decode")));',
    'l || (p.loadState = "error", reportPptxMediaFailure(n.slideIndex, e, "decode", s.error));');
  replace('\t\ttry {\n\t\t\ts.load();\n\t\t} catch (t) {\n\t\t\tlet n = z(e, s, "load", t);\n\t\t\tthrow u(), n;\n\t\t}',
    `\t\tif (!mediaFailure) try { s.load(); } catch (error) {
      if (error?.name !== "NotSupportedError") { u(); throw error; }
      p.loadState = "error";
      reportPptxMediaFailure(n.slideIndex, e, "load", error);
    }`);
  replace('\t\tfor (let n of c) {\n\t\t\tlet { x: r', '\t\tfor (let n of c) {\n      if (n.loadState === "error") continue;\n\t\t\tlet { x: r');
  replace('\t}, b = (e) => {\n\t\ttry {', '\t}, b = (e) => {\n    if (l || e.loadState === "error") return;\n\t\ttry {');
  const playbackFailure = `if (l) return;
      if (t?.name === "NotAllowedError" || t?.name === "AbortError") return;
      if (t?.name === "NotSupportedError" || e.media.error) {
        e.loadState = "error";
        reportPptxMediaFailure(n.slideIndex, e.el, "play", t);
      } else d(t instanceof Error ? t : new Error(String(t)));`;
  replace('\t\t\t\td(z(e.el, e.media, "play", t));', playbackFailure);
  replace('\t\t\td(z(e.el, e.media, "play", t));', playbackFailure);
  replace('\t\t\treturn await $e(e, this._preflight.slides[t]?.mediaElements ?? [], {\n\t\t\t\twidth: i,',
    '\t\t\treturn await $e(e, this._preflight.slides[t]?.mediaElements ?? [], {\n        slideIndex: t,\n\t\t\t\twidth: i,');
  return `import { checkedMediaPath, PptxMediaUnavailable, reportPptxMediaFailure } from 'editorlm-pptx-media';\n${result}`;
}
