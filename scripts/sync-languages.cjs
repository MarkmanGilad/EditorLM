"use strict";
// The launcher runs before the extension is available, including after rollback.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "src/core/languageRuntime.js"), "utf8").replaceAll("\r\n", "\n");
const target = path.join(root, "desktop/access/languages.js");
const output = "// Generated from src/core/languageRuntime.js by scripts/sync-languages.cjs.\n" + source;
if (process.argv.includes("--check")) {
  if (fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n") !== output)
    throw Error("Run node scripts/sync-languages.cjs to refresh the Desktop language runtime");
} else fs.writeFileSync(target, output);
