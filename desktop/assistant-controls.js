// Installed only in the pinned Windows webview wrapper. The signal has
// no input value, text, account identifier, URL, screenshot or DOM content.
// Stop as soon as the assistant can take input or offer a sign-in action.
if (onElectron && searchParams.get('editorlmAssistant') === '1') {
  const observe = new MutationObserver(() => check());
  const timer = setTimeout(() => observe.disconnect(), 60000);
  const stop = () => { observe.disconnect(); clearTimeout(timer); };
  const check = () => {
    if (!newFrame.isConnected || newFrame.contentDocument !== contentDocument) return stop();
    const controls = contentDocument.querySelectorAll(
      '[contenteditable="true"], textarea:enabled, input:enabled, button:enabled, [role="button"], [role="textbox"]'
    );
    for (const control of controls) {
      if (control.disabled || control.readOnly || control.type === 'hidden' ||
          control.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],[aria-readonly="true"]') ||
          !control.getClientRects().length ||
          contentWindow.getComputedStyle(control).visibility !== 'visible') continue;
      stop();
      editorlmInteractive = true;
      postSize();
      return;
    }
  };
  observe.observe(contentDocument.documentElement, {childList:true, subtree:true, attributes:true,
    attributeFilter:['class','style','disabled','readonly','aria-disabled','aria-readonly','aria-hidden','contenteditable','hidden','inert','type','role']});
  check();
}
