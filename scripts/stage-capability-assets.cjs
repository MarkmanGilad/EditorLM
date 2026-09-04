// Prepare immutable Docker assets from signed releases; never copy private keys.
const fs = require("node:fs/promises");
const path = require("node:path");
const { verifyCapabilityRelease } = require("../out/src/capabilities/signatures.js");
const { preparePublication } = require("./prepare-capability-publication.cjs");

async function stageAssets(inputPath, trustPath, outputPath) {
  const entries = JSON.parse(await fs.readFile(inputPath, "utf8"));
  const trust = JSON.parse(await fs.readFile(trustPath, "utf8"));
  if (trust.schemaVersion !== 1 || !Array.isArray(trust.keys) || !trust.keys.length ||
      new Set(trust.keys.map(key => key.id)).size !== trust.keys.length) throw Error("publication_trust_invalid");
  const keys = new Map(trust.keys.map(key => [key.id, key.publicKey]));
  const inputs = await Promise.all(entries.map(async entry => ({
    envelope: JSON.parse(await fs.readFile(path.resolve(path.dirname(inputPath), entry.envelopePath), "utf8")),
    assetDirectory: path.resolve(path.dirname(inputPath), entry.assetDirectory),
  })));
  await preparePublication(inputs, keys); // Verify signatures and all source bytes first.
  const output = path.resolve(outputPath);
  await fs.mkdir(output); // Exclusive new directory, never overwrite an existing release set.
  for (const input of inputs) {
    const release = verifyCapabilityRelease(input.envelope, keys);
    const destination = path.join(output, release.id, release.version);
    await fs.mkdir(destination, { recursive: true });
    for (const asset of release.assets) {
      const target = path.join(destination, asset.path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(path.join(input.assetDirectory, asset.path), target, require("node:fs").constants.COPYFILE_EXCL);
    }
    await fs.writeFile(path.join(destination, "envelope.json"), JSON.stringify(input.envelope, null, 2) + "\n", { flag: "wx" });
  }
  // Recheck copied bytes too, detecting source changes during staging.
  await preparePublication(inputs.map(input => {
    const release = verifyCapabilityRelease(input.envelope, keys);
    return { ...input, assetDirectory: path.join(output, release.id, release.version) };
  }), keys);
}

module.exports = { stageAssets };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 3) throw Error("Usage: node scripts/stage-capability-assets.cjs INPUTS_JSON TRUST_JSON NEW_OUTPUT_DIRECTORY");
  stageAssets(...args).then(() => console.log("Signed release assets staged and verified; nothing deployed."))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
