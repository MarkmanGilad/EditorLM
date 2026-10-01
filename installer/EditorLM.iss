#ifndef Version
  #error Version must be supplied by the build script.
#endif
#ifndef RepositoryRoot
  #error RepositoryRoot must be supplied by the build script.
#endif

#define InstallerScript "Install-EditorLM.ps1"
#define SetupOutputName "EditorLM-Setup-" + Version
#define SetupInstruction "Follow progress in this installer. VS Code opens in the background while setup prepares EditorLM. When setup asks you to continue in VS Code, review any Restricted Mode / Trust prompt there."
#define SetupProgressCaption "Installing EditorLM. Follow progress here; setup will tell you when to continue in VS Code."

[Setup]
AppId=EditorLM
AppName=EditorLM
AppVersion={#Version}
AppPublisher=EditorLM
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CreateAppDir=no
DisableProgramGroupPage=yes
OutputDir={#RepositoryRoot}\release\candidates
OutputBaseFilename={#SetupOutputName}
Compression=lzma2/max
SolidCompression=yes
PrivilegesRequired=lowest
Uninstallable=no
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#RepositoryRoot}\installer\prepare-print.cjs"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\prepare-print-vsix.py"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\verify-installed-vsix.py"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\copilot-rtl\editorlm-copilot-rtl-2.3.1.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\vendor\copilot-rtl\*"; DestDir: "{tmp}\copilot-rtl"; Flags: deleteafterinstall recursesubdirs createallsubdirs
Source: "{#RepositoryRoot}\release\rtf-editor\editorlm-rtf-3.3.8.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\office-viewer\editorlm-office-0.86.5.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\email-reader\editorlm-email-0.2.7.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\install-node-runtime.py"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\node-runtime-manifest.json"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\candidates\editorlm-{#Version}.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\{#InstallerScript}"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\Install-Progress.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\python-requirements-runtime.txt"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Code]
const
  SW_RESTORE = 9;
  SW_MINIMIZE = 6;
var
  UsageConsentPage: TInputOptionWizardPage;
  ProgressDetail: TNewStaticText;
  ProgressWarning: TNewStaticText;
  OpenLogButton: TNewButton;
  ActiveInstallLog: String;
  SetupFailed: Boolean;
  WaitingForVsCode: Boolean;
  FocusedCodeWindow: Boolean;
  TrustNotice: TPanel;
  TrustInstruction: TNewStaticText;

function SetForegroundWindow(hWnd: HWND): Boolean;
  external 'SetForegroundWindow@user32.dll stdcall';
function ShowWindow(hWnd: HWND; nCmdShow: Integer): Boolean;
  external 'ShowWindow@user32.dll stdcall';
function EnableWindow(hWnd: HWND; Enable: Boolean): Boolean;
  external 'EnableWindow@user32.dll stdcall';

function AvailableInstallLog(): String;
begin
  Result := ActiveInstallLog;
  if FileExists(ActiveInstallLog + '.monitor.log') then
    Result := ActiveInstallLog + '.monitor.log';
end;

procedure OpenInstallLog(Sender: TObject);
var Code: Integer;
begin
  { Let the explicitly opened log remain readable above the installer. }
  WizardForm.FormStyle := fsNormal;
  if FileExists(AvailableInstallLog()) then
  begin
    if not ShellExec('', 'notepad.exe', '"' + AvailableInstallLog() + '"', '', SW_SHOWNORMAL, ewNoWait, Code) then
      MsgBox('Could not open Notepad. Open this log manually:' + #13#10 + AvailableInstallLog(), mbError, MB_OK);
  end
  else
    MsgBox('The installation log has not been created yet.', mbInformation, MB_OK);
end;

procedure InstallerOutput(const S: String; const Error, FirstLine: Boolean);
var FocusHandle: HWND;
    ProgressValue: Integer;
begin
  { Waiting Exec disables the wizard; keep the log action usable without allowing cancellation mid-install. }
  EnableWindow(WizardForm.Handle, True);
  WizardForm.CancelButton.Enabled := False;
  if Error then
  begin
    ProgressWarning.Caption := 'Live reporting was interrupted. Check the installation log; this does not confirm an installation failure.';
    exit;
  end;
  if Pos('EDITORLM_STATUS:', S) = 1 then
    WizardForm.StatusLabel.Caption := Copy(S, 17, MaxInt)
  else if Pos('EDITORLM_DETAIL:', S) = 1 then
    ProgressDetail.Caption := Copy(S, 17, MaxInt)
  else if Pos('EDITORLM_WARNING:', S) = 1 then
    ProgressWarning.Caption := Copy(S, 18, MaxInt)
  else if Pos('EDITORLM_PROGRESS:', S) = 1 then
  begin
    { Estimated overall progress in permille; the bar only moves forward. }
    ProgressValue := StrToIntDef(Copy(S, 19, MaxInt), -1);
    if (ProgressValue >= 0) and (ProgressValue <= 1000) then
    begin
      if WizardForm.ProgressGauge.Style <> npbstNormal then
      begin
        WizardForm.ProgressGauge.Style := npbstNormal;
        WizardForm.ProgressGauge.Min := 0;
        WizardForm.ProgressGauge.Max := 1000;
        WizardForm.ProgressGauge.Position := 0;
      end;
      if ProgressValue > WizardForm.ProgressGauge.Position then
        WizardForm.ProgressGauge.Position := ProgressValue;
    end;
  end;
  { Yield when user action is needed; never repeatedly steal keyboard focus. }
  if (S = 'EDITORLM_WAITING:1') and (not WaitingForVsCode) then
  begin
    WaitingForVsCode := True;
    WizardForm.FormStyle := fsNormal;
    FocusedCodeWindow := False;
    ProgressWarning.Font.Color := $00CC7A00;
    ProgressWarning.Font.Style := [fsBold];
    TrustNotice.Visible := True;
    { No guessed window handle: keep manual switching and the log accessible. }
  end
  else if (S = 'EDITORLM_WAITING:0') and WaitingForVsCode then
  begin
    WaitingForVsCode := False;
    WizardForm.FormStyle := fsStayOnTop;
    ProgressWarning.Font.Color := clWindowText;
    ProgressWarning.Font.Style := [];
    TrustNotice.Visible := False;
    ShowWindow(WizardForm.Handle, SW_RESTORE);
    SetForegroundWindow(WizardForm.Handle);
  end;
  if (Pos('EDITORLM_FOCUS:', S) = 1) and WaitingForVsCode and (not FocusedCodeWindow) then
  begin
    FocusHandle := StrToIntDef(Copy(S, 16, MaxInt), 0);
    if FocusHandle <> 0 then
    begin
      ShowWindow(FocusHandle, SW_RESTORE);
      FocusedCodeWindow := SetForegroundWindow(FocusHandle);
      if FocusedCodeWindow then ShowWindow(WizardForm.Handle, SW_MINIMIZE);
    end;
  end;
  WizardForm.Refresh;
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  if WizardSilent then
  begin
    Log('EditorLM rejected a silent installation because usage consent requires two interactive acknowledgements.');
    MsgBox('Silent installation is not supported because EditorLM requires two usage acknowledgements.' + #13#10 + #13#10 +
      'Run the installer normally and select both acknowledgement boxes.', mbError, MB_OK);
    Result := False;
  end;
end;

procedure InitializeWizard();
begin
  UsageConsentPage := CreateInputOptionPage(wpWelcome,
    'Before installing EditorLM',
    'Please accept both conditions to continue',
    '{#SetupInstruction}' + #13#10 + #13#10 +
    'You will choose your AI assistant later. These conditions do not approve an assistant download or a future token purchase.',
    False, False);
  UsageConsentPage.Add('Allow EditorLM local tools, including embedding and semantic search, for my projects. Native agent trust controls still apply.');
  UsageConsentPage.Add('Embeddings and semantic search consume EditorLM tokens; any applicable token charges are paid to EditorLM under my EditorLM plan.');

  WizardForm.ProgressGauge.Top := WizardForm.ProgressGauge.Top + ScaleY(18);

  ProgressDetail := TNewStaticText.Create(WizardForm);
  ProgressDetail.Parent := WizardForm.InstallingPage;
  ProgressDetail.Left := WizardForm.ProgressGauge.Left;
  ProgressDetail.Top := WizardForm.ProgressGauge.Top + WizardForm.ProgressGauge.Height + ScaleY(12);
  ProgressDetail.Width := WizardForm.ProgressGauge.Width;
  ProgressDetail.Height := ScaleY(30);
  ProgressDetail.AutoSize := False;
  ProgressDetail.WordWrap := True;
  ProgressWarning := TNewStaticText.Create(WizardForm);
  ProgressWarning.Parent := WizardForm.InstallingPage;
  ProgressWarning.Left := ProgressDetail.Left;
  ProgressWarning.Top := ProgressDetail.Top + ProgressDetail.Height + ScaleY(6);
  ProgressWarning.Width := ProgressDetail.Width;
  ProgressWarning.Height := ScaleY(65);
  ProgressWarning.AutoSize := False;
  ProgressWarning.WordWrap := True;
  TrustNotice := TPanel.Create(WizardForm);
  TrustNotice.Parent := WizardForm.InstallingPage;
  TrustNotice.Left := ProgressWarning.Left;
  TrustNotice.Top := ProgressWarning.Top;
  TrustNotice.Width := ProgressWarning.Width;
  TrustNotice.Height := ProgressWarning.Height;
  TrustNotice.Color := $00FFD478;
  TrustNotice.BevelOuter := bvNone;
  TrustNotice.Visible := False;
  TrustInstruction := TNewStaticText.Create(WizardForm);
  TrustInstruction.Parent := TrustNotice;
  TrustInstruction.Left := ScaleX(12);
  TrustInstruction.Top := ScaleY(6);
  TrustInstruction.Width := TrustNotice.Width - ScaleX(24);
  TrustInstruction.Height := TrustNotice.Height - ScaleY(12);
  TrustInstruction.AutoSize := False;
  TrustInstruction.WordWrap := True;
  TrustInstruction.Font.Size := 16;
  TrustInstruction.Font.Style := [fsBold];
  TrustInstruction.Font.Color := $00402B08;
  TrustInstruction.Caption := 'Switch to the EditorLM setup window' + #13#10 + 'Follow the instructions shown above';
  OpenLogButton := TNewButton.Create(WizardForm);
  OpenLogButton.Parent := WizardForm.InstallingPage;
  OpenLogButton.Left := ProgressDetail.Left;
  OpenLogButton.Top := ProgressWarning.Top + ProgressWarning.Height + ScaleY(8);
  OpenLogButton.Width := ScaleX(140);
  OpenLogButton.Height := ScaleY(25);
  OpenLogButton.Caption := 'Open installation log';
  OpenLogButton.OnClick := @OpenInstallLog;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = UsageConsentPage.ID) and
     ((not UsageConsentPage.Values[0]) or (not UsageConsentPage.Values[1])) then
  begin
    MsgBox('Select both boxes to install EditorLM.', mbInformation, MB_OK);
    Result := False;
  end;
end;

procedure SaveUsageConsent();
var
  StateDirectory: String;
  ConsentPath: String;
  ConsentJson: String;
begin
  StateDirectory := ExpandConstant('{localappdata}\EditorLM\state');
  ConsentPath := StateDirectory + '\usage-consent.json';
  ConsentJson := '{' + #13#10 +
    '  "schemaVersion": 3,' + #13#10 +
    '  "localToolsAccepted": true,' + #13#10 +
    '  "editorLmTokenCostsAccepted": true,' + #13#10 +
    '  "hosts": {}' + #13#10 +
    '}' + #13#10;
  if (not ForceDirectories(StateDirectory)) or
     (not SaveStringToFile(ConsentPath, ConsentJson, False)) then
    RaiseException('EditorLM could not save the required usage consent.');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  LogPath: String;
  LogContents: AnsiString;
  Parameters: String;
  WorkerSucceeded: Boolean;
begin
  if CurStep <> ssPostInstall then
    exit;

  { Save consent before VS Code activation so first-run does not ask for the same acknowledgements again. }
  SetupFailed := True;
  SaveUsageConsent();
  LogPath := ExpandConstant('{localappdata}\EditorLM\logs\install-{#Version}.log');
  ActiveInstallLog := LogPath;
  { Long step names and action instructions must remain visible above the bar. }
  WizardForm.FilenameLabel.Visible := False;
  WizardForm.StatusLabel.AutoSize := False;
  WizardForm.StatusLabel.WordWrap := True;
  WizardForm.StatusLabel.Height := WizardForm.ProgressGauge.Top - WizardForm.StatusLabel.Top - ScaleY(4);
  WizardForm.StatusLabel.Caption := '{#SetupProgressCaption}';
  WizardForm.ProgressGauge.Style := npbstMarquee;

  Parameters := '-NoProfile -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{tmp}\{#InstallerScript}') + '" -Monitor -LogPath "' + LogPath + '"';

  { VS Code must create its profile early. Keep progress above that window
    until the worker needs user action, the user opens the log, or we finish. }
  WizardForm.FormStyle := fsStayOnTop;
  WaitingForVsCode := False;
  FocusedCodeWindow := False;
  WizardForm.CancelButton.Enabled := False;
  try
    WorkerSucceeded := ExecAndLogOutput(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      Parameters, ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ResultCode, @InstallerOutput);
  finally
    WizardForm.FormStyle := fsNormal;
    ShowWindow(WizardForm.Handle, SW_RESTORE);
  end;
  if (not WorkerSucceeded) or (ResultCode <> 0) then
  begin
    LogPath := AvailableInstallLog();
    if LoadStringFromFile(LogPath, LogContents) and (Length(LogContents) > 0) then
    begin
      if MsgBox('EditorLM installation did not complete (PowerShell exit code ' +
        IntToStr(ResultCode) + ').' + #13#10 + #13#10 +
        'The installation log is:' + #13#10 + LogPath + #13#10 + #13#10 +
        'Open the log now?', mbError, MB_YESNO) = IDYES then
        ShellExec('', 'notepad.exe', '"' + LogPath + '"', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
      Exit;
    end
    else
    begin
      MsgBox('EditorLM installation did not complete (PowerShell exit code ' +
        IntToStr(ResultCode) + ').' + #13#10 + #13#10 +
        'The diagnostic log could not be read.' + #13#10 +
        'Last reported step: ' + WizardForm.StatusLabel.Caption + #13#10 +
        'Expected log: ' + LogPath, mbError, MB_OK);
      Exit;
    end;
  end;

  SetupFailed := False;
  WizardForm.ProgressGauge.Style := npbstNormal;
  WizardForm.ProgressGauge.Position := WizardForm.ProgressGauge.Max;
  WizardForm.StatusLabel.Caption := 'EditorLM installation completed.';
  ProgressWarning.Caption := 'Continue in the EditorLM window in VS Code.';
end;


procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and SetupFailed then
  begin
    WizardForm.FinishedHeadingLabel.Caption := 'EditorLM installation did not complete';
    WizardForm.FinishedLabel.Caption := 'Close this wizard and run setup again. Completed components can be reused.' + #13#10 + #13#10 +
      'The installation log is:' + #13#10 + AvailableInstallLog();
  end;
end;

function GetCustomSetupExitCode(): Integer;
begin
  if SetupFailed then Result := 1 else Result := 0;
end;
