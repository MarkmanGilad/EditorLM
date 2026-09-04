import * as path from "node:path";
import { cleanupInstallation, registrationInventoryRoot } from "./registrationInventory.js";

const args = process.argv.slice(2);
const extensionPath = args.length === 0 ? path.resolve(__dirname, "../../..")
  : args.length === 2 && args[0] === "--extension-root" ? args[1] : "";
void cleanupInstallation(extensionPath).then(result => {
  if (result.failures.length) {
    console.error("EditorLM retained conflicting registrations. See", path.join(registrationInventoryRoot(), "cleanup-result.json"));
    process.exitCode = 1;
  }
}).catch((error: unknown) => {
  console.error("EditorLM registration cleanup did not complete; no unowned configuration will be removed:", error);
  process.exitCode = 1;
});
