// Builds unsigned, reviewable releases only. Signing and publication are separate.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validateRelease, versionParts, compareVersions, sharedCoreTargets, sharedCoreMinimumClientVersion } = require("../out/src/capabilities/contracts.js");

function buildPackages(repository, output, keyId, version, { includeMacos = false, linuxPreview = false, coreVersion = version, legacyPlatformCore = false } = {}) {
  if (typeof includeMacos !== "boolean") throw Error("includeMacos must be a boolean");
  if (typeof linuxPreview !== "boolean") throw Error("linuxPreview must be a boolean");
  if (includeMacos && linuxPreview) throw Error("Linux preview must be a separate release");
  versionParts(version);
  versionParts(coreVersion);
  if (typeof legacyPlatformCore !== "boolean") throw Error("legacyPlatformCore must be a boolean");
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(keyId)) throw Error("Invalid signing key identifier");
  const target = path.resolve(output);
  if (fs.existsSync(target)) throw Error("Output must be a new directory");
  const service = JSON.parse(fs.readFileSync(path.join(repository, "gateway/skill-service/manifest.json"), "utf8"));
  const acquisition = service.skills?.["editorlm-source-acquisition"];
  if (acquisition && (acquisition.capability !== "editorlm.core" || acquisition.directory !== "source-acquisition" || !fs.existsSync(path.join(repository, "gateway/skill-service/skills/source-acquisition/SKILL.md")))) throw Error("Source Acquisition must have a core manifest entry and service body before activation");
  const skills = fs.readdirSync(path.join(repository, "resources/project-shell/skills/stubs"), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && (entry.name !== "source-acquisition" || acquisition))
    .sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).map(entry => {
      const markdown = fs.readFileSync(path.join(repository, "resources/project-shell/skills/stubs", entry.name, "SKILL.md"), "utf8");
      const name = markdown.match(/^name:\s*(.+)$/m)?.[1].trim();
      const description = markdown.match(/^description:\s*(.+)$/m)?.[1].trim();
      if (!name || !description) throw Error("Invalid managed stub metadata");
      return { name, description: description.replace(/^['"]|['"]$/g, "") };
    });
  const common = { schemaVersion: 1, keyId, version, minimumClientVersion: service.minimumClientVersion ?? "1.4.0", defaultLocale: "en",
    targets: [{ os: "win32", arch: "x64" }], dependencies: [], assets: [] };
  const coreDependency = [{ id: "editorlm.core", version: coreVersion }];
  const releases = [
    { ...common, id: "editorlm.core", category: "core", locales: { en: { title: "EditorLM", description: "Source-grounded document workflows" }, he: { title: "EditorLM", description: "כתיבת מסמכים מבוססי מקורות" } }, components: [{ type: "managed-skills", handlerVersion: 1, config: { skills: skills.filter(skill => !skill.name.startsWith("editorlm-medical-")) } }] },
    ...["codex", "claude-code", "github-copilot"].map(host => ({ ...common, id: `provider.${host}`, category: "provider", minimumClientVersion: host === "github-copilot" ? "2.5.27" : common.minimumClientVersion, dependencies: coreDependency, locales: { en: { title: ({ codex: "Codex", "claude-code": "Claude Code", "github-copilot": "GitHub Copilot" })[host], description: "VS Code agent extension and EditorLM connection" } }, components: [{ type: "provider", handlerVersion: 1, config: { host } }] })),
    { ...common, id: "medical.il-disability", category: "expertise", dependencies: coreDependency, locales: { en: { title: "Disability and medical committees", description: "Israeli impairment schedule and medical document workflows" }, he: { title: "נכות וועדות רפואיות", description: "תקנות הנכות וסוגי מסמכים רפואיים" } }, components: [
      { type: "managed-skills", handlerVersion: 1, config: { skills: skills.filter(skill => skill.name.startsWith("editorlm-medical-")) } },
      { type: "project-assets", handlerVersion: 1, config: { asset: "DisabilityStatue.html", destination: "law/impairment-schedule/DisabilityStatue.html" } },
      { type: "project-assets", handlerVersion: 1, config: { asset: "SOURCE_VERSION", destination: "law/impairment-schedule/SOURCE_VERSION" } },
      ...["Claim-Template.dotx", "Hebrew-Template.dotx"].map(asset => ({ type: "project-assets", handlerVersion: 1, config: { asset, destination: "law/templates/" + asset } })),
      { type: "node-handler", handlerVersion: 1, config: { handler: "medical-source-extractor", asset: "sourceExtractor.js" } },
    ] },
  ];
  // Earlier clients require exact bundled/core equality and cannot activate
  // this prebundled envelope. Publication still requires service acceptance.
  if (acquisition) {
    const minimum = acquisition.minimumClientVersion ?? service.minimumClientVersion;
    releases[0].minimumClientVersion = compareVersions(minimum, "2.2.8") > 0 ? minimum : "2.2.8";
  }
  // A package must not advertise compatibility below any core it activates.
  // This also gates the medical extractor/reference contract on the joint client.
  for (const release of releases) {
    const requirements = [common.minimumClientVersion,
      ...(release.id === "editorlm.core" && service.projectWorkflow?.minimumClientVersion ? [service.projectWorkflow.minimumClientVersion] : []),
      ...Object.values(service.skills ?? {}).filter(skill => skill.capability === release.id).map(skill => skill.minimumClientVersion ?? common.minimumClientVersion)];
    for (const minimum of requirements) if (compareVersions(minimum, release.minimumClientVersion) > 0) release.minimumClientVersion = minimum;
  }
  // Opt-in candidates only: native acceptance and publication are separate.
  // Keep Windows in the same release so exact core dependencies stay usable.
  // Medical/OCR packages retain their existing platform boundary.
  if (includeMacos) for (const release of releases) {
    if (release.category !== "core" && release.category !== "provider") continue;
    release.targets = [...release.targets, { os: "darwin", arch: "arm64" }, { os: "darwin", arch: "x64" }];
    if (release.id === "provider.github-copilot" && compareVersions(release.minimumClientVersion, "2.6.41") < 0) release.minimumClientVersion = "2.6.41";
    if (compareVersions(release.minimumClientVersion, "2.5.4") < 0) release.minimumClientVersion = "2.5.4";
  }
  if (includeMacos) for (const release of releases) {
    // Otherwise an older Windows client could select the new medical release
    // even though its exact core dependency requires the newer client.
    if (release.dependencies.some(dependency => dependency.id === "editorlm.core")
        && compareVersions(release.minimumClientVersion, releases[0].minimumClientVersion) < 0) {
      release.minimumClientVersion = releases[0].minimumClientVersion;
    }
  }
  const files = new Map([
    ["Claim-Template.dotx", path.join(repository, "resources/templates/medical/Claim-Template.dotx")],
    ["Hebrew-Template.dotx", path.join(repository, "resources/templates/defaults/Hebrew-Template.dotx")],
    ["DisabilityStatue.html", path.join(repository, "resources/Law/DisabilityStatue.html")],
    ["SOURCE_VERSION", path.join(repository, "resources/Law/SOURCE_VERSION")],
    ["sourceExtractor.js", path.join(repository, "out/src/impairmentSchedule/sourceExtractor.js")],
  ]);
  const medical = releases.at(-1);
  medical.assets = [...files].map(([name, source]) => {
    const bytes = fs.readFileSync(source);
    return { path: name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  const selectedReleases = linuxPreview ? releases.filter(release =>
    ["editorlm.core", "provider.codex", "provider.claude-code", "provider.github-copilot", "medical.il-disability"].includes(release.id)) : releases;
  if (linuxPreview) for (const release of selectedReleases) {
    // Only the x64 browser host and optional medical package are in scope. No desktop or OCR
    // compatibility is inferred for other architectures or OCR packages.
    release.targets = [{ os: "linux", arch: "x64" }];
    if (compareVersions(release.minimumClientVersion, "2.6.48") < 0) release.minimumClientVersion = "2.6.48";
  }
  if (!legacyPlatformCore) {
    // One exact manifest for all four supported targets. Native releases have independent
    // versions and pin this same coreVersion; platform builds must never fork its bytes.
    const core = releases[0];
    core.version = coreVersion;
    core.targets = sharedCoreTargets.map(target => ({ ...target }));
    if (compareVersions(core.minimumClientVersion, sharedCoreMinimumClientVersion) < 0) core.minimumClientVersion = sharedCoreMinimumClientVersion;
    for (const release of selectedReleases) if (release.dependencies.some(dependency => dependency.id === core.id)
      && compareVersions(release.minimumClientVersion, core.minimumClientVersion) < 0) release.minimumClientVersion = core.minimumClientVersion;
  }
  for (const release of selectedReleases) validateRelease(release);
  fs.mkdirSync(target, { recursive: true });
  for (const release of selectedReleases) {
    const directory = path.join(target, release.id, release.version);
    fs.mkdirSync(directory, { recursive: true });
    if (release === medical) for (const [name, source] of files) fs.copyFileSync(source, path.join(directory, name), fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(path.join(directory, "release.json"), JSON.stringify(release, null, 2) + "\n", { flag: "wx" });
  }
  return selectedReleases;
}
module.exports = { buildPackages };
if (require.main === module) {
  const [output, keyId, version, flag, coreVersion] = process.argv.slice(2);
  if (!output || !keyId || !version || process.argv.length > 7 || (flag !== undefined && !["--include-macos", "--linux-preview"].includes(flag))) throw Error("Usage: node scripts/build-capability-packages.cjs NEW_OUTPUT KEY_ID NATIVE_VERSION [--include-macos|--linux-preview] [SHARED_CORE_VERSION]");
  const enforce = require('./desktop-service-costs.cjs').isolatedGate();
  for (const target of new Set([version, coreVersion ?? version])) enforce('package', target);
  buildPackages(path.resolve(__dirname, ".."), output, keyId, version, { includeMacos: flag === "--include-macos", linuxPreview: flag === "--linux-preview", coreVersion: coreVersion ?? version });
  process.stdout.write("Unsigned capability candidates prepared; nothing published.\n");
}
