for (const action of ['login', 'account', 'retry', 'diagnostics', 'save']) {
  document.getElementById(action).onclick = () => window.editorlmAccount.act(action);
}
window.editorlmAccount.status(message => { document.getElementById('message').textContent = message; });
window.editorlmAccount.locking(() => {
  document.getElementById('save').hidden = false;
  document.getElementById('login').hidden = true;
});
