"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.codexExtensionId = void 0;
exports.ensureCodexSidebar = ensureCodexSidebar;
exports.codexExtensionId = "openai.chatgpt";
async function ensureCodexSidebar(host) {
    let extension = host.findExtension();
    let installed = false;
    if (!extension) {
        await host.installExtension();
        installed = true;
        extension = host.findExtension();
    }
    if (!extension) {
        throw new Error("Codex was installed but is not available to activate yet.");
    }
    await extension.activate();
    await host.openSidebar();
    return installed ? "installed-and-opened" : "opened";
}
