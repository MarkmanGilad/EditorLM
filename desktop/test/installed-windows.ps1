param([string]$InstallerDirectory = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$legacyResults = if (Test-Path -LiteralPath C:\PilotResults) { 'C:\PilotResults' } else { Join-Path $env:LOCALAPPDATA 'EditorLM-Pilot-Test' }
$repo = Split-Path -Parent (Split-Path -Parent $here)
if ($env:EDITORLM_TEST_REPORT) {
  $results = Join-Path $env:EDITORLM_TEST_REPORT 'installer'
} else {
  $dropbox = '[\\/][^\\/]*\bdropbox\b[^\\/]*(?:[\\/]|$)'
  $inRepo = Test-Path -LiteralPath (Join-Path $repo 'scripts\test-report.cjs') -PathType Leaf
  $localReports = $inRepo -and $repo -match $dropbox
  if ($localReports) {
    if ($env:LOCALAPPDATA -notmatch '^[A-Za-z]:[\\/]') { throw 'Expected an absolute LOCALAPPDATA path' }
    $root = Join-Path $env:LOCALAPPDATA 'EditorLM\Development\test-reports'
  } elseif ($inRepo) {
    $root = Join-Path $repo 'test-reports'
  } else {
    $root = Join-Path $legacyResults 'test-reports'
  }
  $results = Join-Path $root ([DateTime]::UtcNow.ToString('yyyy-MM-dd/HHmmss') + '-installed-windows-' + [Guid]::NewGuid().ToString('N'))
  if ($localReports) {
    # The standalone installer check also runs on machines without Node.
    $dir = [IO.DirectoryInfo]::new($results)
    while ($dir) {
      if ($dir.FullName -match $dropbox -or ($dir.Exists -and ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw 'Choose a local report folder outside Dropbox without junctions'
      }
      $dir = $dir.Parent
    }
  }
}
Write-Host "Installation report: $results"
[void][IO.Directory]::CreateDirectory($results)
$output = Join-Path $results 'result.json'
$log = Join-Path $results 'setup.log'
$parent = (Get-Item -LiteralPath $env:TEMP).FullName
$runName = 'elm-install-' + [guid]::NewGuid().ToString('N')
$scratch = (New-Item -Path (Join-Path $parent $runName) -ItemType Directory).FullName
$oldEnv = @($env:TMP, $env:TEMP, $env:TMPDIR)
$env:TEMP = $env:TMP = $env:TMPDIR = $scratch
$appProcess = $null
$failed = $false
try {
  $installer = @(Get-ChildItem -LiteralPath $InstallerDirectory -Filter 'EditorLM-Setup-*.exe')
  if ($installer.Count -ne 1) { throw 'Expected one pilot installer' }
  $version = $installer[0].BaseName -replace '^EditorLM-Setup-',''
  $target = Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop'
  if (Test-Path -LiteralPath $target) { throw "Clean installation requires a new test profile" }
  $setup = Start-Process -FilePath $installer[0].FullName -ArgumentList "/SILENT /NORESTART /SUPPRESSMSGBOXES /LOG=`"$log`"" -WindowStyle Hidden -Wait -PassThru
  if ($setup.ExitCode -ne 0) { throw "Installer returned $($setup.ExitCode)" }
  $product = Join-Path $target 'resources\app'
  $runtime = Join-Path $product 'editorlm-runtime'
  $installedVersion = (Get-Content -LiteralPath (Join-Path $product 'extensions\editorlm\package.json') -Raw | ConvertFrom-Json).version
  $launcherVersion = (Get-Content -LiteralPath (Join-Path $product 'out\editorlm-access\product-version.json') -Raw | ConvertFrom-Json).version
  if ($installedVersion -ne $version -or $launcherVersion -ne $version) { throw 'Unexpected installed application or extension version' }
  foreach ($required in 'out\editorlm-access\windows-update.cjs','extensions\editorlm\out\src\integrations\desktopMcpStartup.js') {
    if (!(Test-Path -LiteralPath (Join-Path $product $required) -PathType Leaf)) { throw "Missing desktop runtime file: $required" }
  }
  foreach ($name in 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
    $original = Get-FileHash -LiteralPath (Join-Path $runtime ('office\System64\' + $name))
    $installed = Get-FileHash -LiteralPath (Join-Path $runtime ('office\program\' + $name))
    if ($installed.Hash -ne $original.Hash) { throw "LibreOffice app-local library differs: $name" }
  }
  & "$runtime\python\python.exe" -I -c 'import docx,pypdf,pypdfium2,openpyxl'
  if ($LASTEXITCODE) { throw 'Bundled Python failed' }
  & "$runtime\python\python.exe" -I (Join-Path $here 'document-runtime.py') $runtime
  if ($LASTEXITCODE) { throw 'Document conversion check failed' }
  $pictureTest = Join-Path $here 'office_images_test.py'
  if (!(Test-Path -LiteralPath $pictureTest -PathType Leaf)) { $pictureTest = Join-Path $repo 'test\office_images_test.py' }
  # In a Windows PowerShell 5.1 remote session, unittest progress on stderr
  # becomes a terminating error under Stop. Keep that stream for diagnostics
  # and judge this process by its exit code, including assertion failures.
  $officeLog = Join-Path $results 'office-images.log'
  $tools = Join-Path $product 'extensions\editorlm\resources\project-shell\tools'
  $officeArgs = @('-IB', ('"' + $pictureTest + '"'), '--installed-tools', ('"' + $tools + '"'))
  $officeCheck = Start-Process -FilePath "$runtime\python\python.exe" -ArgumentList $officeArgs -WindowStyle Hidden -RedirectStandardError $officeLog -Wait -PassThru
  if (Test-Path -LiteralPath $officeLog) { Get-Content -LiteralPath $officeLog }
  if ($officeCheck.ExitCode -ne 0) { throw "Installed Office picture and layout checks failed ($($officeCheck.ExitCode))" }
  & "$runtime\node\node.exe" -e "require('node:sqlite')"
  if ($LASTEXITCODE) { throw 'Bundled Node failed' }
  & "$runtime\pandoc\pandoc.exe" --version
  if ($LASTEXITCODE) { throw 'Pandoc failed' }
  if (!(Test-Path "$runtime\office\program\soffice.exe")) { throw 'Missing Office renderer' }
  $protocolName = Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Classes\editorlm\Application' -Name ApplicationName
  if ($protocolName -ne 'EditorLM Desktop') { throw 'Wrong browser handoff application name' }
  $entry = (Get-Item 'HKCU:\Software\Classes\editorlm\shell\open\command').GetValue('')
  if (!$entry.Contains("$target\EditorLM.exe")) { throw 'Wrong editor registration' }
  $project = Join-Path $env:TEMP 'clean-editorlm-project'
  New-Item -ItemType Directory -Path $project | Out-Null
  $appProcess = Start-Process "$target\EditorLM.exe" -WindowStyle Hidden -PassThru -ArgumentList @('--remote-debugging-port=19247', '--disable-extensions', ('"' + $project + '"'))
  $locked = $false
  for ($i=0; $i -lt 50; $i++) {
    Start-Sleep -Seconds 1
    try { $pages = Invoke-RestMethod 'http://127.0.0.1:19247/json/list' -TimeoutSec 2 } catch { continue }
    if ($pages.url -match 'workbench.html') { throw 'Unlicensed workbench' }
    if ($pages.url -match 'account.html') { $locked = $true; break }
  }
  if (!$locked) { throw 'Account screen did not start' }
  @{success=$true; version=$version; checksum=(Get-FileHash $installer[0].FullName).Hash; locked=$locked; os=[Environment]::OSVersion.Version.ToString()} | ConvertTo-Json | Set-Content $output
} catch {
  @{success=$false; reason=$_.Exception.Message} | ConvertTo-Json | Set-Content $output
  $failed = $true
} finally {
  $env:TMP, $env:TEMP, $env:TMPDIR = $oldEnv
  if ($appProcess -and !$appProcess.HasExited) { & taskkill.exe /PID $appProcess.Id /T /F | Out-Null }
  if (!(Test-Path -LiteralPath $output -PathType Leaf)) { throw "Missing installation report. Retained: $scratch" }
  if (!$env:EDITORLM_TEST_REPORT) {
    # The VM collector also reads result.json directly from its shared folder.
    try {
      [void][IO.Directory]::CreateDirectory($legacyResults)
      Copy-Item -LiteralPath $output -Destination (Join-Path $legacyResults 'result.json')
      if (Test-Path -LiteralPath $log) { Copy-Item -LiteralPath $log -Destination (Join-Path $legacyResults 'setup.log') }
    } catch { throw "Could not export installation evidence. Retained: $scratch. $_" }
  }
  $owned = Get-Item -LiteralPath $scratch
  if ($owned.Parent.FullName -ne $parent -or $owned.Name -ne $runName -or ($owned.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Unexpected test directory: $scratch" }
  Remove-Item -LiteralPath $owned.FullName -Recurse -Force -ErrorAction Stop
}
if ($failed) { exit 1 }
