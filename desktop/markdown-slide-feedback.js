// Injected into VSCodium's native Markdown preview. Only this UI boundary
// handles the rejected promise. Direct callers of the commands still get it.
(async function editorlmPreviewSlide(api, command, ...args) {
  try {
    return await api.commands.executeCommand(command, ...args);
  } catch (error) {
    const message = error instanceof Error && typeof error.message === 'string' ? error.message : '';
    // The host already localized these. Never surface arbitrary exception text.
    if (/^No slide [1-9]\d{0,15}\. This presentation has [1-9]\d{0,15} slides\.$/.test(message) ||
        /^שקף [1-9]\d{0,15} לא קיים\. במצגת יש [1-9]\d{0,15} שקפים\.$/.test(message)) {
      void api.window.showErrorMessage(message);
      return;
    }
    const he = /^he(?:-|$)/i.test(api.env.language);
    if (message === 'The slide number is outside this presentation.') {
      void api.window.showErrorMessage(he ? 'מספר השקף חורג מטווח השקפים במצגת.' : message);
      return;
    }
    void api.window.showErrorMessage(he ? 'לא ניתן לפתוח את השקף. יש לבדוק את ההפניה.' : 'Could not open the slide. Check the reference.');
    throw error;
  }
})
