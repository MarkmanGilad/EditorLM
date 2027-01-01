// Inside the pinned native shell. Only the existing host MessagePort can
// request a check. No content, keystrokes or account details are read.
const editorlmProvider = onElectron && searchParams.get('editorlmAssistant') === '1' &&
  searchParams.get('editorlmProvider');
let editorlmFrame;
if (editorlmProvider) {
  hostMessaging.onMessage('editorlm-check-assistant', (_event, command) => editorlmFrame?.check(command));
}

function editorlmControls(newFrame, contentDocument, contentWindow, postSize) {
  const extension = searchParams.get('extensionId')?.toLowerCase();
  const codex = editorlmProvider === 'codex' && extension === 'openai.chatgpt';
  const claude = editorlmProvider === 'claude-code' && extension === 'anthropic.claude-code';
  if (!codex && !claude) return;
  // A fresh mount has its own token, unrelated to the keyboard event token.
  const frame = createKeyEventToken();
  const state = {editorlmProbe:frame, editorlmInteractive:false};
  let pending;
  const dispose = () => pending?.stop();
  const current = () => newFrame.isConnected && getActiveFrame() === newFrame && !getPendingFrame() &&
    newFrame.contentDocument === contentDocument && newFrame.contentWindow === contentWindow;

  // A toolbar, help or cancel button can appear before the login surface.
  const selector = codex ? [
    '.fixed.inset-0 .wrap-anywhere > button.w-full',
    '[data-codex-composer-root] [contenteditable="true"]',
    '[data-codex-composer-root] [contenteditable="plaintext-only"]',
    '[data-composer-input] textarea',
  ].join(',') : [
    '[class*="methodSelection_"] button[class*="fullWidthButton_"]:has(+ p[class*="noteBeneathButton_"]):not(:has(svg))',
    '[class*="baseState_"] a[class*="terminalLink_"][href]',
    '[class*="authUrlState_"] form input[class*="codeInput_"]',
    '[class*="messageInput_"][role="textbox"][contenteditable="plaintext-only"]',
  ].join(',');
  function usable(control) {
    if (!control.isConnected || control.matches(':disabled') || control.readOnly ||
        control.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],[aria-readonly="true"],[aria-busy="true"]') ||
        !control.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    const rect = control.getBoundingClientRect();
    const left = Math.max(rect.left, 0), top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, contentWindow.innerWidth);
    const bottom = Math.min(rect.bottom, contentWindow.innerHeight);
    return left < right && top < bottom &&
      control.contains(contentDocument.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  }

  function check(command) {
    const id = command?.id;
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || !id.startsWith(frame)) return;
    if (command.cancel === true) { if (pending?.id === id) dispose(); return; }
    if (command.cancel !== false || !current()) return;
    dispose();
    // Start only on demand, even if the user paused for trust or consent.
    const mutations = new MutationObserver(inspect);
    const layout = new ResizeObserver(inspect);
    const timer = setTimeout(stop, 60000);
    const request = pending = {id,stop};
    function stop() {
      if (pending !== request) return;
      pending = undefined;
      clearTimeout(timer);
      mutations.disconnect();
      layout.disconnect();
      contentDocument.removeEventListener('transitionend', inspect, true);
      contentDocument.removeEventListener('animationend', inspect, true);
    }
    function inspect() {
      if (pending !== request) return;
      if (!current()) return stop();
      // Fixed-position login panels can have a zero-height document root.
      if (!newFrame.clientWidth || !newFrame.clientHeight ||
          !newFrame.checkVisibility({opacityProperty:true,visibilityProperty:true})) return;
      for (const control of contentDocument.querySelectorAll(selector)) {
        if (!usable(control)) continue;
        stop();
        if (!current()) return;
        state.editorlmProbe = id;
        state.editorlmInteractive = true;
        postSize();
        state.editorlmProbe = frame;
        state.editorlmInteractive = false;
        return;
      }
    }
    mutations.observe(contentDocument.documentElement, {childList:true, subtree:true, attributes:true, attributeFilter:[
      'class','style','disabled','hidden','inert','readonly','role','contenteditable','aria-hidden',
      'aria-disabled','aria-readonly','aria-busy','data-codex-composer-root','data-composer-input'
    ]});
    mutations.observe(newFrame, {attributes:true, attributeFilter:['id','class','style','hidden','inert']});
    layout.observe(newFrame);
    layout.observe(contentDocument.documentElement);
    contentDocument.addEventListener('transitionend', inspect, true);
    contentDocument.addEventListener('animationend', inspect, true);
    inspect();
  }
  return {state, check, dispose};
}
