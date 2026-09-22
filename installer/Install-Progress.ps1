# Shared by the worker and its read-only progress supervisor. ASCII for PS 5.1.
function Publish-InstallerStatus {
  param([string]$Message, [string]$DownloadPath = '', [string]$ActivityPath = '', [switch]$Waiting)
  Write-Host $Message
  if (-not $ProgressPath) { return }
  $record = @{
    message = $Message; downloadPath = $DownloadPath; activityPath = $ActivityPath; waiting = [bool]$Waiting
    changed = [DateTime]::UtcNow.ToString('o')
  } | ConvertTo-Json -Compress
  $temporaryStatus = $ProgressPath + '.tmp'
  try {
    [IO.File]::WriteAllText($temporaryStatus, $record, [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($ProgressPath)) { [IO.File]::Replace($temporaryStatus, $ProgressPath, [System.Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($temporaryStatus, $ProgressPath) }
  } catch { Write-Warning 'Live status could not be updated; installation continues. See the installation log.' }
}

function Get-InstallerProgressText {
  param([string]$Message, [int]$ElapsedSeconds, [int]$QuietSeconds, [long]$DownloadBytes = -1, [bool]$Waiting = $false)
  # A heartbeat means the supervisor is alive, not that the worker is advancing.
  $detail = 'Elapsed: {0}m {1}s' -f [int][Math]::Floor($ElapsedSeconds / 60), ($ElapsedSeconds % 60)
  if ($DownloadBytes -ge 0) { $detail += ' | Downloaded: {0:N1} MB' -f ($DownloadBytes / 1MB) }
  if ($Waiting) { $warning = 'Waiting for your action in VS Code. Review any Trust/permission prompt there.' }
  elseif ($QuietSeconds -ge 120) {
    $warning = 'No new log output or download growth for {0}m {1}s. The process is still running; it may be slow or waiting. Open the log to investigate.' -f [int][Math]::Floor($QuietSeconds / 60), ($QuietSeconds % 60)
  } else { $warning = 'Installer process is running. Downloads and silent installers can take several minutes.' }
  # Only trusted status text is sent to the UI, never arbitrary child log lines.
  $safeMessage = ($Message -replace '[\r\n\x00-\x1f]', ' ')
  if ($safeMessage.Length -gt 240) { $safeMessage = $safeMessage.Substring(0, 240) }
  # A separate machine-readable signal lets the wizard yield to Trust prompts.
  # Do not infer focus policy from translated/user-visible status text.
  return @('EDITORLM_STATUS:' + $safeMessage; 'EDITORLM_DETAIL:' + $detail; 'EDITORLM_WARNING:' + $warning; 'EDITORLM_WAITING:' + [int]$Waiting)
}

function Invoke-InstallerMonitor {
  param([string]$InstallerScript, [string]$InstallLog, [switch]$RuntimeOnly)
  $statusPath = Join-Path $env:TEMP ('EditorLM-progress-' + [Guid]::NewGuid().ToString('N') + '.json')
  $arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $InstallerScript + '" -LogPath "' + $InstallLog + '" -ProgressPath "' + $statusPath + '"'
  if ($RuntimeOnly) { $arguments += ' -RuntimeOnly' }
  $worker = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -WindowStyle Hidden -PassThru
  $started = [DateTime]::UtcNow
  $lastActivity = $started
  $lastSignature = ''; $lastLogSize = -1L; $lastDownloadSize = -1L
  $message = 'Starting installation'; $downloadPath = ''; $activityPath = ''; $lastExtraSize = -1L; $waiting = $false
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
            $lastSignature = $state.changed; $lastActivity = $now; $lastDownloadSize = -1L; $lastExtraSize = -1L
          }
        } catch { } # A status read must never interrupt an otherwise valid install.
      }
      $downloadSize = -1L
      try {
        if ($InstallLog -and (Test-Path -LiteralPath $InstallLog)) {
          $size = (Get-Item -LiteralPath $InstallLog).Length
          if ($size -ne $lastLogSize) { $lastActivity = $now; $lastLogSize = $size }
        }
        if ($activityPath -and (Test-Path -LiteralPath $activityPath)) {
          $size = (Get-Item -LiteralPath $activityPath).Length
          if ($size -ne $lastExtraSize) { $lastActivity = $now; $lastExtraSize = $size }
        }
        if ($downloadPath -and (Test-Path -LiteralPath $downloadPath)) {
          $downloadSize = (Get-Item -LiteralPath $downloadPath).Length
          if ($downloadSize -ne $lastDownloadSize) { $lastActivity = $now; $lastDownloadSize = $downloadSize }
        }
      } catch { } # Files may be replaced/deleted between observation and stat.
      Get-InstallerProgressText -Message $message -ElapsedSeconds ([int]($now - $started).TotalSeconds) -QuietSeconds ([int]($now - $lastActivity).TotalSeconds) -DownloadBytes $downloadSize -Waiting $waiting | ForEach-Object { [Console]::WriteLine($_) }
    } until ($completed)
    $worker.WaitForExit()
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
