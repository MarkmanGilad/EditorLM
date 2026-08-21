const { rmSync } = require("node:fs");
const { resolve } = require("node:path");

const outputPath = resolve(__dirname, "..", "out");
const retryableCodes = new Set(["EBUSY", "ENOTEMPTY", "EPERM"]);
let lastError;

for (let attempt = 0; attempt < 20; attempt += 1) {
  try {
    rmSync(outputPath, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
    process.exit(0);
  } catch (error) {
    if (!retryableCodes.has(error?.code)) {
      throw error;
    }
    lastError = error;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
}

throw lastError;
