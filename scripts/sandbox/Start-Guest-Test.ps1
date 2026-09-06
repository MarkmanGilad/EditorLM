Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Prevent accidental use on the development host. This helper is launched only
# from the fixed read-only mapping inside a fresh Windows Sandbox.
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or $PSScriptRoot -ne 'C:\EditorLM-Test-Input') {
  throw 'Run the clean-test launcher, not this guest-only helper.'
}

function Get-SnapshotHash([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '') }
  finally { $algorithm.Dispose(); $stream.Dispose() }
}

function Initialize-GuestKeyboard {
  # Use Windows' built-in layouts, not a language-pack download. These settings
  # belong only to WDAGUtilityAccount in this disposable guest, never the host.
  Import-Module (Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\Modules\International\International.psd1') -ErrorAction Stop
  $keyboardLanguages = New-WinUserLanguageList -Language 'en-US'
  $keyboardLanguages[0].InputMethodTips.Clear()
  $keyboardLanguages[0].InputMethodTips.Add('0409:00000409')
  $hebrewKeyboard = (New-WinUserLanguageList -Language 'he-IL')[0]
  $hebrewKeyboard.InputMethodTips.Clear()
  $hebrewKeyboard.InputMethodTips.Add('040D:0000040D')
  $keyboardLanguages.Add($hebrewKeyboard)
  Set-WinUserLanguageList -LanguageList $keyboardLanguages -Force
  Set-WinDefaultInputMethodOverride -InputTip '0409:00000409'
  # Provide the desktop language selector where supported, even when the guest
  # Settings app does not expose its normal language-management page.
  Set-WinLanguageBarOption -UseLegacyLanguageBar
  $configuredTips = @((Get-WinUserLanguageList) | ForEach-Object { $_.InputMethodTips })
  if ($configuredTips -notcontains '0409:00000409' -or $configuredTips -notcontains '040D:0000040D') {
    throw 'English/Hebrew keyboard registration did not complete.'
  }
  if ((Get-WinDefaultInputMethodOverride).InputMethodTip -ne '0409:00000409') {
    throw 'English keyboard default was not saved.'
  }
}

try {
  $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'installer.json') -Raw | ConvertFrom-Json
  if ($manifest.installer -notmatch '^EditorLM-Setup-\d+\.\d+\.\d+\.exe$' -or $manifest.sha256 -notmatch '^[a-fA-F0-9]{64}$') {
    throw 'Invalid installer snapshot manifest.'
  }
  $desktop = [Environment]::GetFolderPath('Desktop')
  $project = Join-Path $desktop 'EditorLM Test Project'
  New-Item -ItemType Directory -Path $project | Out-Null
  $localInstaller = Join-Path $desktop $manifest.installer
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $manifest.installer) -Destination $localInstaller
  if ((Get-SnapshotHash $localInstaller) -ne $manifest.sha256) { throw 'Installer snapshot checksum mismatch.' }
  Initialize-GuestKeyboard
  $textInputService = Join-Path $env:WINDIR 'System32\ctfmon.exe'
  if (Test-Path -LiteralPath $textInputService) { Start-Process -FilePath $textInputService -WindowStyle Hidden }

  $instructions = @"
EDITORLM - CLEAN INSTALLATION TEST

Installer: $($manifest.installer)
SHA256: $($manifest.sha256)

KEYBOARD: English (US) and Hebrew are configured; English is the default.
Use the guest's language selector or Win+Space while the guest has focus.
This configures keyboard input, not EditorLM's interface language.

1. Complete the normal installer that opens beside this note. Accept its usage
   acknowledgements yourself. No installer steps are skipped or pre-approved.
2. Enter your email inside EditorLM in THIS sandbox's VS Code window.
3. Open your webmail and its verification link in the browser INSIDE this sandbox.
   Opening the link in the host browser would test the wrong Windows instance.
4. For the project folder, choose Desktop > EditorLM Test Project.
5. Choose packages. Sign in to Claude/Codex in their own VS Code panels when asked.
   Keep VS Code Settings Sync and browser profile sync OFF. If asked to install
   and synchronize an extension, choose Install (Do not sync).
6. Record results and take screenshots on the host before closing this window.
   Clipboard sharing and writable host folders are intentionally disabled.

TO RESET: close Windows Sandbox, confirm discarding its contents, then launch
Start-Clean-Install-Test.cmd again on the host. Do not merely restart Windows
inside the sandbox. All files in this guest, including this test project, will
be discarded. No automatic backup of guest work is kept.

Cloud accounts, token balances and server records are NOT reset. Signing in with
an existing email tests an existing account on a clean machine. First-ever account
registration needs a separate test identity or an explicitly approved server reset.

The host's VS Code, Codex, Claude, projects and credentials are not mapped here.
Networking is enabled for downloads and sign-in; this is NOT an offline sandbox.
The host retains only the read-only installer snapshot, not guest state or secrets.
"@
  $notes = Join-Path $desktop 'READ ME - EditorLM Test.txt'
  $instructions | Set-Content -LiteralPath $notes -Encoding UTF8
  Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $notes + '"')
  Start-Process -FilePath $localInstaller
} catch {
  Write-Host "Clean test startup failed: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Press Enter to close this message'
  exit 1
}
