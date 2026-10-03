import { createServer } from "node:http";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const helper = resolve("installer/Install-Progress.ps1");
const windows = { skip: process.platform !== "win32" };
function powershell(script: string, env: Record<string, string> = {}) {
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
    encoding: "utf8", timeout: 30_000, windowsHide: true,
    env: { ...process.env, EDITORLM_PROGRESS_HELPER: helper, ...env },
  });
}

test("installer progress distinguishes elapsed time, observed bytes, quiet periods and user waits", windows, () => {
  const result = powershell(`
    $ErrorActionPreference='Stop'
    . $env:EDITORLM_PROGRESS_HELPER
    $active = Get-InstallerProgressText -Message 'Downloading VS Code' -ElapsedSeconds 91 -QuietSeconds 3 -DownloadBytes 10485760
    if ($active[0] -ne 'EDITORLM_STATUS:Downloading VS Code' -or $active[1] -notmatch 'Elapsed: 1m 31s.*10') { throw 'Wrong live progress' }
    if ($active[2] -match 'No new') { throw 'False stall warning' }
    if ($active[3] -ne 'EDITORLM_WAITING:0') { throw 'Wrong automatic-install focus signal' }
    $known = Get-InstallerProgressText -Message 'Downloading' -ElapsedSeconds 2 -QuietSeconds 0 -DownloadBytes 1048576 -DownloadTotalBytes 4194304
    if ($known[1] -notmatch '1[.,]0 MB / 4[.,]0 MB' -or -not $known[1].Contains('(25%)')) { throw 'Incorrect download fraction' }
    if ($active[1] -match '%') { throw 'Invented total for unknown size' }
    $quiet = Get-InstallerProgressText -Message 'Installing Python' -ElapsedSeconds 360 -QuietSeconds 121
    if ($quiet[2] -notmatch 'Installation is running' -or $quiet[2] -match 'No new|investigate|slow or waiting') { throw 'Silent component installation misreported as stalled' }
    $downloadQuiet = Get-InstallerProgressText -Message 'Downloading' -ElapsedSeconds 360 -QuietSeconds 121 -DownloadBytes 1024
    if ($downloadQuiet[2] -notmatch 'Waiting for more download data') { throw 'Missing download status' }
    $waiting = Get-InstallerProgressText -Message 'VS Code approval' -ElapsedSeconds 360 -QuietSeconds 300 -Waiting $true -WaitingReason 'trust'
    if ($waiting[2] -notmatch 'In the EditorLM window:.*Restricted Mode.*Trust' -or $waiting[2] -match 'No new') { throw 'Approval treated as a stall' }
    if ($waiting[3] -ne 'EDITORLM_WAITING:1') { throw 'Missing user-action focus signal' }
    $close = Get-InstallerProgressText -Message 'Waiting to close VS Code' -ElapsedSeconds 31 -QuietSeconds 0 -Waiting $true -WaitingReason 'close-vscode'
    if ($close[2] -notmatch 'Save your work and close ALL VS Code windows.*automatically' -or $close[2] -match 'EditorLM window|Trust|Restricted Mode') { throw 'Wrong close-VS-Code instruction' }
    $setup = Get-InstallerProgressText -Message 'Activating EditorLM' -ElapsedSeconds 1200 -QuietSeconds 1000 -Waiting $true -WaitingReason 'setup'
    if ($setup[2] -notmatch 'Switch to the EditorLM setup window in VS Code.*finish automatically' -or $setup[3] -ne 'EDITORLM_WAITING:1') { throw 'Long setup must keep user-action guidance and yield focus' }
    $generic = Get-InstallerProgressText -Message 'Another user action' -ElapsedSeconds 32 -QuietSeconds 0 -Waiting $true
    if ($generic[2] -match 'Trust|EditorLM window|close ALL') { throw 'Unspecified wait guessed a user action' }
    $unsafe = Get-InstallerProgressText -Message "line1\r\nline2" -ElapsedSeconds 0 -QuietSeconds 0
    if ($unsafe[0] -match '[\r\n]') { throw 'Multiline injection' }
    $stepText = Get-InstallerProgressText -Message 'Installing VS Code' -ElapsedSeconds 10 -QuietSeconds 0 -Step 1 -TotalSteps 13
    if ($stepText[0] -ne 'EDITORLM_STATUS:Step 1 of 13: Installing VS Code') { throw 'Missing numbered installation step' }
    Write-Output 'progress-format-passed'
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /progress-format-passed/);
});

test("real progress supervisor tracks a synthetic worker and preserves its failure exit code", windows, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-progress-"));
  try {
    const worker = join(root, "worker.ps1"), log = join(root, "install.log");
    await fs.writeFile(worker, `param([string]$LogPath, [string]$ProgressPath)
$ErrorActionPreference='Stop'
. $env:EDITORLM_PROGRESS_HELPER
$download = Join-Path (Split-Path -Parent $LogPath) 'download.bin'
[IO.File]::WriteAllBytes($download, (New-Object byte[] 1048576))
Publish-InstallerStatus -Message 'Downloading fixture' -DownloadPath $download
[IO.File]::WriteAllText($LogPath, 'synthetic log only')
Start-Sleep -Milliseconds 2300
Publish-InstallerStatus -Message 'Waiting for windows to close' -WaitingReason 'close-vscode'
Start-Sleep -Milliseconds 1300
Publish-InstallerStatus -Message 'Waiting for fixture approval' -WaitingReason 'trust'
Start-Sleep -Milliseconds 1300
Publish-InstallerStatus -Message 'Resumed automatically'
Start-Sleep -Milliseconds 1300
exit 23
`);
    const result = powershell(`
      $ErrorActionPreference='Stop'
      . $env:EDITORLM_PROGRESS_HELPER
      $code = Invoke-InstallerMonitor -InstallerScript $env:EDITORLM_PROGRESS_WORKER -InstallLog $env:EDITORLM_PROGRESS_LOG
      if ($code -ne 23) { throw "Lost worker failure: $code" }
      Write-Output 'worker-exit-preserved'
    `, { EDITORLM_PROGRESS_WORKER: worker, EDITORLM_PROGRESS_LOG: log });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /EDITORLM_STATUS:Downloading fixture/);
    assert.match(result.stdout, /Downloaded: 1[.,]0 MB/);
    assert.match(result.stdout, /Save your work and close ALL VS Code windows[\s\S]*In the EditorLM window:[\s\S]*Resumed automatically/);
    assert.match(result.stdout, /EDITORLM_WAITING:0/);
    assert.match(result.stdout, /EDITORLM_WAITING:1/);
    assert.match(result.stdout, /worker-exit-preserved/);
    assert.doesNotMatch(result.stdout, /synthetic log only/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("native wizard subscribes to live output and shows a forward-only estimated overall bar", async () => {
  const main = await fs.readFile("installer/Install-EditorLM.ps1", "utf8");
  const definition = await fs.readFile("installer/EditorLM.iss", "utf8");
  assert.match(main, /\$ProgressPreference = 'SilentlyContinue'/);
  assert.match(main, /Publish-InstallerStatus -Message 'Installing VS Code'/);
  assert.match(main, /-OutFile \$setupPath/);
  assert.match(main, /-OutFile \$pythonSetupPath/);
  assert.match(main, /Installing Python.*-ActivityPath \$pythonLog/);
  assert.match(main, /"\/log",/);
  assert.match(main, /-OutFile \$ocrInstallerPath/);
  assert.match(main, /-OutFile \$archivePath/);
  assert.match(main, /if \(\$state.state -eq 'waiting_for_trust'\)[\s\S]*?-Waiting/);
  assert.match(definition, /Install-Progress\.ps1.*DestDir: "\{tmp\}"/);
  assert.match(definition, /ExecAndLogOutput/);
  assert.match(definition, /@InstallerOutput/);
  assert.match(definition, /Open installation log/);
  assert.match(definition, /-Monitor -LogPath/);
  assert.match(definition, /npbstMarquee/);
  assert.match(definition, /WizardForm\.FormStyle := fsStayOnTop;\s*WaitingForUserAction := False;\s*FocusedCodeWindow := False;\s*WizardForm.CancelButton.Enabled := False;\s*try\s*WorkerSucceeded := ExecAndLogOutput/);
  assert.match(definition, /finally\s*WizardForm\.FormStyle := fsNormal;/);
  assert.match(definition, /if \(S = 'EDITORLM_WAITING:1'\) and \(not WaitingForUserAction\) then\s*begin\s*WaitingForUserAction := True;\s*WizardForm\.FormStyle := fsNormal;/);
  assert.match(definition, /else if \(S = 'EDITORLM_WAITING:0'\) and WaitingForUserAction then\s*begin\s*WaitingForUserAction := False;\s*WizardForm\.FormStyle := fsStayOnTop;/);
  assert.match(main, /if \(\(Test-EditorLmActivationTarget \$receipt\) -and \$receipt.activated -eq \$true\) \{\s*Publish-InstallerStatus -Message 'Finishing EditorLM installation'/);
  const logAction = definition.slice(definition.indexOf("procedure OpenInstallLog"), definition.indexOf("procedure LayoutProgressNotice"));
  assert.ok(logAction.indexOf("fsNormal") < logAction.indexOf("ShellExec"), "Opening the log must release the installer's topmost state first");
  const progressAction = definition.slice(definition.indexOf("procedure InstallerOutput"), definition.indexOf("function InitializeSetup"));
  assert.match(progressAction, /if FocusedCodeWindow then ShowWindow\(WizardForm.Handle, SW_MINIMIZE\)/);
  assert.match(progressAction, /ActionNotice.Visible := False;\s*ShowWindow\(WizardForm.Handle, SW_RESTORE\)/);
  assert.match(progressAction, /WaitingForUserAction and \(not FocusedCodeWindow\)/);
  assert.match(progressAction, /FocusedCodeWindow := SetForegroundWindow\(FocusHandle\)/);
  assert.match(progressAction, /ProgressWarning.Font.Color := \$00CC7A00/);
  // D5: a determinate estimated bar replaces the marquee once the supervisor reports it.
  assert.match(progressAction, /Pos\('EDITORLM_PROGRESS:', S\) = 1[\s\S]*?StrToIntDef\(Copy\(S, 19, MaxInt\), -1\)/);
  assert.match(progressAction, /WizardForm\.ProgressGauge\.Style := npbstNormal;\s*WizardForm\.ProgressGauge\.Min := 0;\s*WizardForm\.ProgressGauge\.Max := 1000;/);
  assert.match(progressAction, /if ProgressValue > WizardForm\.ProgressGauge\.Position then/);
  assert.match(definition, /WizardForm\.ProgressGauge\.Position := WizardForm\.ProgressGauge\.Max;\s*WizardForm\.StatusLabel\.Caption := 'EditorLM installation completed\.';/);
  assert.match(definition, /SetupFailed := True;[\s\S]*?ExecAndLogOutput/);
  assert.match(definition, /CurPageID = wpFinished[\s\S]*?SetupFailed/);
  assert.match(definition, /FinishedHeadingLabel.Caption := 'EditorLM installation did not complete'/);
  assert.match(definition, /if SetupFailed then Result := 1 else Result := 0/);
  assert.doesNotMatch(definition.slice(definition.indexOf("procedure CurStepChanged")), /RaiseException/);
  assert.match(main, /before preparing Hebrew support\.' -WaitingReason 'close-vscode'/);
  assert.match(main, /choose Trust, and confirm\.' -WaitingReason 'trust'/);
  assert.doesNotMatch(definition, /Switch to the EditorLM setup window.*#13#10/);
  const layout = definition.slice(definition.indexOf("procedure LayoutProgressNotice"), definition.indexOf("procedure InstallerOutput"));
  assert.match(layout, /ActionInstruction.Caption := ProgressWarning.Caption;/);
  assert.match(layout, /ActionInstruction.AdjustHeight;/);
  assert.match(layout, /ActionNotice.Height := ActionInstruction.Top \+ ActionInstruction.Height/);
  assert.match(layout, /OpenLogButton.Top := ProgressWarning.Top \+ NoticeHeight/);
  const helperSource = await fs.readFile(helper, "utf8");
  assert.match(helperSource, /-EstimatedPermille \$bestPermille/);
  assert.match(helperSource, /elseif \(-not \$waiting\) \{ \$phaseSeconds \+=/);
});

test("estimated overall progress is labelled, forward-only across phases and never reaches 100% early", windows, () => {
  const result = powershell(`
    $ErrorActionPreference='Stop'
    . $env:EDITORLM_PROGRESS_HELPER
    if ((Get-InstallerEstimatedPermille -Step 1 -TotalSteps 13 -PhaseSeconds 0) -ne 0) { throw 'Start must be 0' }
    if ((Get-InstallerEstimatedPermille -Step 1 -TotalSteps 7 -PhaseSeconds 10) -ne -1) { throw 'Unknown catalog must not invent progress' }
    if ((Get-InstallerEstimatedPermille -Step 0 -TotalSteps 13 -PhaseSeconds 10) -ne -1) { throw 'No step must not invent progress' }
    $previous = -1
    for ($step = 1; $step -le 13; $step++) {
      $start = Get-InstallerEstimatedPermille -Step $step -TotalSteps 13 -PhaseSeconds 0
      $mid = Get-InstallerEstimatedPermille -Step $step -TotalSteps 13 -PhaseSeconds 60
      $long = Get-InstallerEstimatedPermille -Step $step -TotalSteps 13 -PhaseSeconds 100000
      if ($start -lt $previous -or $mid -lt $start -or $long -lt $mid) { throw "Not monotonic at step $step" }
      if ($long -gt 990) { throw 'Estimate reached completion before success' }
      $next = if ($step -lt 13) { Get-InstallerEstimatedPermille -Step ($step + 1) -TotalSteps 13 -PhaseSeconds 0 } else { 1000 }
      if ($long -gt $next) { throw "Active phase passed the next phase boundary at step $step" }
      $previous = $long
    }
    $halfDownload = Get-InstallerEstimatedPermille -Step 2 -TotalSteps 13 -PhaseSeconds 0 -DownloadBytes 50 -DownloadTotalBytes 100
    $noDownload = Get-InstallerEstimatedPermille -Step 2 -TotalSteps 13 -PhaseSeconds 0
    if ($halfDownload -le $noDownload) { throw 'Known download bytes must advance the phase' }
    if ((Get-InstallerEstimatedPermille -Step 5 -TotalSteps 5 -PhaseSeconds 100000) -gt 990) { throw 'Runtime repair reached 100% early' }
    $text = Get-InstallerProgressText -Message 'Installing Python' -ElapsedSeconds 30 -QuietSeconds 0 -EstimatedPermille 427
    if (-not $text[1].StartsWith('EDITORLM_DETAIL:Estimated progress: 42% | Elapsed')) { throw 'Estimate is not labelled' }
    if ($text[4] -ne 'EDITORLM_PROGRESS:427') { throw 'Missing wizard progress record' }
    $plain = Get-InstallerProgressText -Message 'Installing Python' -ElapsedSeconds 30 -QuietSeconds 0
    if ($plain.Count -ne 4 -or $plain[1] -match 'Estimated') { throw 'Estimate shown without a known phase' }
    Write-Output 'estimate-passed'
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /estimate-passed/);
});

test("supervisor preserves the actual failure even when no transcript was created", windows, async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "editorlm-missing-transcript-"));
  try {
    const worker = join(root, "worker.ps1"), log = join(root, "install.log");
    await fs.writeFile(worker, `param([string]$LogPath, [string]$ProgressPath)
. $env:EDITORLM_PROGRESS_HELPER
Publish-InstallerStatus -Message 'Extracting and verifying Pandoc'
[Console]::Error.WriteLine('fixture extraction failure')
exit 1
`);
    const result = powershell(`
      . $env:EDITORLM_PROGRESS_HELPER
      $code = Invoke-InstallerMonitor -InstallerScript $env:EDITORLM_PROGRESS_WORKER -InstallLog $env:EDITORLM_PROGRESS_LOG
      if ($code -ne 1) { throw 'Lost failure exit code' }
    `, { EDITORLM_PROGRESS_WORKER: worker, EDITORLM_PROGRESS_LOG: log });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const fallback = await fs.readFile(log + ".monitor.log", "utf8");
    assert.match(fallback, /Extracting and verifying Pandoc/);
    assert.match(fallback, /fixture extraction failure/);
    assert.match(fallback, /Worker exit code: 1/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("component activity includes MSI sibling logs and same-size updates, excludes unrelated installs", windows, () => {
  const result = powershell(`
    $ErrorActionPreference='Stop'
    . $env:EDITORLM_PROGRESS_HELPER
    $root = Join-Path $env:TEMP ('editorlm-activity-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $root | Out-Null
    try {
      $main = Join-Path $root 'python-run.log'
      $child = Join-Path $root 'python-run_003_lib_JustForMe.log'
      if (Get-InstallerActivitySignature $main) { throw 'Missing file reported active' }
      [IO.File]::WriteAllText($main, 'main')
      $filesText = Get-InstallerFileProgress $root
      if ($filesText -notmatch 'Files present: 1 ') { throw 'Incorrect actual file count' }
      if ($filesText -match '%') { throw 'Invented installation percent' }
      $first = Get-InstallerActivitySignature $main
      [IO.File]::WriteAllText((Join-Path $root 'other-run.log'), 'unrelated')
      if ((Get-InstallerActivitySignature $main) -ne $first) { throw 'Unrelated log counted' }
      [IO.File]::WriteAllText($child, 'component')
      if ((Get-InstallerComponent $main) -ne 'Python standard library - 0 components completed') { throw 'Component label missing' }
      [IO.File]::WriteAllText($child, 'Installation success or error status: 0.')
      if ((Get-InstallerComponent $main) -notmatch '1 components completed') { throw 'Completed component not counted' }
      $second = Get-InstallerActivitySignature $main
      if ($second -eq $first) { throw 'Child MSI log ignored' }
      [IO.File]::SetLastWriteTimeUtc($child, [DateTime]::UtcNow.AddSeconds(5))
      if ((Get-InstallerActivitySignature $main) -eq $second) { throw 'Same-size update ignored' }
      Write-Output 'component-log-tracking-passed'
    } finally { Remove-Item -LiteralPath $root -Recurse -Force }
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /component-log-tracking-passed/);
});


test("download streaming reports the response total and replaces old bytes without changing content", windows, () => {
  const result = powershell(`
    $ErrorActionPreference='Stop'
    . $env:EDITORLM_PROGRESS_HELPER
    $root = Join-Path $env:TEMP ('editorlm-download-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $root | Out-Null
    try {
      $source = Join-Path $root 'source.bin'; $dest = Join-Path $root 'target.bin'
      $ProgressPath = Join-Path $root 'progress.json'
      $bytes = New-Object byte[] 150001
      (New-Object Random).NextBytes($bytes)
      [IO.File]::WriteAllBytes($source, $bytes)
      [IO.File]::WriteAllBytes($dest, (New-Object byte[] 200000))
      Invoke-InstallerDownload -Uri ([Uri]$source).AbsoluteUri -OutFile $dest -Message 'Downloading fixture'
      if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($source)) -ne [Convert]::ToBase64String([IO.File]::ReadAllBytes($dest))) { throw 'Corrupt transfer or stale trailing bytes' }
      $status = Get-Content -LiteralPath $ProgressPath -Raw | ConvertFrom-Json
      if ($status.downloadTotalBytes -ne 150001 -or $status.downloadPath -ne $dest) { throw 'Incorrect response total' }
      Write-Output 'download-stream-passed'
    } finally { Remove-Item -LiteralPath $root -Recurse -Force }
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /download-stream-passed/);
});


test("installer download resumes interrupted bytes, restarts ignored ranges and bounds failures", windows, async () => {
  for (const scenario of ["resume", "restart", "exhaust"] as const) {
    const root = await fs.mkdtemp(join(tmpdir(), "editorlm-download-"));
    const output = join(root, "download.bin");
    const original = Buffer.alloc(131072, 42), replacement = Buffer.alloc(98304, 73);
    const requests: { range?: string; validator?: string }[] = [];
    const server = createServer((req, res) => {
      requests.push({ range: req.headers.range, validator: req.headers["if-range"] as string | undefined });
      const drop = requests.length === 1 || scenario === "exhaust";
      const offset = Number(req.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
      const payload = scenario === "restart" && !drop ? replacement : original;
      const resume = scenario !== "restart" && offset > 0;
      res.writeHead(resume ? 206 : 200, {
        "Content-Length": payload.length - (resume ? offset : 0),
        "ETag": scenario === "restart" && !drop ? '"fixture-v2"' : '"fixture-v1"',
        ...(resume ? { "Content-Range": `bytes ${offset}-${payload.length - 1}/${payload.length}` } : {}),
      });
      if (drop) {
        res.write(payload.subarray(offset, offset + 16384));
        setTimeout(() => res.destroy(), 50);
      } else res.end(payload.subarray(resume ? offset : 0));
    });
    try {
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const result = await new Promise<{ code: number | null; text: string }>((resolve, reject) => {
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", `
          $ErrorActionPreference='Stop'
          . $env:EDITORLM_PROGRESS_HELPER
          try { Invoke-InstallerDownload -Uri $env:EDITORLM_TEST_DOWNLOAD_URL -OutFile $env:EDITORLM_TEST_DOWNLOAD_FILE -Message 'Downloading fixture' }
          catch { Write-Output $_.Exception.Message; exit 17 }
        `], { windowsHide: true, env: { ...process.env, EDITORLM_PROGRESS_HELPER: helper,
          EDITORLM_TEST_DOWNLOAD_URL: `http://127.0.0.1:${address.port}/fixture`, EDITORLM_TEST_DOWNLOAD_FILE: output } });
        let text = "";
        child.stdout.on("data", data => { text += data; });
        child.stderr.on("data", data => { text += data; });
        const timer = setTimeout(() => { child.kill(); reject(Error("Download retry test timed out")); }, 25000);
        child.on("error", error => { clearTimeout(timer); reject(error); });
        child.on("close", code => { clearTimeout(timer); resolve({ code, text }); });
      });
      assert.equal(result.code, scenario === "exhaust" ? 17 : 0, result.text);
      assert.equal(requests.length, scenario === "exhaust" ? 3 : 2);
      assert.match(requests[1].range ?? "", /^bytes=[1-9]\d*-$/);
      assert.equal(requests[1].validator, '"fixture-v1"');
      assert.match(result.text, /retry 1 of 2/);
      if (scenario === "exhaust") assert.match(result.text, /Download could not finish after 3 attempts/);
      else assert.deepEqual(await fs.readFile(output), scenario === "restart" ? replacement : original);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});


test("RTL preparation asks to close only actual windows in the targeted VS Code installation", windows, () => {
  const result = powershell(String.raw`
    $ErrorActionPreference='Stop'
    $tree = [System.Management.Automation.Language.Parser]::ParseFile($env:EDITORLM_INSTALLER_SCRIPT, [ref]$null, [ref]$null)
    $fn = $tree.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Wait-ForVsCodeExit'}, $true)
    . ([scriptblock]::Create($fn.Extent.Text))
    function Publish-InstallerStatus { param($Message,$WaitingReason)
      $script:notices += [PSCustomObject]@{message=$Message;reason=$WaitingReason}
    }
    function Start-Sleep { param($Milliseconds) $script:poll++ }
    function Get-Process { param($Name,$ErrorAction)
      if ($script:poll -gt 3) { throw 'Wait did not return when all processes exited' }
      if ($script:scenario -eq 'closed') { return }
      if ($script:scenario -eq 'other') { return [PSCustomObject]@{Path='C:\OtherCode\Code.exe';MainWindowHandle=123} }
      if ($script:scenario -eq 'background') {
        if ($script:poll -eq 0) { return [PSCustomObject]@{Path='C:\Fixture\Code.exe';MainWindowHandle=0} }
        return
      }
      if ($script:poll -lt 2) { return [PSCustomObject]@{Path='C:\Fixture\Code.exe';MainWindowHandle=123} }
      if ($script:poll -eq 2) { return [PSCustomObject]@{Path='C:\Fixture\Code.exe';MainWindowHandle=0} }
    }
    foreach ($case in @('closed','other','background','window')) {
      $script:scenario=$case; $script:poll=0; $script:notices=@()
      Wait-ForVsCodeExit 'C:\Fixture\Code.exe'
      if ($case -in @('closed','other') -and $script:notices.Count -ne 0) { throw 'Spurious close request without target processes' }
      if ($case -eq 'background' -and ($script:notices.Count -ne 1 -or $script:notices[0].reason -or $script:notices[0].message -notmatch 'background processes')) { throw 'No-window process incorrectly asks for user action' }
      if ($case -eq 'window') {
        if ($script:notices.Count -ne 2 -or $script:notices[0].reason -ne 'close-vscode' -or $script:notices[1].reason) { throw 'Window-to-background transition is incorrect or repeated' }
      }
    }
    'window-aware-wait-passed'
  `, { EDITORLM_INSTALLER_SCRIPT: resolve("installer/Install-EditorLM.ps1") });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /window-aware-wait-passed/);
});
