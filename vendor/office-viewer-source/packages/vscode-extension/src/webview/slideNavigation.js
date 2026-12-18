// This self-contained function is also inserted in the pinned desktop webview.
export function enableSlideNavigation(viewer, api, selectionSession) {
  let latest = 0;
  window.addEventListener('message', async event => {
    const message = event.data;
    if (message?.type !== 'editorlm-show-slide' || message.selectionSession !== selectionSession
      || !Number.isSafeInteger(message.id) || message.id <= latest) return;
    const { slide, end, id } = message;
    latest = id;
    const finish = status => api.postMessage({ type: 'editorlm-slide-result', selectionSession, id, status });
    // scrollToSlide clamps invalid indices. Reject them before converting
    // from a one-based citation to the viewer's zero-based slide index.
    if (!Number.isSafeInteger(slide) || slide < 1 || !Number.isSafeInteger(end)
      || end < slide || end > viewer.slideCount) return finish('out-of-range');
    try {
      if (viewer.availableSlideCount < slide) await viewer.waitUntilLayoutComplete();
      if (latest !== id) return;
      if (viewer.availableSlideCount < slide) return finish('unavailable');
      viewer.scrollToSlide(slide - 1);
      finish('shown');
    } catch { finish('unavailable'); }
  });
  api.postMessage({ type: 'editorlm-slides-ready', selectionSession });
}
