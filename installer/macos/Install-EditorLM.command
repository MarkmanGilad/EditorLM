#!/bin/bash

set -euo pipefail

EDITORLM_VERSION="__EDITORLM_VERSION__"
EDITORLM_PROFILE="EditorLM"
PYTHON_VERSION="3.12.10"
PYTHON_PACKAGE_URL="https://www.python.org/ftp/python/3.12.10/python-3.12.10-macos11.pkg"
LIBREOFFICE_VERSION="26.8.0"
LIBREOFFICE_APP="/Applications/LibreOffice.app"
PANDOC_VERSION="3.10.2"
PANDOC_RUNTIME_ROOT="$HOME/Library/Application Support/EditorLM/runtime/pandoc-$PANDOC_VERSION"
PANDOC_EXECUTABLE="$PANDOC_RUNTIME_ROOT/bin/pandoc"
VSCODE_DOWNLOAD_URL="https://update.code.visualstudio.com/latest/darwin-universal/stable"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SUPPORT_ROOT="$HOME/Library/Application Support/EditorLM"
RUNTIME_ROOT="$APP_SUPPORT_ROOT/runtime/python-$PYTHON_VERSION"
RUNTIME_PYTHON="$RUNTIME_ROOT/bin/python3"
CONSENT_PATH="$APP_SUPPORT_ROOT/state/usage-consent.json"
WELCOME_PATH="$APP_SUPPORT_ROOT/WELCOME.md"
LOG_ROOT="$HOME/Library/Logs/EditorLM"
LOG_PATH="$LOG_ROOT/install-$EDITORLM_VERSION.log"
TEMP_ROOT=""
INSTALL_SUCCEEDED=0
LIBREOFFICE_WARNING_PATH="$APP_SUPPORT_ROOT/state/libreoffice-unavailable.txt"
WINDOW_OPENED=0
CURRENT_STEP="Preparing your EditorLM workspace"
VSCODE_APP=""
CODE_COMMAND=""
ACTIVATION_RECEIPT_PATH=""
ACTIVATION_REQUEST_PATH="${TMPDIR:-/tmp}"
ACTIVATION_REQUEST_PATH="${ACTIVATION_REQUEST_PATH%/}/EditorLM-extension-activation-request.json"
ACTIVATION_NONCE=""

mkdir -p "$LOG_ROOT"
exec > >(tee -a "$LOG_PATH") 2>&1

cleanup() {
  local expected_temp_root="${TMPDIR:-/tmp}"
  expected_temp_root="${expected_temp_root%/}"
  if [[ -n "$ACTIVATION_RECEIPT_PATH" && "$(basename "$ACTIVATION_RECEIPT_PATH")" == EditorLM-extension-activation-*.json ]]; then
    rm -f "$ACTIVATION_RECEIPT_PATH"
  fi
  if [[ "$(basename "$ACTIVATION_REQUEST_PATH")" == "EditorLM-extension-activation-request.json" ]]; then
    rm -f "$ACTIVATION_REQUEST_PATH"
  fi
  if [[ -n "$TEMP_ROOT" && "$(dirname "$TEMP_ROOT")" == "$expected_temp_root" && "$(basename "$TEMP_ROOT")" == editorlm-* ]]; then
    rm -rf "$TEMP_ROOT"
  fi
}

finish() {
  local status=$?
  if [[ $status -ne 0 ]] && declare -F set_welcome_failure >/dev/null; then
    set_welcome_failure "$CURRENT_STEP" "See the installation log for technical details: $LOG_PATH"
    if [[ $WINDOW_OPENED -eq 0 && -n "$VSCODE_APP" && -d "$VSCODE_APP" ]]; then
      /usr/bin/open -na "$VSCODE_APP" --args --profile "$EDITORLM_PROFILE" --skip-welcome --skip-release-notes --new-window "$WELCOME_PATH" >/dev/null 2>&1 || true
    fi
  fi
  cleanup
  trap - EXIT
  if [[ $status -ne 0 ]]; then
    /usr/bin/osascript -e "display alert \"EditorLM installation did not complete\" message \"See the log at: $LOG_PATH\" as critical" >/dev/null 2>&1 || true
  elif [[ $INSTALL_SUCCEEDED -eq 1 ]]; then
    /usr/bin/osascript -e 'display notification "EditorLM is ready in the EditorLM VS Code profile." with title "EditorLM"' >/dev/null 2>&1 || true
  fi
  exit "$status"
}
trap finish EXIT

if [[ "$EUID" -eq 0 ]]; then
  echo "Run EditorLM Setup as your normal Mac user, not as root."
  exit 1
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This installer runs only on macOS."
  exit 1
fi

if [[ ! -f "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix" || ! -f "$SCRIPT_DIR/python-requirements-runtime.txt" ]]; then
  echo "Keep all EditorLM installer files together in the extracted folder."
  exit 1
fi

echo "EDITORLM_WAITING:Approve the usage conditions in the EditorLM dialog."
consent_result="$(/usr/bin/osascript -l JavaScript "$SCRIPT_DIR/EditorLM-Consent.js" 2>/dev/null || true)"
if [[ "$consent_result" != "accepted" ]]; then
  echo "Installation cancelled because both usage conditions were not accepted."
  exit 1
fi

echo "EDITORLM_WAITING:"

mkdir -p "$(dirname "$CONSENT_PATH")"
/usr/bin/printf '%s\n' \
  '{' \
  '  "schemaVersion": 3,' \
  '  "localToolsAccepted": true,' \
  '  "editorLmTokenCostsAccepted": true,' \
  '  "hosts": {}' \
  '}' > "$CONSENT_PATH"

TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/editorlm-XXXXXX")"

run_as_administrator() {
  echo "EDITORLM_WAITING:Approve the macOS administrator request to continue."
  /usr/bin/osascript "$SCRIPT_DIR/EditorLM-Admin.applescript" "$@"
  echo "EDITORLM_WAITING:"
}

find_python_312() {
  local candidate version
  for candidate in \
    "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12" \
    "/opt/homebrew/bin/python3.12" \
    "/usr/local/bin/python3.12"; do
    if [[ -x "$candidate" ]]; then
      version="$("$candidate" -c 'import sys; print(".".join(map(str, sys.version_info[:2])))')"
      if [[ "$version" == "3.12" ]]; then
        printf '%s\n' "$candidate"
        return 0
      fi
    fi
  done
  return 1
}

set_welcome_content() {
  local active_stage="$1" index
  local steps=(
    "Preparing your EditorLM workspace"
    "Preparing local processing tools"
    "Installing supporting extensions"
    "Installing EditorLM"
    "Opening EditorLM"
  )
  mkdir -p "$(dirname "$WELCOME_PATH")"
  {
    echo "# Setting up EditorLM"
    echo
    if (( active_stage >= ${#steps[@]} )); then
      echo "EditorLM is ready for setup. Choose at least one agent in EditorLM, then sign in using that agent's own panel."
    else
      echo "# ACTION REQUIRED: APPROVE RESTRICTED MODE"
      echo
      echo "> If VS Code shows **Restricted Mode**, click **Restricted Mode** in the status bar, choose **Trust** for this window/workspace, and confirm."
      echo "> **SETUP WILL NOT CONTINUE UNTIL YOU APPROVE TRUST.**"
    fi
    echo
    for index in "${!steps[@]}"; do
      if (( index < active_stage )); then
        echo "- [x] ${steps[$index]}"
      elif (( index == active_stage )); then
        echo "- [ ] ${steps[$index]} (in progress...)"
      else
        echo "- [ ] ${steps[$index]}"
      fi
    done
  } > "$WELCOME_PATH"
}

set_welcome_failure() {
  local failed_step="$1" error_message="$2"
  mkdir -p "$(dirname "$WELCOME_PATH")"
  /usr/bin/printf '%s\n' \
    '# EditorLM setup did not finish' \
    '' \
    "Setup stopped during: **$failed_step**" \
    '' \
    "$error_message" \
    '' \
    'You can close this window and run the installer again.' > "$WELCOME_PATH"
}

install_python_runtime() {
  local bootstrap_python python_package signature
  bootstrap_python="$(find_python_312 || true)"
  if [[ -z "$bootstrap_python" ]]; then
    echo "Downloading the official Python $PYTHON_VERSION universal installer..."
    python_package="$TEMP_ROOT/python-$PYTHON_VERSION.pkg"
    /usr/bin/curl --fail --location --retry 3 "$PYTHON_PACKAGE_URL" --output "$python_package"
    signature="$(/usr/sbin/pkgutil --check-signature "$python_package" 2>&1)"
    printf '%s\n' "$signature"
    if [[ "$signature" != *"BMM5U3QVKW"* ]]; then
      echo "The downloaded Python package was not signed by the Python Software Foundation."
      exit 1
    fi
    /usr/bin/osascript -e 'display dialog "EditorLM needs the official Python runtime. macOS will now request an administrator password to install it." buttons {"Continue"} default button "Continue" with title "EditorLM"' >/dev/null
    run_as_administrator /usr/sbin/installer -pkg "$python_package" -target /
    bootstrap_python="$(find_python_312 || true)"
  fi

  if [[ -z "$bootstrap_python" ]]; then
    echo "Python $PYTHON_VERSION was installed but could not be located."
    exit 1
  fi

  if [[ ! -x "$RUNTIME_PYTHON" ]]; then
    echo "Creating EditorLM's isolated Python environment..."
    mkdir -p "$(dirname "$RUNTIME_ROOT")"
    "$bootstrap_python" -m venv --copies "$RUNTIME_ROOT"
  fi

  # python.org's macOS package does not initialize its OpenSSL CA store.
  # Use pip's bundled CA certificates for this installer and its children only;
  # keep HTTPS verification enabled and preserve an explicitly supplied CA file.
  if [[ -z "${SSL_CERT_FILE:-}" ]]; then
    SSL_CERT_FILE="$("$RUNTIME_PYTHON" -c 'from pip._vendor import certifi; print(certifi.where())')"
    export SSL_CERT_FILE
  fi
  "$RUNTIME_PYTHON" -c 'import os, ssl; context = ssl.create_default_context(cafile=os.environ["SSL_CERT_FILE"]); assert context.get_ca_certs(), "No trusted CA certificates available"'

  echo "Installing EditorLM's pinned local extraction libraries..."
  "$RUNTIME_PYTHON" -m pip install --disable-pip-version-check --no-warn-script-location --requirement "$SCRIPT_DIR/python-requirements-runtime.txt"
  "$RUNTIME_PYTHON" -c "import bs4, openpyxl, pypdf, pypdfium2, docx, pptx, xlrd; from PIL import Image; print('EditorLM private Python runtime verified.')"
}

install_libreoffice_renderer() (
  set -e
  local mount_root=""
  trap 'if [[ -n "$mount_root" && -d "$mount_root" ]]; then /usr/bin/hdiutil detach "$mount_root" >/dev/null 2>&1 || true; fi' EXIT
  local architecture download_url expected_hash disk_image mount_root source_app actual_hash
  if [[ -x "$LIBREOFFICE_APP/Contents/MacOS/soffice" ]]; then
    echo "EditorLM PDF renderer verified."
    return 0
  fi
  architecture="$(/usr/bin/uname -m)"
  if [[ "$architecture" == "arm64" ]]; then
    download_url="https://downloadarchive.documentfoundation.org/libreoffice/stable/$LIBREOFFICE_VERSION/mac/aarch64/LibreOffice_${LIBREOFFICE_VERSION}_MacOS_aarch64.dmg"
    expected_hash="8858D8058DA4F862F47559486814E65EFC27294DA67C5E4BB56B006B1EE59F89"
  else
    download_url="https://downloadarchive.documentfoundation.org/libreoffice/stable/$LIBREOFFICE_VERSION/mac/x86_64/LibreOffice_${LIBREOFFICE_VERSION}_MacOS_x86-64.dmg"
    expected_hash="2DCBCE4894E01BC1ECD594658E2CBDA70FF7BFCD0B310F35D38887797172D09E"
  fi
  disk_image="$TEMP_ROOT/libreoffice-$LIBREOFFICE_VERSION.dmg"
  mount_root="$TEMP_ROOT/libreoffice-mount"
  local bundled_image
  if [[ "$architecture" == "arm64" ]]; then bundled_image="$SCRIPT_DIR/third-party/mac-arm64.dmg"; else bundled_image="$SCRIPT_DIR/third-party/mac-x64.dmg"; fi
  if [[ -f "$bundled_image" ]]; then
    disk_image="$bundled_image"
    echo "Preparing bundled LibreOffice for PDF finalization..."
  else
    echo "Downloading LibreOffice for EditorLM PDF finalization..."
    /usr/bin/curl --fail --location --connect-timeout 20 --max-time 180 --retry 1 "$download_url" --output "$disk_image"
  fi
  actual_hash="$(/usr/bin/shasum -a 256 "$disk_image" | /usr/bin/awk '{print toupper($1)}')"
  if [[ "$actual_hash" != "$expected_hash" ]]; then
    echo "The LibreOffice download failed its integrity check."
    exit 1
  fi
  mkdir -p "$mount_root"
  /usr/bin/hdiutil attach "$disk_image" -nobrowse -readonly -mountpoint "$mount_root"
  source_app="$mount_root/LibreOffice.app"
  if [[ ! -d "$source_app" ]]; then
    echo "The LibreOffice disk image did not contain LibreOffice.app."
    exit 1
  fi
  /usr/bin/codesign --verify --deep --strict "$source_app"
  /usr/bin/osascript -e 'display dialog "EditorLM needs LibreOffice to create PDF deliverables. macOS will now request an administrator password." buttons {"Continue"} default button "Continue" with title "EditorLM"' >/dev/null
  run_as_administrator /usr/bin/ditto "$source_app" "$LIBREOFFICE_APP"
  /usr/bin/hdiutil detach "$mount_root"
  if [[ ! -x "$LIBREOFFICE_APP/Contents/MacOS/soffice" ]]; then
    echo "LibreOffice installation did not provide the required soffice PDF renderer."
    exit 1
  fi
  echo "EditorLM PDF renderer verified."
)

install_pandoc_runtime() {
  local architecture asset_name expected_hash archive extract_root extracted_runtime actual_hash
  if [[ -x "$PANDOC_EXECUTABLE" ]] && "$PANDOC_EXECUTABLE" --version | /usr/bin/head -n 1 | /usr/bin/grep -qx "pandoc $PANDOC_VERSION"; then
    echo "EditorLM Pandoc runtime verified."
    return 0
  fi
  architecture="$(/usr/bin/uname -m)"
  if [[ "$architecture" == "arm64" ]]; then
    asset_name="pandoc-$PANDOC_VERSION-arm64-macOS.zip"
    expected_hash="A30BD546062F0B29C25F45A71F951B7A1CF4F998D5B43974EA2C2416133F2E99"
  else
    asset_name="pandoc-$PANDOC_VERSION-x86_64-macOS.zip"
    expected_hash="437D378AF72E9648F6FB42C170031218A3C2F31CF5089234CF2D0413F91481D0"
  fi
  archive="$TEMP_ROOT/$asset_name"
  extract_root="$TEMP_ROOT/pandoc"
  if [[ -f "$SCRIPT_DIR/third-party/$asset_name" ]]; then
    archive="$SCRIPT_DIR/third-party/$asset_name"
    echo "Preparing bundled Pandoc runtime..."
  else
    echo "Downloading EditorLM's pinned Pandoc runtime..."
    /usr/bin/curl --fail --location --retry 3 "https://github.com/jgm/pandoc/releases/download/$PANDOC_VERSION/$asset_name" --output "$archive"
  fi
  actual_hash="$(/usr/bin/shasum -a 256 "$archive" | /usr/bin/awk '{print toupper($1)}')"
  if [[ "$actual_hash" != "$expected_hash" ]]; then
    echo "The Pandoc download failed its integrity check."
    exit 1
  fi
  mkdir -p "$extract_root"
  /usr/bin/ditto -x -k "$archive" "$extract_root"
  # Official macOS archives may include an architecture suffix in the root.
  # Resolve the unique bin/pandoc inside the hash-verified extracted archive.
  extracted_runtime="$("$RUNTIME_PYTHON" - "$extract_root" <<'PANDOC_LAYOUT'
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
candidates = [p for p in root.rglob("pandoc")
              if p.is_file() and p.parent.name == "bin"
              and p.resolve().is_relative_to(root)]
if len(candidates) != 1:
    raise SystemExit(f"Expected one bin/pandoc in the verified archive; found {len(candidates)}.")
print(candidates[0].parent.parent)
PANDOC_LAYOUT
)"
  if [[ ! -x "$extracted_runtime/bin/pandoc" ]]; then
    echo "The Pandoc archive did not contain the expected executable."
    exit 1
  fi
  mkdir -p "$(dirname "$PANDOC_RUNTIME_ROOT")"
  rm -rf "$PANDOC_RUNTIME_ROOT"
  /bin/mv "$extracted_runtime" "$PANDOC_RUNTIME_ROOT"
  if [[ ! -x "$PANDOC_EXECUTABLE" ]] || ! "$PANDOC_EXECUTABLE" --version | /usr/bin/head -n 1 | /usr/bin/grep -qx "pandoc $PANDOC_VERSION"; then
    echo "Pandoc installation did not provide the required version."
    exit 1
  fi
  echo "EditorLM Pandoc runtime verified."
}

find_vscode_app() {
  local candidate
  for candidate in "/Applications/Visual Studio Code.app" "$HOME/Applications/Visual Studio Code.app"; do
    if [[ -x "$candidate/Contents/Resources/app/bin/code" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

install_vscode_if_needed() {
  local vscode_app archive extracted_app signature
  vscode_app="$(find_vscode_app || true)"
  if [[ -n "$vscode_app" ]]; then
    printf '%s\n' "$vscode_app"
    return 0
  fi

  echo "VS Code was not found. Downloading the official universal macOS build..." >&2
  archive="$TEMP_ROOT/vscode.zip"
  /usr/bin/curl --fail --location --retry 3 "$VSCODE_DOWNLOAD_URL" --output "$archive"
  mkdir -p "$TEMP_ROOT/vscode"
  /usr/bin/ditto -x -k "$archive" "$TEMP_ROOT/vscode"
  extracted_app="$TEMP_ROOT/vscode/Visual Studio Code.app"
  if [[ ! -d "$extracted_app" ]]; then
    echo "The VS Code archive did not contain Visual Studio Code.app."
    exit 1
  fi
  /usr/bin/codesign --verify --deep --strict "$extracted_app"
  signature="$(/usr/bin/codesign -dv --verbose=4 "$extracted_app" 2>&1)"
  if [[ "$signature" != *"TeamIdentifier=UBF8T346G9"* ]]; then
    echo "The downloaded VS Code app was not signed by Microsoft."
    exit 1
  fi
  mkdir -p "$HOME/Applications"
  /bin/mv "$extracted_app" "$HOME/Applications/Visual Studio Code.app"
  printf '%s\n' "$HOME/Applications/Visual Studio Code.app"
}

set_new_profile_defaults() {
  # Only called for a newly created profile; preserve existing settings verbatim.
  "$RUNTIME_PYTHON" - "$HOME/Library/Application Support/Code/User" "$EDITORLM_PROFILE" <<'PROFILE_DEFAULTS'
import json
import re
import sys
from pathlib import Path

try:
    root = Path(sys.argv[1])
    profiles = json.loads((root / "globalStorage/storage.json").read_text(encoding="utf-8")).get("userDataProfiles", [])
    matches = [p for p in profiles if p.get("name") == sys.argv[2]]
    if len(matches) != 1:
        raise ValueError("Ambiguous profile")
    profile = matches[0]
    identity = profile.get("location", "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", identity) or (profile.get("useDefaultFlags") or {}).get("settings"):
        raise ValueError("Profile is not independent")
    settings = root / "profiles" / identity / "settings.json"
    with settings.open("x", encoding="utf-8") as stream:
        json.dump({"workbench.startupEditor": "none", "editorlm.installationProfileId": identity}, stream, indent=2)
        stream.write("\n")
except (OSError, ValueError, TypeError, AttributeError):
    print("Existing or unavailable profile settings were preserved.")
PROFILE_DEFAULTS
}

ensure_profile() {
  local vscode_app="$1" code_command="$2" deadline profile_exists=0
  if "$code_command" --profile "$EDITORLM_PROFILE" --list-extensions >/dev/null 2>&1; then
    profile_exists=1
  fi

  echo "Opening the '$EDITORLM_PROFILE' VS Code profile..."
  /usr/bin/open -na "$vscode_app" --args --profile "$EDITORLM_PROFILE" --skip-welcome --skip-release-notes --new-window "$WELCOME_PATH"
  WINDOW_OPENED=1
  if [[ $profile_exists -eq 1 ]]; then
    return 0
  fi

  deadline=$((SECONDS + 30))
  while (( SECONDS < deadline )); do
    if "$code_command" --profile "$EDITORLM_PROFILE" --list-extensions >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "VS Code did not create the '$EDITORLM_PROFILE' profile within 30 seconds."
  exit 1
}

initialize_editorlm_activation_request() {
  local receipt_root created_at
  ACTIVATION_NONCE="$(/usr/bin/uuidgen | /usr/bin/tr '[:upper:]' '[:lower:]')"
  receipt_root="${TMPDIR:-/tmp}"
  ACTIVATION_RECEIPT_PATH="${receipt_root%/}/EditorLM-extension-activation-$ACTIVATION_NONCE.json"
  created_at="$(/bin/date -u +"%Y-%m-%dT%H:%M:%SZ")"
  rm -f "$ACTIVATION_REQUEST_PATH"
  rm -f "$ACTIVATION_RECEIPT_PATH"
  ( set -o noclobber; /usr/bin/printf '{"schemaVersion":1,"nonce":"%s","createdAt":"%s"}\n' \
      "$ACTIVATION_NONCE" "$created_at" > "$ACTIVATION_REQUEST_PATH" )
}

wait_for_editorlm_activation() {
  local deadline
  echo "Waiting for the installed EditorLM extension in the open window..."
  printf '\033[1;34mACTION REQUIRED: Continue in the EditorLM setup window in VS Code. Approve Trust if requested. Keep this installer open; activation can wait up to 60 minutes.\033[0m\n'
  /usr/bin/open -a "Visual Studio Code" || true
  deadline=$((SECONDS + 3600))
  while (( SECONDS < deadline )); do
    if [[ -f "$ACTIVATION_RECEIPT_PATH" ]] && "$RUNTIME_PYTHON" -c \
      'import json,sys; data=json.load(open(sys.argv[1], encoding="utf-8")); raise SystemExit(0 if data == {"schemaVersion": 1, "nonce": sys.argv[2], "activated": True} else 1)' \
      "$ACTIVATION_RECEIPT_PATH" "$ACTIVATION_NONCE" 2>/dev/null; then
      rm -f "$ACTIVATION_RECEIPT_PATH"
      rm -f "$ACTIVATION_REQUEST_PATH"
      ACTIVATION_RECEIPT_PATH=""
      return 0
    fi
    sleep 0.2
  done

  echo "The EditorLM extension did not confirm activation in the open window within 60 minutes. EditorLM was installed. Continue in its setup window in VS Code and check the installation log."
  return 1
}

install_profile_extension() {
  local code_command="$1" extension="$2" display_name="$3" force_install="${4:-}"
  if [[ -f "$extension" ]]; then
    local portable_root="${VSCODE_PORTABLE:-$(dirname "$VSCODE_APP")/code-portable-data}"
    local user_root="$HOME/Library/Application Support/Code/User" extensions_root="${VSCODE_EXTENSIONS:-$HOME/.vscode/extensions}" reuse_status
    if [[ -d "$portable_root" ]]; then
      user_root="$portable_root/user-data/User"
      extensions_root="${VSCODE_EXTENSIONS:-$portable_root/extensions}"
    fi
    if "$RUNTIME_PYTHON" "$SCRIPT_DIR/verify-installed-vsix.py" --vsix "$extension" --user-root "$user_root" --profile "$EDITORLM_PROFILE" --extensions-root "$extensions_root"; then
      echo "Using the verified existing $display_name installation."
      return 0
    else
      reuse_status=$?
      if [[ $reuse_status -ne 3 ]]; then return "$reuse_status"; fi
    fi
  fi
  if [[ "$force_install" == "reuse" ]]; then
    echo "Making the existing $display_name available in EditorLM..."
  else
    echo "Installing $display_name..."
  fi
  if [[ "$force_install" == "force" ]]; then
    "$code_command" --profile "$EDITORLM_PROFILE" --install-extension "$extension" --do-not-include-pack-dependencies --force
  else
    "$code_command" --profile "$EDITORLM_PROFILE" --install-extension "$extension" --do-not-include-pack-dependencies
  fi
}

use_existing_profile_print() {
  local code_command="$1" existing status version registered
  echo "Checking the existing Print installation..."
  if existing="$("$APP_SUPPORT_ROOT/runtime/node/node" "$SCRIPT_DIR/prepare-print.cjs" --reuse-profile "$PRINT_USER_ROOT" "$EDITORLM_PROFILE" "$PRINT_EXTENSIONS_ROOT")"; then
    version="$("$RUNTIME_PYTHON" -c 'import json,sys; print(json.loads(sys.argv[1])["version"])' "$existing")" || return 1
    registered="$("$RUNTIME_PYTHON" -c 'import json,sys; print(json.loads(sys.argv[1])["registered"])' "$existing")" || return 1
    if [[ "$registered" == "False" ]]; then
      install_profile_extension "$code_command" "pdconsec.vscode-print@$version" "Print" reuse || return 1
    fi
    verify_profile_extension_version "$code_command" "pdconsec.vscode-print" "$version" || return 1
    "$APP_SUPPORT_ROOT/runtime/node/node" "$SCRIPT_DIR/prepare-print.cjs" --profile "$PRINT_USER_ROOT" "$EDITORLM_PROFILE" "$PRINT_EXTENSIONS_ROOT" || return 1
    echo "Using the existing Print $version installation."
    return 0
  else
    status=$?
    if [[ $status -ne 3 ]]; then echo "Could not prepare the existing Print installation."; fi
    return "$status"
  fi
}

verify_profile_extension_version() {
  local code_command="$1" extension="$2" version="$3" installed_versions
  installed_versions="$("$code_command" --profile "$EDITORLM_PROFILE" --list-extensions --show-versions)" || return 1
  if ! /usr/bin/grep -Fxq "$extension@$version" <<< "$installed_versions"; then
    echo "Required extension '$extension' version '$version' was not installed in the EditorLM profile. Run the full installer again."
    return 1
  fi
}

remove_legacy_profile_extension() {
  local code_command="$1" extension="$2"
  if ! "$code_command" --profile "$EDITORLM_PROFILE" --list-extensions | /usr/bin/grep -Fxq "$extension"; then
    return 0
  fi
  echo "Removing replaced EditorLM profile extension $extension..."
  "$code_command" --profile "$EDITORLM_PROFILE" --uninstall-extension "$extension"
}

echo "Step 1 of 12: VS Code"
VSCODE_APP="$(install_vscode_if_needed)"
CODE_COMMAND="$VSCODE_APP/Contents/Resources/app/bin/code"
set_welcome_content 0
CURRENT_STEP="Preparing local processing tools"
set_welcome_content 1
echo "Step 2 of 12: Python and document libraries"
install_python_runtime
echo "Step 3 of 12: Node runtime"
"$RUNTIME_PYTHON" "$SCRIPT_DIR/install-node-runtime.py" --manifest "$SCRIPT_DIR/node-runtime-manifest.json" --runtime-root "$APP_SUPPORT_ROOT/runtime/node"
echo "Step 4 of 12: Pandoc"
install_pandoc_runtime
echo "Step 5 of 12: LibreOffice"
prepare_optional_libreoffice() {
  mkdir -p "$APP_SUPPORT_ROOT/state"
  if [[ -x "$LIBREOFFICE_APP/Contents/MacOS/soffice" ]]; then
    rm -f "$LIBREOFFICE_WARNING_PATH"
    return 0
  fi
  local choice status
  choice="$(/usr/bin/osascript -e 'button returned of (display dialog "LibreOffice is needed for PDF creation through LibreOffice. You can install it now, or continue without this PDF capability and run EditorLM Setup again later." buttons {"Continue without PDF", "Install LibreOffice"} default button "Install LibreOffice" with title "EditorLM")' 2>/dev/null || true)"
  status=1
  if [[ "$choice" == "Install LibreOffice" ]]; then
    # Run outside a conditional: errexit must remain active inside the subshell.
    set +e
    install_libreoffice_renderer
    status=$?
    set -e
  fi
  if [[ $status -eq 0 ]]; then
    rm -f "$LIBREOFFICE_WARNING_PATH"
  else
    printf '%s\n' "LibreOffice is unavailable. PDF creation through LibreOffice is unavailable. Run EditorLM Setup again to retry." > "$LIBREOFFICE_WARNING_PATH"
    echo "EDITORLM_WARNING:$(cat "$LIBREOFFICE_WARNING_PATH")"
  fi
}
prepare_optional_libreoffice

echo "Step 6 of 12: VS Code profile"
PROFILE_EXISTED=0
ensure_app_management_permission() {
  local app_root="$1" node="$2" probe_status choice message cancel retry
  while true; do
    probe_status=0
    "$node" - "$app_root" <<'APP_PERMISSION' || probe_status=$?
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const file = path.join(process.argv[2], 'editorlm-permission-' + randomBytes(8).toString('hex') + '.tmp');
let owned = false;
try {
  fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  owned = true;
  fs.unlinkSync(file);
  owned = false;
} catch (error) {
  if (owned) { try { fs.unlinkSync(file); } catch {} }
  console.error(error.message);
  process.exitCode = ['EPERM', 'EACCES'].includes(error.code) ? 77 : 1;
}
APP_PERMISSION
    if [[ $probe_status -eq 0 ]]; then
      echo "EDITORLM_WAITING:"
      return 0
    fi
    if [[ $probe_status -ne 77 ]]; then return "$probe_status"; fi
    message="macOS blocked installation permission. Open System Settings > Privacy & Security > App Management and enable EditorLM Setup. Return here and click Retry. If macOS requires restarting Setup, close this window and reopen EditorLM Setup from Applications."
    cancel="Close setup"
    retry="Retry"
    if /usr/bin/defaults read -g AppleLanguages 2>/dev/null | /usr/bin/grep -Eq '(^|[^a-z])he([-_]|[^a-z]|$)'; then
      message="macOS חסמה הרשאה להתקנה. פתח הגדרות המערכת > פרטיות ואבטחה > ניהול יישומים והפעל את EditorLM Setup. חזור לכאן ולחץ נסה שוב. אם נדרשת הפעלה מחדש, סגור את ההתקנה ופתח שוב את EditorLM Setup מתיקיית יישומים."
      cancel="סגור התקנה"
      retry="נסה שוב"
    fi
    echo "EDITORLM_WAITING:$message"
    /usr/bin/open -b com.apple.systempreferences >/dev/null 2>&1 || true
    choice="$(/usr/bin/osascript -e 'on run argv
      return button returned of (display dialog (item 1 of argv) buttons {item 2 of argv, item 3 of argv} default button (item 3 of argv) with title "EditorLM")
    end run' "$message" "$cancel" "$retry" 2>/dev/null || true)"
    if [[ "$choice" != "$retry" ]]; then
      echo "$message"
      return 77
    fi
  done
}

prepare_copilot_rtl() {
  local app_root="$VSCODE_APP/Contents/Resources/app"
  local node="$APP_SUPPORT_ROOT/runtime/node/node"
  local helper="$SCRIPT_DIR/copilot-rtl/patch.cjs"
  local check_exit=0
  "$node" "$helper" --check "$app_root" || check_exit=$?
  if [[ $check_exit -ne 0 && $check_exit -ne 3 ]]; then
    echo "Copilot RTL integrity verification failed. Repair VS Code and retry."
    return 1
  fi
  if [[ $check_exit -eq 3 ]]; then
    local deadline=$((SECONDS + 600))
    local close_notice_shown=0
    while /bin/ps -ax -o comm= | /usr/bin/grep -Fx "$VSCODE_APP/Contents/MacOS/Electron" >/dev/null; do
      if [[ $close_notice_shown -eq 0 ]]; then
        echo "EDITORLM_WAITING:Save your work and quit VS Code (Cmd+Q). Setup will continue automatically."
        close_notice_shown=1
      fi
      if [[ $SECONDS -ge $deadline ]]; then
        echo "VS Code is still open. Close its windows and run EditorLM Setup again."
        return 1
      fi
      sleep 1
    done
  fi
  echo "EDITORLM_WAITING:"
  ensure_app_management_permission "$app_root" "$node" || return $?
  "$node" "$helper" --prepare "$app_root"
}
prepare_copilot_rtl

if "$CODE_COMMAND" --profile "$EDITORLM_PROFILE" --list-extensions >/dev/null 2>&1; then
  PROFILE_EXISTED=1
else
  ensure_profile "$VSCODE_APP" "$CODE_COMMAND"
  set_new_profile_defaults
fi

CURRENT_STEP="Installing supporting extensions"
set_welcome_content 2
echo "Step 7 of 12: Document editor"
install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-rtf-3.3.8.vsix" "EditorLM RTF Markdown Editor" force
echo "Step 8 of 12: Office viewer"
install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-office-0.86.5.vsix" "EditorLM Office Viewer" force
verify_profile_extension_version "$CODE_COMMAND" "editorlm.office-open-xml-viewer" "0.86.5"
echo "Step 9 of 12: Print, chat RTL and email viewer"
PRINT_USER_ROOT="$HOME/Library/Application Support/Code/User"
PRINT_PORTABLE_ROOT="${VSCODE_PORTABLE:-$(dirname "$VSCODE_APP")/code-portable-data}"
if [[ -d "$PRINT_PORTABLE_ROOT" ]]; then
  PRINT_USER_ROOT="$PRINT_PORTABLE_ROOT/user-data/User"
  PRINT_EXTENSIONS_ROOT="${VSCODE_EXTENSIONS:-$PRINT_PORTABLE_ROOT/extensions}"
else
  PRINT_EXTENSIONS_ROOT="${VSCODE_EXTENSIONS:-$HOME/.vscode/extensions}"
fi
if use_existing_profile_print "$CODE_COMMAND"; then
  : # Already prepared and verified in the selected profile.
else
  PRINT_REUSE_STATUS=$?
  if [[ $PRINT_REUSE_STATUS -ne 3 ]]; then exit "$PRINT_REUSE_STATUS"; fi
  PRINT_STAGE="$TEMP_ROOT/print-stage"
  mkdir -p "$PRINT_STAGE"
  echo "Downloading and preparing Print before activation..."
  PRINT_SOURCE="pdconsec.vscode-print"
  PRINT_PREPARE_ARGS=()
  if [[ -f "$SCRIPT_DIR/third-party/print-1.6.0.vsix" ]]; then
    PRINT_SOURCE="$SCRIPT_DIR/third-party/print-1.6.0.vsix"
    PRINT_HASH="$(/usr/bin/shasum -a 256 "$PRINT_SOURCE" | /usr/bin/awk '{print toupper($1)}')"
    [[ "$PRINT_HASH" == "677E4AF6BC29F255E92169C28A7785D41B28C72D86C17320560FDABC24B6FE1F" ]] || { echo 'Bundled Print integrity check failed.'; exit 1; }
    PRINT_PREPARE_ARGS=(--source "$PRINT_SOURCE")
  fi
  "$CODE_COMMAND" --user-data-dir "$PRINT_STAGE/data" --extensions-dir "$PRINT_STAGE/extensions" --install-extension "$PRINT_SOURCE" --do-not-include-pack-dependencies
  "$RUNTIME_PYTHON" "$SCRIPT_DIR/prepare-print-vsix.py" --stage "$PRINT_STAGE" --output "$PRINT_STAGE/prepared-print.vsix" --node "$APP_SUPPORT_ROOT/runtime/node/node" "${PRINT_PREPARE_ARGS[@]}" > "$PRINT_STAGE/prepared.json"
  cat "$PRINT_STAGE/prepared.json"
  PRINT_VERSION="$("$RUNTIME_PYTHON" -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$PRINT_STAGE/prepared.json")"
  PRINT_INSTALLED="$("$CODE_COMMAND" --profile "$EDITORLM_PROFILE" --list-extensions --show-versions)"
  if /usr/bin/grep -Fxq "pdconsec.vscode-print@$PRINT_VERSION" <<< "$PRINT_INSTALLED"; then
    echo "Using the existing Print $PRINT_VERSION installation."
  else
    install_profile_extension "$CODE_COMMAND" "$PRINT_STAGE/prepared-print.vsix" "Print" force
  fi
fi
"$APP_SUPPORT_ROOT/runtime/node/node" "$SCRIPT_DIR/prepare-print.cjs" --profile "$PRINT_USER_ROOT" "$EDITORLM_PROFILE" "$PRINT_EXTENSIONS_ROOT"
install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-copilot-rtl-2.3.3.vsix" "EditorLM Copilot RTL" force
verify_profile_extension_version "$CODE_COMMAND" "editorlm.copilot-rtl" "2.3.3"
remove_legacy_profile_extension "$CODE_COMMAND" "nabikaz.vscode-copilot-rtl"
install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-email-0.2.7.vsix" "EditorLM Email Reader" force
remove_legacy_profile_extension "$CODE_COMMAND" "victorchen.email-reader"
remove_legacy_profile_extension "$CODE_COMMAND" "imfing.office-viewer-vscode"

CURRENT_STEP="Installing EditorLM"
set_welcome_content 3
echo "Step 10 of 12: EditorLM"
initialize_editorlm_activation_request
install_profile_extension "$CODE_COMMAND" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix" "EditorLM" force
remove_legacy_profile_extension "$CODE_COMMAND" "silurus.office-open-xml-viewer"

echo "Step 11 of 12: Verifying extensions"
installed_extensions="$("$CODE_COMMAND" --profile "$EDITORLM_PROFILE" --list-extensions)"
for required_extension in "editorlm.office-open-xml-viewer" "pdconsec.vscode-print" "editorlm.copilot-rtl" "editorlm.email-reader" "editorlm.rtf-markdown-editor" "editorlm.editorlm"; do
  if ! printf '%s\n' "$installed_extensions" | /usr/bin/grep -Fxq "$required_extension"; then
    echo "Required extension '$required_extension' was not verified."
    exit 1
  fi
done

echo "Step 12 of 12: Opening EditorLM and waiting for approval"
echo "EDITORLM_WAITING:Continue in the EditorLM setup window in VS Code. Approve Trust if requested. Keep this installer open; activation can wait up to 60 minutes."
CURRENT_STEP="Opening EditorLM"
set_welcome_content 4
if [[ $PROFILE_EXISTED -eq 1 ]]; then
  echo "Opening the '$EDITORLM_PROFILE' VS Code profile..."
  /usr/bin/open -na "$VSCODE_APP" --args --profile "$EDITORLM_PROFILE" --skip-welcome --skip-release-notes --new-window "$WELCOME_PATH"
  WINDOW_OPENED=1
fi
wait_for_editorlm_activation
set_welcome_content 5

echo "EditorLM is installed and active in the '$EDITORLM_PROFILE' VS Code profile."
echo "EDITORLM_WAITING:"
INSTALL_SUCCEEDED=1
