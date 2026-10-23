/** SecretStorage can wait indefinitely for a disconnected browser client.
 * Stop this caller before the local bridge deadline. A late secret response
 * cannot resume authorization, refresh a token or send a provider request. */
export async function readAccountSession(read: () => PromiseLike<string | undefined>, timeoutMs = 15_000): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("editorlm_account_session_timeout")), timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(read), expired]);
  } finally {
    clearTimeout(timer!);
  }
}
