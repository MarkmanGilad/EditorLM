/** Extract the local-only startup notice from the single managed router template. */
export function connectionNoticeFromRouter(router: string): string {
  const end = "<!-- /editorlm-agent-connection -->\n\n";
  const position = router.indexOf(end);
  if (!router.startsWith("<!-- editorlm-agent-connection: v1 -->") || position < 0) throw Error("agent_connection_notice_missing");
  return router.slice(0, position + end.length);
}
