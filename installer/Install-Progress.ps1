# Shared by the worker and its read-only progress supervisor. ASCII for PS 5.1.
function Publish-InstallerStatus {
  param([string]$Message, [string]$DownloadPath = '', [string]$ActivityPath = '', [switch]$Waiting, [long]$WindowHandle = 0, [long]$DownloadTotalBytes = -1)
  Write-Host $Message
  if (-not $ProgressPath) { return }
  $record = @{
    message = $Message; downloadPath = $DownloadPath; activityPath = $ActivityPath; waiting = [bool]$Waiting
    downloadTotalBytes = $DownloadTotalBytes
    changed = [DateTime]::UtcNow.ToString('o'); windowHandle = $WindowHandle
  } | ConvertTo-Json -Compress
  $temporaryStatus = $ProgressPath + '.tmp'
  try {
    [IO.File]::WriteAllText($temporaryStatus, $record, [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($ProgressPath)) { [IO.File]::Replace($temporaryStatus, $ProgressPath, [System.Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($temporaryStatus, $ProgressPath) }
  } catch { Write-Warning 'Live status could not be updated; installation continues. See the installation log.' }
}

function Get-InstallerProgressText {
  param([string]$Message, [int]$ElapsedSeconds, [int]$QuietSeconds, [long]$DownloadBytes = -1, [bool]$Waiting = $false, [long]$DownloadTotalBytes = -1, [string]$Component = '')
  # A heartbeat means the supervisor is alive, not that the worker is advancing.
  $detail = 'Elapsed: {0}m {1}s' -f [int][Math]::Floor($ElapsedSeconds / 60), ($ElapsedSeconds % 60)
  if ($DownloadBytes -ge 0) {
    $detail += ' | Downloaded: {0:N1} MB' -f ($DownloadBytes / 1MB)
    if ($DownloadTotalBytes -gt 0 -and $DownloadBytes -le $DownloadTotalBytes) {
      $detail += ' / {0:N1} MB ({1}%)' -f ($DownloadTotalBytes / 1MB), [int][Math]::Floor(100.0 * $DownloadBytes / $DownloadTotalBytes)
    }
  }
  if ($Component) { $detail += ' | Component: ' + $Component }
  if ($Waiting) { $warning = 'ACTION REQUIRED IN VS CODE: Click Restricted Mode, choose Trust, then confirm. Installation continues only after approval.' }
  elseif ($DownloadBytes -ge 0 -and $QuietSeconds -ge 120) {
    $warning = 'Waiting for more download data. Keep this window open; a quiet download does not by itself mean installation has failed.'
  } else { $warning = 'Installation is running. Some steps can take more than 10 minutes. Please keep this window open.' }
  # Only trusted status text is sent to the UI, never arbitrary child log lines.
  $safeMessage = ($Message -replace '[\r\n\x00-\x1f]', ' ')
  if ($safeMessage.Length -gt 240) { $safeMessage = $safeMessage.Substring(0, 240) }
  # A separate machine-readable signal lets the wizard yield to Trust prompts.
  # Do not infer focus policy from translated/user-visible status text.
  return @('EDITORLM_STATUS:' + $safeMessage; 'EDITORLM_DETAIL:' + $detail; 'EDITORLM_WARNING:' + $warning; 'EDITORLM_WAITING:' + [int]$Waiting)
}

# Stream the response that supplies the actual bytes. Do not guess a total or
# make a separate HEAD request (redirects/CDNs can disagree with that request).
function Invoke-InstallerDownload {
  param([string]$Uri, [string]$OutFile, [string]$Message)
  Publish-InstallerStatus -Message $Message
  $response = $null; $inputStream = $null; $outputStream = $null
  try {
    $request = [Net.WebRequest]::Create($Uri)
    $response = $request.GetResponse()
    $total = $response.ContentLength
    # Truncate old attempts before reporting the new response's total.
    $outputStream = [IO.File]::Open($OutFile, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    Publish-InstallerStatus -Message $Message -DownloadPath $OutFile -DownloadTotalBytes $total
    $inputStream = $response.GetResponseStream()
    $buffer = New-Object byte[] 65536
    $received = 0L
    while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $outputStream.Write($buffer, 0, $count)
      $received += $count
    }
    $outputStream.Flush()
    if ($total -ge 0 -and $received -ne $total) { throw 'The download ended before all expected bytes were received.' }
  } finally {
    if ($outputStream) { $outputStream.Dispose() }
    if ($inputStream) { $inputStream.Dispose() }
    if ($response) { $response.Dispose() }
  }
}

function Get-InstallerComponent {
  param([string]$ActivityPath)
  if (-not $ActivityPath) { return '' }
  $prefix = [IO.Path]::GetFileNameWithoutExtension($ActivityPath) + '_'
  try {
    $files = @(Get-ChildItem -LiteralPath ([IO.Path]::GetDirectoryName($ActivityPath)) -File -ErrorAction Stop |
      Where-Object { $_.Name.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and $_.Name -match '_[0-9]+_(core|exe|dev|lib|pip)_JustForMe\.log$' } |
      Sort-Object LastWriteTimeUtc -Descending)
    $completed = 0
    foreach ($file in $files) {
      $tail = Get-Content -LiteralPath $file.FullName -Tail 80 -ErrorAction SilentlyContinue
      if ($tail -match 'Installation success or error status: 0\.|Installation completed successfully') { $completed++ }
    }
    if ($files.Count -gt 0 -and $files[0].Name -match '_[0-9]+_(core|exe|dev|lib|pip)_JustForMe\.log$') {
      $label = @{ core='Python core'; exe='Python interpreter'; dev='Python development files'; lib='Python standard library'; pip='Python package manager' }[$Matches[1]]
      return "$label - $completed components completed"
    }

  } catch { }
  return ''
}

# A vendor bundle can keep its main log quiet while MSI components write sibling
# logs. Track only this explicitly supplied log family, never unrelated temp files.
function Get-InstallerActivitySignature {
  param([string]$ActivityPath)
  if (-not $ActivityPath) { return '' }
  $folder = [IO.Path]::GetDirectoryName($ActivityPath)
  $name = [IO.Path]::GetFileName($ActivityPath)
  $prefix = [IO.Path]::GetFileNameWithoutExtension($ActivityPath) + '_'
  try {
    $files = @(Get-ChildItem -LiteralPath $folder -File -ErrorAction Stop | Where-Object {
      $_.Name -eq $name -or ($_.Name.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -and $_.Extension -eq '.log')
    } | Sort-Object Name)
    return (($files | ForEach-Object { '{0}:{1}:{2}' -f $_.Name, $_.Length, $_.LastWriteTimeUtc.Ticks }) -join '|')
  } catch { return '' }
}

function Invoke-InstallerMonitor {
  param([string]$InstallerScript, [string]$InstallLog, [switch]$RuntimeOnly)
  $statusPath = Join-Path $env:TEMP ('EditorLM-progress-' + [Guid]::NewGuid().ToString('N') + '.json')
  $monitorLog = $InstallLog + '.monitor.log'
  $stdoutLog = $InstallLog + '.stdout.log'
  $stderrLog = $InstallLog + '.stderr.log'
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($InstallLog)) | Out-Null
  [IO.File]::WriteAllText($monitorLog, "EditorLM installation supervisor started.`r`n", [Text.UTF8Encoding]::new($false))
  $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $InstallerScript + '" -LogPath "' + $InstallLog + '" -ProgressPath "' + $statusPath + '"'
  if ($RuntimeOnly) { $arguments += ' -RuntimeOnly' }
  $worker = New-Object System.Diagnostics.Process
  $worker.StartInfo.FileName = Join-Path $PSHOME 'powershell.exe'
  $worker.StartInfo.Arguments = $arguments
  $worker.StartInfo.UseShellExecute = $false
  $worker.StartInfo.CreateNoWindow = $true
  $worker.StartInfo.RedirectStandardOutput = $true
  $worker.StartInfo.RedirectStandardError = $true
  try {
    if (-not $worker.Start()) { throw 'The installation worker could not start.' }
    $stdoutRead = $worker.StandardOutput.ReadToEndAsync()
    $stderrRead = $worker.StandardError.ReadToEndAsync()
  } catch {
    [IO.File]::AppendAllText($monitorLog, "Worker could not start: $($_.Exception.Message)`r`n")
    $worker.Dispose()
    throw
  }
  $started = [DateTime]::UtcNow
  $lastActivity = $started
  $lastSignature = ''; $lastLogSize = -1L; $lastDownloadSize = -1L
  $message = 'Starting installation'; $downloadPath = ''; $activityPath = ''; $lastExtraSignature = ''; $waiting = $false; $windowHandle = 0L; $downloadTotal = -1L
  $completed = $false
  try {
    do {
      $completed = $worker.WaitForExit(1000)
      $now = [DateTime]::UtcNow
      if (Test-Path -LiteralPath $statusPath) {
        try {
          $state = Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json
          if ($state.changed -ne $lastSignature) {
            $message = [string]$state.message; $downloadPath = [string]$state.downloadPath; $waiting = [bool]$state.waiting
            $activityPath = [string]$state.activityPath
            $downloadTotal = -1L
            if ($state.PSObject.Properties['downloadTotalBytes']) { $downloadTotal = [long]$state.downloadTotalBytes }
            if ($state.PSObject.Properties['windowHandle']) { $windowHandle = [long]$state.windowHandle }
            [IO.File]::AppendAllText($monitorLog, ([DateTime]::UtcNow.ToString('o') + ' ' + $message + "`r`n"))
            $lastSignature = $state.changed; $lastActivity = $now; $lastDownloadSize = -1L; $lastExtraSignature = ''
          }
        } catch { } # A status read must never interrupt an otherwise valid install.
      }
      $downloadSize = -1L
      try {
        if ($InstallLog -and (Test-Path -LiteralPath $InstallLog)) {
          $size = (Get-Item -LiteralPath $InstallLog).Length
          if ($size -ne $lastLogSize) { $lastActivity = $now; $lastLogSize = $size }
        }
        $extraSignature = Get-InstallerActivitySignature -ActivityPath $activityPath
        if ($extraSignature -and $extraSignature -ne $lastExtraSignature) {
          $lastActivity = $now; $lastExtraSignature = $extraSignature
          [IO.File]::AppendAllText($monitorLog, ($now.ToString('o') + " Component installation log activity observed.`r`n"))
        }
        if ($downloadPath -and (Test-Path -LiteralPath $downloadPath)) {
          $downloadSize = (Get-Item -LiteralPath $downloadPath).Length
          if ($downloadSize -ne $lastDownloadSize) { $lastActivity = $now; $lastDownloadSize = $downloadSize }
        }
      } catch { } # Files may be replaced/deleted between observation and stat.
      Get-InstallerProgressText -Message $message -ElapsedSeconds ([int]($now - $started).TotalSeconds) -QuietSeconds ([int]($now - $lastActivity).TotalSeconds) -DownloadBytes $downloadSize -DownloadTotalBytes $downloadTotal -Component (Get-InstallerComponent $activityPath) -Waiting $waiting | ForEach-Object { [Console]::WriteLine($_) }
      if ($waiting -and $windowHandle -ne 0) { [Console]::WriteLine('EDITORLM_FOCUS:' + $windowHandle) }
    } until ($completed)
    $worker.WaitForExit()
    [IO.File]::WriteAllText($stdoutLog, $stdoutRead.Result)
    [IO.File]::WriteAllText($stderrLog, $stderrRead.Result)
    [IO.File]::AppendAllText($monitorLog, "Worker exit code: $($worker.ExitCode)`r`n")
    foreach ($capturedLog in @($stdoutLog, $stderrLog)) {
      if ([IO.File]::Exists($capturedLog)) {
        [IO.File]::AppendAllText($monitorLog, "`r`n--- $([IO.Path]::GetFileName($capturedLog)) ---`r`n" + [IO.File]::ReadAllText($capturedLog))
      }
    }
    return $worker.ExitCode
  } finally {
    # Never kill a potentially healthy worker just because observation failed.
    $worker.Dispose()
    if ($completed) {
      foreach ($ownedStatus in @($statusPath, ($statusPath + '.tmp'))) {
        if ([IO.File]::Exists($ownedStatus)) { [IO.File]::Delete($ownedStatus) }
      }
    }
  }
}
