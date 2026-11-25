for (const action of ['login', 'account', 'retry']) {
  document.getElementById(action).onclick = () => window.editorlmAccount.act(action);
}
window.editorlmAccount.status(message => { document.getElementById('message').textContent = message; });
