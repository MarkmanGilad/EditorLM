/** Minimal view of `vscode.extensions`, injectable for tests. */
export interface ExtensionRegistryView {
  present(extensionId: string): boolean;
  onDidChange(listener: () => void): { dispose(): void };
}

/**
 * VS Code resolves `workbench.extensions.installExtension` before the running
 * extension host has registered the new extension. Wait for the registry change
 * instead of treating the gap as a failed installation. Resolves false only if
 * the extension is still absent after the bounded wait (a real reload case).
 */
export function waitForExtensionRegistration(extensionId: string, registry: ExtensionRegistryView, timeoutMs = 30_000): Promise<boolean> {
  if (registry.present(extensionId)) return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscription: { dispose(): void } | undefined;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      subscription?.dispose();
      resolve(result);
    };
    subscription = registry.onDidChange(() => { if (registry.present(extensionId)) finish(true); });
    if (settled) { subscription.dispose(); return; }
    timer = setTimeout(() => finish(registry.present(extensionId)), timeoutMs);
    // The change may have landed between the first check and subscribing.
    if (registry.present(extensionId)) finish(true);
  });
}


/** A missing preinstalled extension may need registration/reload, never a download. */
export async function ensureExtensionRegistration(extensionId: string, registry: ExtensionRegistryView,
  install?: (extensionId: string) => Promise<void>, timeoutMs = 30_000): Promise<boolean> {
  if (registry.present(extensionId)) return true;
  if (install) await install(extensionId);
  return waitForExtensionRegistration(extensionId, registry, timeoutMs);
}
