#!/bin/bash

set -euo pipefail

EDITORLM_VERSION="__EDITORLM_VERSION__"
EDITORLM_PROFILE="EditorLM"
PYTHON_VERSION="3.12.10"
PYTHON_PACKAGE_URL="https://www.python.org/ftp/python/3.12.10/python-3.12.10-macos11.pkg"
VSCODE_DOWNLOAD_URL="https://update.code.visualstudio.com/latest/darwin-universal/stable"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SUPPORT_ROOT="$HOME/Library/Application Support/EditorLM"
RUNTIME_ROOT="$APP_SUPPORT_ROOT/runtime/python-$PYTHON_VERSION"
RUNTIME_PYTHON="$RUNTIME_ROOT/bin/python3"
CONSENT_PATH="$APP_SUPPORT_ROOT/state/usage-consent.json"
LOG_ROOT="$HOME/Library/Logs/EditorLM"
LOG_PATH="$LOG_ROOT/install-$EDITORLM_VERSION.log"
TEMP_ROOT=""
INSTALL_SUCCEEDED=0

mkdir -p "$LOG_ROOT"
exec > >(tee -a "$LOG_PATH") 2>&1

cleanup() {
  if [[ -n "$TEMP_ROOT" && ( "$TEMP_ROOT" == /tmp/editorlm-* || "$TEMP_ROOT" == /private/tmp/editorlm-* ) ]]; then
    rm -rf "$TEMP_ROOT"
  fi
}

finish() {
  local status=$?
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

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This installer runs only on macOS."
  exit 1
fi

if [[ ! -f "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix" || ! -f "$SCRIPT_DIR/python-requirements-runtime.txt" ]]; then
  echo "Keep all EditorLM installer files together in the extracted folder."
  exit 1
fi

consent_result="$(/usr/bin/osascript -l JavaScript "$SCRIPT_DIR/EditorLM-Consent.js" 2>/dev/null || true)"
if [[ "$consent_result" != "accepted" ]]; then
  echo "Installation cancelled because both usage conditions were not accepted."
  exit 1
fi

TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/editorlm-XXXXXX")"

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
    /usr/bin/sudo /usr/sbin/installer -pkg "$python_package" -target /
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

  echo "Installing EditorLM's pinned local extraction libraries..."
  "$RUNTIME_PYTHON" -m pip install --disable-pip-version-check --no-warn-script-location --requirement "$SCRIPT_DIR/python-requirements-runtime.txt"
  "$RUNTIME_PYTHON" -c "import bs4, openpyxl, pypdf, pypdfium2, docx, pptx, xlrd; from PIL import Image; print('EditorLM private Python runtime verified.')"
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

ensure_profile() {
  local vscode_app="$1" code_command="$2" deadline
  if "$code_command" --profile "$EDITORLM_PROFILE" --list-extensions >/dev/null 2>&1; then
    return 0
  fi

  echo "Creating the '$EDITORLM_PROFILE' VS Code profile..."
  /usr/bin/open -g -na "$vscode_app" --args --profile "$EDITORLM_PROFILE" --new-window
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

install_profile_extension() {
  local code_command="$1" extension="$2" display_name="$3" force_install="${4:-}"
  echo "Installing $display_name..."
  if [[ "$force_install" == "force" ]]; then
    "$code_command" --profile "$EDITORLM_PROFILE" --install-extension "$extension" --do-not-include-pack-dependencies --force
  else
    "$code_command" --profile "$EDITORLM_PROFILE" --install-extension "$extension" --do-not-include-pack-dependencies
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

install_python_runtime
vscode_app="$(install_vscode_if_needed)"
code_command="$vscode_app/Contents/Resources/app/bin/code"
ensure_profile "$vscode_app" "$code_command"

install_profile_extension "$code_command" "openai.chatgpt" "Codex" force
install_profile_extension "$code_command" "silurus.office-open-xml-viewer" "Office Open XML Viewer" force
install_profile_extension "$code_command" "pdconsec.vscode-print" "Print" force
remove_legacy_profile_extension "$code_command" "imfing.office-viewer-vscode"
install_profile_extension "$code_command" "$SCRIPT_DIR/editorlm-$EDITORLM_VERSION.vsix" "EditorLM" force

installed_extensions="$("$code_command" --profile "$EDITORLM_PROFILE" --list-extensions)"
for required_extension in "openai.chatgpt" "silurus.office-open-xml-viewer" "pdconsec.vscode-print" "editorlm.editorlm"; do
  if ! printf '%s\n' "$installed_extensions" | /usr/bin/grep -Fxq "$required_extension"; then
    echo "Required extension '$required_extension' was not verified."
    exit 1
  fi
done

mkdir -p "$(dirname "$CONSENT_PATH")"
/usr/bin/printf '%s\n' \
  '{' \
  '  "schemaVersion": 2,' \
  '  "chatGptAccountAccepted": true,' \
  '  "editorLmTokenCostsAccepted": true,' \
  '  "codexToolsAccepted": true' \
  '}' > "$CONSENT_PATH"

echo "EditorLM installation completed. Opening the EditorLM VS Code profile..."
INSTALL_SUCCEEDED=1
/usr/bin/open -a "$vscode_app" --args --profile "$EDITORLM_PROFILE"
