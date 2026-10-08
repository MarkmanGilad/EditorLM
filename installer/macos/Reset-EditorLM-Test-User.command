#!/bin/bash
# Owner-operated clean-install preparation. Never invoked by the installer.
# Compatible with the macOS system Bash; no Python, Node or Homebrew required.
set -euo pipefail

TARGET_USER="gilad"
TARGET_HOME="/Users/gilad"
SHARED_PYTHON="/Library/Frameworks/Python.framework/Versions/3.12"
REMOVE_PYTHON=0
TARGETS=()
KINDS=()
RECEIPTS=()
WARNINGS=0

die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
warn() { printf '\nWARNING: %s\n' "$*" >&2; WARNINGS=$((WARNINGS + 1)); }
exists() { [[ -e "$1" || -L "$1" ]]; }

add_target() {
  TARGETS+=("$1")
  KINDS+=("$2")
}

build_user_plan() {
  local relative
  # Whole VS Code / agent profiles are intentional: this is the dedicated test user.
  # Never include Documents, Desktop, Downloads, cloud folders, or project roots.
  for relative in \
    "Applications/Visual Studio Code.app" "Applications/EditorLM Setup.app" \
    "Library/Application Support/EditorLM" "Library/Logs/EditorLM" "Library/Caches/pip" \
    "Library/Application Support/Code" ".vscode" ".codex" ".claude" ".claude.json" ".claude.json.backup" \
    "Library/Caches/com.microsoft.VSCode" "Library/Caches/com.microsoft.VSCode.ShipIt" \
    "Library/Preferences/com.microsoft.VSCode.plist" \
    "Library/Saved Application State/com.microsoft.VSCode.savedState" \
    "Library/HTTPStorages/com.microsoft.VSCode" "Library/WebKit/com.microsoft.VSCode" \
    "Library/Application Support/LibreOffice" "Library/Preferences/org.libreoffice.script.plist" \
    "Library/Saved Application State/org.libreoffice.script.savedState" \
    "Library/Caches/com.editorlm.setup" "Library/Preferences/com.editorlm.setup.plist" \
    "Library/Saved Application State/com.editorlm.setup.savedState"; do
    add_target "$TARGET_HOME/$relative" user
  done
}

# All ancestors, including the leaf, must be literal directories/files. Removing
# an app through a redirected parent could otherwise erase another user's data.
assert_no_symlink() {
  local current="$1"
  while [[ "$current" != / ]]; do
    [[ ! -L "$current" ]] || die "Symbolic link requires manual inspection: $current"
    current="${current%/*}"
    [[ -n "$current" ]] || current=/
  done
}

assert_planned_target() {
  local target="$1" kind="$2" found=0 index=0
  [[ "$target" == /* && "$target" != / && "$target" != "$TARGET_HOME" ]] || die "Unsafe target: $target"
  case "$target" in *'/../'*|*'/./'*|*'//'*|*/..|*/.) die "Nonliteral target: $target" ;; esac
  for ((index=0; index<${#TARGETS[@]}; index++)); do
    if [[ "${TARGETS[$index]}" == "$target" && "${KINDS[$index]}" == "$kind" ]]; then found=1; break; fi
  done
  [[ "$found" == 1 ]] || die "Target is not in the reviewed plan: $target"
  case "$kind" in
    user) [[ "$target" == "$TARGET_HOME/"* ]] || die "Outside the test user's home: $target" ;;
    shared) case "$target" in
      "/Applications/Visual Studio Code.app"|"/Applications/EditorLM Setup.app"|"/Applications/LibreOffice.app"|"/Applications/Python 3.12"|"$SHARED_PYTHON"|"/private/etc/paths.d/python3.12") ;;
      *) die "Unapproved shared path: $target" ;; esac ;;
    link) [[ -L "$target" ]] || die "Expected a symbolic link: $target"
      case "$target" in
        /usr/local/bin/code) case "$(/usr/bin/readlink "$target")" in
          "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"|"$TARGET_HOME/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code") ;;
          *) die "VS Code link changed: $target" ;; esac ;;
        /usr/local/bin/*) [[ "$(/usr/bin/readlink "$target")" == "$SHARED_PYTHON/bin/"* ]] || die "Python link changed: $target" ;;
        /Library/Frameworks/Python.framework/Versions/Current)
          [[ "$(/usr/bin/readlink "$target")" == 3.12 || "$(/usr/bin/readlink "$target")" == "$SHARED_PYTHON" ]] || die "Python Current link changed" ;;
        *) die "Unapproved symbolic link: $target" ;; esac
      assert_no_symlink "${target%/*}"
      return ;;
    *) die "Unknown target kind" ;;
  esac
  assert_no_symlink "$target"
}

check_bundle() {
  local app="$1" expected="$2" actual
  exists "$app" || return 0
  assert_no_symlink "$app"
  actual="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist" 2>/dev/null)" || die "Cannot identify application: $app"
  [[ "$actual" == "$expected" ]] || die "Unexpected application identity at $app: $actual"
}

assert_shared_python_version() {
  local version="$1"
  # The official framework plist includes PSF copyright text in this field.
  # Accept only that known suffix, never arbitrary text or a version prefix.
  local copyright_pattern='^3\.12\.10, \(c\) [0-9]{4}-[0-9]{4} Python Software Foundation\.$'
  [[ "$version" == 3.12.10 || "$version" =~ $copyright_pattern ]] || die "Shared Python is $version, not EditorLM's 3.12.10. It requires separate inspection."
}

build_shared_plan() {
  local candidate target version receipt
  check_bundle "/Applications/Visual Studio Code.app" "com.microsoft.VSCode"
  check_bundle "/Applications/EditorLM Setup.app" "com.editorlm.setup"
  check_bundle "/Applications/LibreOffice.app" "org.libreoffice.script"
  add_target "/Applications/Visual Studio Code.app" shared
  add_target "/Applications/EditorLM Setup.app" shared
  add_target "/Applications/LibreOffice.app" shared
  candidate="/usr/local/bin/code"
  if [[ -L "$candidate" ]]; then
    case "$(/usr/bin/readlink "$candidate")" in
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"|"$TARGET_HOME/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code") add_target "$candidate" link ;;
    esac
  fi
  if exists "$SHARED_PYTHON"; then
    assert_no_symlink "$SHARED_PYTHON"
    version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$SHARED_PYTHON/Resources/Info.plist" 2>/dev/null)" || die 'Cannot identify shared Python 3.12'
    assert_shared_python_version "$version"
    REMOVE_PYTHON=1
    # Links are removed BEFORE their targets, and only if bound to this version.
    for candidate in /usr/local/bin/*; do
      [[ -L "$candidate" ]] || continue
      target="$(/usr/bin/readlink "$candidate")"
      case "$target" in "$SHARED_PYTHON/bin/"*) add_target "$candidate" link ;; esac
    done
    candidate="/Library/Frameworks/Python.framework/Versions/Current"
    if [[ -L "$candidate" ]]; then
      target="$(/usr/bin/readlink "$candidate")"
      if [[ "$target" == 3.12 || "$target" == "$SHARED_PYTHON" ]]; then add_target "$candidate" link; fi
    fi
    candidate="/private/etc/paths.d/python3.12"
    if exists "$candidate"; then
      assert_no_symlink "$candidate"
      [[ "$(/bin/cat "$candidate")" == "$SHARED_PYTHON/bin" ]] || die "Unexpected contents: $candidate"
      add_target "$candidate" shared
    fi
    add_target "/Applications/Python 3.12" shared
    add_target "$SHARED_PYTHON" shared
  fi
  while IFS= read -r receipt; do
    case "$receipt" in
      com.editorlm.setup) RECEIPTS+=("$receipt") ;;
      org.python.Python.*-3.12) if [[ "$REMOVE_PYTHON" == 1 ]]; then RECEIPTS+=("$receipt"); fi ;;
    esac
  done < <(/usr/sbin/pkgutil --pkgs)
}

remove_target() {
  local target="$1" kind="$2"
  exists "$target" || return 0
  assert_planned_target "$target" "$kind"
  printf 'Removing: %s\n' "$target"
  case "$kind" in
    user) /bin/rm -rf -- "$target" ;;
    shared) /usr/bin/sudo /bin/rm -rf -- "$target" ;;
    link) /usr/bin/sudo /bin/rm -f -- "$target" ;;
  esac
  ! exists "$target" || die "Removal did not complete: $target"
}

main() {
  local mode="${1:---apply}" expected_home current_user confirmation index receipt app python_alt
  [[ $# -le 1 ]] || die 'Use --apply (default, asks for confirmation) or --preview.'
  case "$mode" in --preview|--apply) ;; *) die 'Use --apply (default, asks for confirmation) or --preview.' ;; esac
  [[ "$(/usr/bin/uname -s)" == Darwin ]] || die 'This script runs only on macOS.'
  [[ "$EUID" -ne 0 ]] || die 'Sign in as gilad and run without sudo. Only shared removals request sudo.'
  current_user="$(/usr/bin/id -un)"
  [[ "$current_user" == "$TARGET_USER" ]] || die "Run inside the gilad account, not $current_user."
  expected_home="$(/usr/bin/dscl . -read "/Users/$TARGET_USER" NFSHomeDirectory | /usr/bin/sed 's/^NFSHomeDirectory: //')"
  [[ "$expected_home" == "$TARGET_HOME" && "$HOME" == "$TARGET_HOME" ]] || die 'Unexpected home directory; no files were changed.'
  assert_no_symlink "$TARGET_HOME"
  if [[ -d "$TARGET_HOME/.codex/worktrees" ]] && [[ -n "$(/bin/ls -A "$TARGET_HOME/.codex/worktrees")" ]]; then
    die 'Codex worktrees may contain project files. Preserve/archive those projects before resetting this user.'
  fi
  [[ -z "${CODEX_HOME:-}" || "$CODEX_HOME" == "$TARGET_HOME/.codex" ]] || die 'Custom CODEX_HOME requires separate inspection.'
  [[ -z "${CLAUDE_CONFIG_DIR:-}" || "$CLAUDE_CONFIG_DIR" == "$TARGET_HOME/.claude" ]] || die 'Custom CLAUDE_CONFIG_DIR requires separate inspection.'
  [[ -z "${VSCODE_EXTENSIONS:-}" || "$VSCODE_EXTENSIONS" == "$TARGET_HOME/.vscode/extensions" ]] || die 'Custom VSCODE_EXTENSIONS requires separate inspection.'
  build_user_plan
  check_bundle "$TARGET_HOME/Applications/Visual Studio Code.app" "com.microsoft.VSCode"
  check_bundle "$TARGET_HOME/Applications/EditorLM Setup.app" "com.editorlm.setup"
  build_shared_plan
  printf '\nEditorLM clean-install reset for %s\n\n' "$TARGET_HOME"
  printf 'After confirmation, PERMANENTLY removes the following existing paths,\nincluding all VS Code profiles/extensions and Codex/Claude histories\nand settings for gilad. Nothing has been removed yet:\n'
  for ((index=0; index<${#TARGETS[@]}; index++)); do
    assert_planned_target "${TARGETS[$index]}" "${KINDS[$index]}"
    if exists "${TARGETS[$index]}"; then printf '  [%s] %s\n' "${KINDS[$index]}" "${TARGETS[$index]}"; fi
  done
  if [[ ${#RECEIPTS[@]} -gt 0 ]]; then printf '\nPackage receipts to forget:\n'; printf '  %s\n' "${RECEIPTS[@]}"; fi
  printf '\nShared applications may also have been used or installed by other users.\nReview the paths: historical ownership cannot be proven by this script.\n'
  printf 'Preserves project documents, Downloads, browsers/cookies, Keychains,\nApple signing certificates, SSH keys, Xcode, Homebrew and other Python versions.\n'
  printf 'Attempts to reset macOS permissions only for VS Code and EditorLM Setup.\nThis is installation cleanup, not an OS/account/cloud factory reset.\n'
  for python_alt in /opt/homebrew/bin/python3.12 /usr/local/bin/python3.12; do
    if [[ -x "$python_alt" ]] && [[ ! -L "$python_alt" || "$(/usr/bin/readlink "$python_alt")" != "$SHARED_PYTHON/bin/"* ]]; then
      warn "Preserved alternative Python: $python_alt. Setup may reuse it; this is not a Python-free machine."
    fi
  done
  if [[ "$mode" == --preview ]]; then
    printf '\nPREVIEW ONLY. No changes made.\nTo execute, run:\n  /bin/bash %q --apply\n' "$0"
    return
  fi
  [[ -t 0 ]] || die '--apply requires an interactive Terminal.'
  printf '\nClose VS Code, Codex/Claude, LibreOffice and EditorLM Setup in ALL accounts.\n'
  if /usr/bin/pgrep -f 'Visual Studio Code[.]app/|LibreOffice[.]app/|EditorLM Setup[.]app/|Python[.]framework/Versions/3[.]12/' >/dev/null; then
    die 'An affected application or Python process is running. Close it and run again; nothing is forcibly terminated.'
  fi
  if /usr/bin/pgrep -u "$(/usr/bin/id -u)" -x 'Codex|codex|claude' >/dev/null; then
    die 'Close Codex and Claude in gilad before removing their local profiles.'
  fi
  printf 'To permanently delete the listed user data, type RESET gilad: '
  IFS= read -r confirmation
  [[ "$confirmation" == 'RESET gilad' ]] || die 'Cancelled.'
  printf 'To remove the listed SHARED applications for all users, type REMOVE SHARED: '
  IFS= read -r confirmation
  [[ "$confirmation" == 'REMOVE SHARED' ]] || die 'Cancelled.'
  /usr/bin/sudo -v || die 'Administrator authorization failed; no files were removed.'
  for app in com.microsoft.VSCode com.editorlm.setup; do
    /usr/bin/tccutil reset All "$app" || warn "macOS permission reset was unavailable for $app. Check System Settings manually."
  done
  for ((index=0; index<${#TARGETS[@]}; index++)); do remove_target "${TARGETS[$index]}" "${KINDS[$index]}"; done
  if [[ ${#RECEIPTS[@]} -gt 0 ]]; then
    for receipt in "${RECEIPTS[@]}"; do /usr/bin/sudo /usr/sbin/pkgutil --forget "$receipt" || die "Could not forget $receipt"; done
  fi
  printf '\nListed installation files removed. Warnings: %s.\n' "$WARNINGS"
  printf 'Restart this Mac, sign in as gilad, then run the signed EditorLM PKG.\nUse a new empty test-project folder; existing project folders were preserved.\nBrowser sign-in, Keychain items and the EditorLM cloud account were not reset.\n'
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
