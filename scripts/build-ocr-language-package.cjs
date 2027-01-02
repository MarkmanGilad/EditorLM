// Offline packaging only: operators supply separately downloaded, pinned inputs.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validateRelease, versionParts } = require("../out/src/capabilities/contracts.js");

function buildOcrLanguagePackage(input, output, language, keyId, version, sources = require("./ocr-language-sources.json"), minimumClientVersion = "1.4.0") {
  versionParts(version);
  versionParts(minimumClientVersion);
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId)) throw Error("Invalid signing key identifier");
  if (!/^[a-z]{3}$/.test(language) || sources.schemaVersion !== 1 || !Object.hasOwn(sources.languages, language)) throw Error("Unknown pinned OCR language");
  const source = sources.languages[language];
  const files = [[`${language}.traineddata`, source], ["tessdata-LICENSE", sources.license]].map(([name, metadata]) => {
    const bytes = fs.readFileSync(path.join(input, name));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (bytes.length !== metadata.size || sha256 !== metadata.sha256) throw Error("OCR input integrity mismatch: " + name);
    return { name, bytes, sha256 };
  });
  const release = { schemaVersion: 1, keyId, id: `ocr.${language}`, version, category: "ocr-language",
    minimumClientVersion, defaultLocale: "en", locales: { en: { title: source.title, description: "Local source OCR language data; does not change project language defaults" } },
    targets: [{ os: "win32", arch: "x64" }],
    dependencies: [{ id: "editorlm.core", version }],
    assets: files.map(file => ({ path: file.name, size: file.bytes.length, sha256: file.sha256 })),
    components: [{ type: "ocr-language", handlerVersion: 1, config: { asset: `${language}.traineddata`, language, locale: source.locale } },
      { type: "managed-data", handlerVersion: 1, config: { asset: "tessdata-LICENSE" } }],
  };
  validateRelease(release);
  const target = path.resolve(output);
  if (fs.existsSync(target)) throw Error("Output must be a new directory");
  fs.mkdirSync(target, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(target, file.name), file.bytes, { flag: "wx" });
  fs.writeFileSync(path.join(target, "release.json"), JSON.stringify(release, null, 2) + "\n", { flag: "wx" });
  return release;
}
module.exports = { buildOcrLanguagePackage };
if (require.main === module) {
  const [input, output, language, keyId, version, flag, minimum] = process.argv.slice(2);
  if (process.argv.length !== 7 && !(process.argv.length === 9 && flag === "--minimum-client-version" && minimum)) throw Error("Usage: node scripts/build-ocr-language-package.cjs INPUT NEW_OUTPUT LANGUAGE KEY_ID VERSION [--minimum-client-version VERSION]");
  require('./desktop-service-costs.cjs').enforce('package', version);
  buildOcrLanguagePackage(input, output, language, keyId, version, undefined, minimum);
  console.log("Unsigned OCR language package prepared; nothing installed or published.");
}
