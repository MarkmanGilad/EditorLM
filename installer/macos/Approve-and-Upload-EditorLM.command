#!/bin/bash
# Personal launcher: existing Apple identities; the approved PKG and verification receipt are uploaded.
# GitHub login: https://cli.github.com/manual/gh_auth_login
set -euo pipefail
stage=""
finish() {
  result=$?
  trap - EXIT
  [[ -z "$stage" ]] || rm -rf -- "$stage"
  if [[ "$result" -ne 0 ]]; then
    printf '\nProcess did not finish. See the error above. Any completed PKG remains in Downloads.\nRun again with the same version to retry.\n'
  fi
  if [[ -t 0 ]]; then
    printf '\nPress Enter to close... '
    read -r ignored || true
  fi
  exit "$result"
}
trap finish EXIT
fail() { printf '\n%s\n' "$1" >&2; exit 1; }
[[ "$(uname -s)" == Darwin ]] || fail 'Run this script on your signing Mac.'
printf 'EditorLM - Apple approval and automatic GitHub upload\n\nVersion (for example 2.6.43): '
read -r version || fail 'No version was entered.'
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Enter only the version number, for example 2.6.43.'
repo='MarkmanGilad/EditorLM-Downloads'
tag="v$version"
bundle="$HOME/Downloads/EditorLM-Setup-${version}-macOS.zip"
output="$HOME/Downloads/EditorLM-${version}-signed"
pkg="$output/EditorLM-Setup-${version}.pkg"
receipt="$output/EditorLM-Setup-${version}.verification.json"
[[ -f "$bundle" ]] || fail "Download this ZIP into Downloads first: $bundle"
for tool in python3 ditto xcrun swift codesign pkgbuild productbuild pkgutil spctl curl shasum; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required Mac tool is missing: $tool"
done
xcrun --find notarytool >/dev/null 2>&1 || fail 'Apple notarytool is unavailable. Check your Command Line Tools installation.'
stage="$(mktemp -d "${TMPDIR:-/tmp}/editorlm-approve.XXXXXX")"
if command -v gh >/dev/null 2>&1; then
  gh_bin="$(command -v gh)"
else
  # Official portable CLI, pinned and hash-verified; no Homebrew or system install.
  case "$(uname -m)" in
    arm64) gh_arch=arm64; gh_sha=da922c20d1792e5b2cbf375593d7a658acf034c12c84e007e71c76ef959c337e ;;
    x86_64) gh_arch=amd64; gh_sha=b245f24eb2bf5f75b426b4c26da3651a107f8d5b6f4fddfbfccc5679041378b3 ;;
    *) fail 'Unsupported Mac architecture.' ;;
  esac
  printf '\nDownloading the official portable GitHub CLI...\n'
  curl --fail --location --retry 3 --connect-timeout 20 \
    "https://github.com/cli/cli/releases/download/v2.102.0/gh_2.102.0_macOS_${gh_arch}.zip" \
    --output "$stage/github-cli.zip"
  actual_sha="$(shasum -a 256 "$stage/github-cli.zip")"
  [[ "${actual_sha%% *}" == "$gh_sha" ]] || fail 'GitHub CLI checksum mismatch; download will not be executed.'
  ditto -x -k "$stage/github-cli.zip" "$stage/github-cli"
  gh_bin="$(find "$stage/github-cli" -type f -path '*/bin/gh' -print -quit)"
  [[ -n "$gh_bin" ]] || fail 'GitHub CLI executable is missing from its official archive.'
  chmod u+x "$gh_bin"
fi
if ! "$gh_bin" auth status --hostname github.com >/dev/null 2>&1; then
  printf '\nFirst use: sign in to GitHub as an account with write access to EditorLM-Downloads.\nFollow the code and browser instructions below.\n'
  "$gh_bin" auth login --hostname github.com --web --git-protocol https
fi
export PATH="$(dirname -- "$gh_bin"):$PATH"
# The paired ZIP/Windows release must already exist; do not invent a new release.
"$gh_bin" api "repos/$repo/releases/tags/$tag" > "$stage/release.json"
python3 - "$stage/release.json" "$bundle" <<'PY'
import hashlib, json, pathlib, sys
metadata = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
bundle = pathlib.Path(sys.argv[2])
assets = [a for a in metadata['assets'] if a['name'] == bundle.name]
if metadata.get('draft') or len(assets) != 1:
    raise SystemExit('The versioned macOS ZIP must already be published in the matched release.')
with bundle.open('rb') as stream:
    digest = 'sha256:' + hashlib.file_digest(stream, 'sha256').hexdigest()
if assets[0].get('digest') != digest or assets[0]['size'] != bundle.stat().st_size:
    raise SystemExit('Local ZIP does not match the published ZIP. Download it again before signing.')
print('ZIP matches the published release.', flush=True)
PY
if [[ ! -e "$pkg" ]]; then
  ditto -x -k "$bundle" "$stage/bundle"
  approver="$stage/bundle/EditorLM-Setup-${version}-macOS/native/approve-macos-installer.py"
  [[ -f "$approver" ]] || fail 'Expected Apple approval script is missing from the ZIP.'
  printf '\nBuilding, signing and requesting Apple approval. Keep this window open.\n'
  python3 "$approver" --bundle "$bundle" --output-dir "$output" \
    --signer 'Gilad Markman (3N5S2U6L22)' --keychain-profile editorlm-notary
else
  printf '\nReusing the existing PKG after verification; it will not be overwritten.\n'
fi
python3 - "$receipt" "$pkg" "$version" "$bundle" <<'PY'
import hashlib, json, pathlib, sys, zipfile
receipt_path, pkg = map(pathlib.Path, sys.argv[1:3])
r = json.loads(receipt_path.read_text(encoding='utf-8'))
with pkg.open('rb') as stream:
    digest = hashlib.file_digest(stream, 'sha256').hexdigest()
with zipfile.ZipFile(sys.argv[4]) as archive:
    expected_vsix = f"EditorLM-Setup-{sys.argv[3]}-macOS/editorlm-{sys.argv[3]}.vsix"
    vsix = [n for n in archive.namelist() if n == expected_vsix]
    if len(vsix) != 1:
        raise SystemExit('Expected exactly one shared VSIX in the published ZIP.')
    shared_digest = hashlib.sha256(archive.read(vsix[0])).hexdigest()
if (r.get('schemaVersion') != 1 or r.get('version') != sys.argv[3]
        or r.get('signed') is not True or r.get('notarized') is not True
        or r.get('packageSha256') != digest or r.get('sharedVsixSha256') != shared_digest):
    raise SystemExit('Existing PKG/approval receipt does not match this release. Nothing will be uploaded.')
print('PKG and Apple approval receipt match this release.', flush=True)
PY
signature="$(pkgutil --check-signature "$pkg")"
printf '%s\n' "$signature"
[[ "$signature" == *'Developer ID Installer: Gilad Markman (3N5S2U6L22)'* ]] || fail 'Unexpected installer signing identity.'
xcrun stapler validate "$pkg"
spctl --assess --type install --verbose "$pkg"
# Upload only the two approved release artifacts, not unrelated folder contents.
for artifact in "$pkg" "$receipt"; do
  "$gh_bin" api "repos/$repo/releases/tags/$tag" > "$stage/release.json"
  asset_state="$(python3 - "$stage/release.json" "$artifact" <<'PYCHECK'
import hashlib, json, pathlib, sys
metadata = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
artifact = pathlib.Path(sys.argv[2])
assets = [a for a in metadata['assets'] if a['name'] == artifact.name]
if metadata.get('draft'):
    raise SystemExit('The matched release must be published first.')
if not assets:
    print('missing')
else:
    digest = 'sha256:' + hashlib.sha256(artifact.read_bytes()).hexdigest()
    if len(assets) != 1 or assets[0].get('digest') != digest or assets[0]['size'] != artifact.stat().st_size:
        raise SystemExit('GitHub contains a different artifact: ' + artifact.name + '. It will not be replaced.')
    print('matching')
PYCHECK
)"
  if [[ "$asset_state" == missing ]]; then
    printf '\nUploading %s...\n' "$(basename -- "$artifact")"
    "$gh_bin" release upload "$tag" "$artifact" --repo "$repo"
  else
    printf '\nAlready uploaded: %s\n' "$(basename -- "$artifact")"
  fi
  "$gh_bin" api "repos/$repo/releases/tags/$tag" > "$stage/uploaded.json"
  python3 - "$stage/uploaded.json" "$artifact" <<'PYVERIFY'
import hashlib, json, pathlib, sys
metadata = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'))
artifact = pathlib.Path(sys.argv[2])
assets = [a for a in metadata['assets'] if a['name'] == artifact.name]
digest = 'sha256:' + hashlib.sha256(artifact.read_bytes()).hexdigest()
if len(assets) != 1 or assets[0].get('digest') != digest or assets[0]['size'] != artifact.stat().st_size:
    raise SystemExit('Upload verification failed: ' + artifact.name + '. Run again to resume safely.')
print('Verified: ' + assets[0]['browser_download_url'])
PYVERIFY
done
printf '\nSUCCESS - Apple-approved PKG and verification receipt uploaded and verified!\n'
printf 'Output folder: %s\n' "$output"
printf 'Native installation testing and website promotion remain separate.\n'
open -R "$pkg" || true
