/** Desktop-only routing. This is never an arbitrary redirect or an auth proof. */
export function requireDesktopCallback(value: string): string {
  const match = /^vscode:\/\/editorlm\.editorlm\/auth-callback\?windowId=([1-9][0-9]{0,9})$/.exec(value);
  if (!match || Number(match[1]) > 2147483647) throw Error("editorlm_callback_routing_unavailable");
  return value;
}
