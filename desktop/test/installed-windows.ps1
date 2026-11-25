$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$results = if (Test-Path -LiteralPath C:\PilotResults) { 'C:\PilotResults' } else { Join-Path $env:LOCALAPPDATA 'EditorLM-Pilot-Test' }
[void][IO.Directory]::CreateDirectory($results)
$output = Join-Path $results 'result.json'
$log = Join-Path $results 'setup.log'
try {
  $installer = @(Get-ChildItem -LiteralPath $here -Filter 'EditorLM-Setup-*.exe')
  if ($installer.Count -ne 1) { throw 'Expected one pilot installer' }
  $version = $installer[0].BaseName -replace '^EditorLM-Setup-',''
  $target = Join-Path $env:LOCALAPPDATA 'Programs\EditorLM Desktop'
  if (Test-Path -LiteralPath $target) { throw "Clean installation requires a new test profile" }
  $setup = Start-Process -FilePath $installer[0].FullName -ArgumentList "/SILENT /NORESTART /SUPPRESSMSGBOXES /LOG=`"$log`"" -Wait -PassThru
  if ($setup.ExitCode -ne 0) { throw "Installer returned $($setup.ExitCode)" }
  $product = Join-Path $target "$version\resources\app"
  $runtime = Join-Path $product 'editorlm-runtime'
  foreach ($name in 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
    $original = Get-FileHash -LiteralPath (Join-Path $runtime ('office\System64\' + $name))
    $installed = Get-FileHash -LiteralPath (Join-Path $runtime ('office\program\' + $name))
    if ($installed.Hash -ne $original.Hash) { throw "LibreOffice app-local library differs: $name" }
  }
  & "$runtime\python\python.exe" -I -c 'import docx,pypdf,pypdfium2,openpyxl'
  if ($LASTEXITCODE) { throw 'Bundled Python failed' }
  & "$runtime\python\python.exe" -I (Join-Path $here 'document-runtime.py') $runtime
  if ($LASTEXITCODE) { throw 'Document conversion check failed' }
  & "$runtime\node\node.exe" -e "require('node:sqlite')"
  if ($LASTEXITCODE) { throw 'Bundled Node failed' }
  & "$runtime\pandoc\pandoc.exe" --version
  if ($LASTEXITCODE) { throw 'Pandoc failed' }
  if (!(Test-Path "$runtime\office\program\soffice.exe")) { throw 'Missing Office renderer' }
  $protocolName = Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\Classes\editorlm\Application' -Name ApplicationName
  if ($protocolName -ne 'EditorLM Desktop') { throw 'Wrong browser handoff application name' }
  $entry = (Get-Item 'HKCU:\Software\Classes\editorlm\shell\open\command').GetValue('')
  if (!$entry.Contains("$target\$version\EditorLM.exe")) { throw 'Wrong editor registration' }
  $project = Join-Path $env:TEMP 'clean-editorlm-project'
  New-Item -ItemType Directory -Path $project | Out-Null
  Start-Process "$target\$version\EditorLM.exe" -ArgumentList @('--remote-debugging-port=19247', '--disable-extensions', $project)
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
  exit 1
}
