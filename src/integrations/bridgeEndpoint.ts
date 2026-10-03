import * as fs from "node:fs/promises";
import * as path from "node:path";

export function unixBridgeSocketPath(directory: string): string {
  const socket = path.join(directory, "bridge.sock");
  // Darwin sockaddr_un reserves 104 bytes including the terminating zero.
  if (Buffer.byteLength(socket, "utf8") > 103) throw new Error("editorlm_bridge_socket_path_too_long");
  return socket;
}

export async function createBridgeEndpoint(bridgeId: string, platform = process.platform): Promise<{ pipeName: string; cleanup(): Promise<void> }> {
  if (platform === "win32") return { pipeName: `\\\\.\\pipe\\editorlm-${bridgeId}`, cleanup: async () => {} };
  // macOS TMPDIR and VS Code globalStorage paths can exceed the Unix socket limit.
  // mkdtemp creates a unique directory; permissions protect the socket and user.
  const directory = await fs.mkdtemp("/tmp/editorlm-bridge-");
  try {
    await fs.chmod(directory, 0o700);
    const pipeName = unixBridgeSocketPath(await fs.realpath(directory));
    return { pipeName, cleanup: async () => {
      await fs.unlink(pipeName).catch(error => { if (error.code !== "ENOENT") throw error; });
      await fs.rmdir(directory).catch(error => { if (error.code !== "ENOENT") throw error; });
    } };
  } catch (error) {
    await fs.rmdir(directory).catch(() => {});
    throw error;
  }
}
