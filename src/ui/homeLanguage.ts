/** Only a transient focus request survives the webview replacement. Consent never does. */
export function homeLanguageScript(documentId: number): string {
  return `document.querySelectorAll('select#interface-language').forEach(select => {
    const state = vscode.getState() || {};
    if (state.focusLanguage) {
      vscode.setState({ disclosures: state.disclosures });
      select.focus();
    }
    select.addEventListener('change', event => {
      if (!event.isTrusted || select.value === document.documentElement.lang) return;
      document.querySelectorAll('#usage-review input').forEach(input => { input.checked = false; });
      document.querySelectorAll('#usage-review button, #install-approve')
        .forEach(button => { button.disabled = true; });
      vscode.setState({ disclosures: vscode.getState()?.disclosures, focusLanguage: true });
      vscode.postMessage({ command: 'interface-language', language: select.value, documentId: ${documentId} });
    });
  });`;
}
