#ifndef Version
  #error Version must be supplied by the build script.
#endif
#ifndef RepositoryRoot
  #error RepositoryRoot must be supplied by the build script.
#endif

#define InstallerScript "Install-EditorLM.ps1"
#define SetupOutputName "EditorLM-Setup-" + Version
#define SetupInstruction "VS Code will open one EditorLM window and show live setup progress. If that window shows Restricted Mode, click Restricted Mode, choose Trust for the window/workspace, and confirm. Setup waits for this approval."
#define SetupProgressCaption "Installing EditorLM. If VS Code shows Restricted Mode, click it and approve Trust..."

[Setup]
AppId=EditorLM
AppName=EditorLM
AppVersion={#Version}
AppPublisher=EditorLM
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CreateAppDir=no
DisableProgramGroupPage=yes
OutputDir={#RepositoryRoot}\release
OutputBaseFilename={#SetupOutputName}
Compression=lzma2/max
SolidCompression=yes
PrivilegesRequired=lowest
Uninstallable=no
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#RepositoryRoot}\installer\install-node-runtime.py"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\node-runtime-manifest.json"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\release\editorlm-{#Version}.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\{#InstallerScript}"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\python-requirements-runtime.txt"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Code]
var
  UsageConsentPage: TInputOptionWizardPage;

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
    'Confirm both usage conditions',
    '{#SetupInstruction}' + #13#10 + #13#10 +
    'Choose your agent and approve its account and connection permissions later in setup. These acknowledgements do not authorize an agent download or a future token purchase.',
    False, False);
  UsageConsentPage.Add('Allow EditorLM local tools, including embedding and semantic search, for my projects. Native agent trust controls still apply.');
  UsageConsentPage.Add('Embeddings and semantic search consume EditorLM tokens; any applicable token charges are paid to EditorLM under my EditorLM plan.');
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
begin
  if CurStep <> ssPostInstall then
    exit;

  { Save consent before VS Code activation so first-run does not ask for the same acknowledgements again. }
  SaveUsageConsent();
  LogPath := ExpandConstant('{localappdata}\EditorLM\logs\install-{#Version}.log');
  WizardForm.StatusLabel.Caption := '{#SetupProgressCaption}';
  WizardForm.ProgressGauge.Style := npbstMarquee;

  Parameters := '-NoProfile -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{tmp}\{#InstallerScript}') + '" -LogPath "' + LogPath + '"';

  if (not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      Parameters, ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ResultCode)) or
      (ResultCode <> 0) then
  begin
    if LoadStringFromFile(LogPath, LogContents) and (Length(LogContents) > 0) then
    begin
      if MsgBox('EditorLM installation did not complete (PowerShell exit code ' +
        IntToStr(ResultCode) + ').' + #13#10 + #13#10 +
        'The installation log is:' + #13#10 + LogPath + #13#10 + #13#10 +
        'Open the log now?', mbError, MB_YESNO) = IDYES then
        ShellExec('', 'notepad.exe', '"' + LogPath + '"', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
      RaiseException('EditorLM installation failed. See the installation log for details.');
    end
    else
    begin
      MsgBox('EditorLM installation did not start correctly (PowerShell exit code ' +
        IntToStr(ResultCode) + ').' + #13#10 + #13#10 +
        'No diagnostic log was written. Do not create the empty log file. ' +
        'Use a newer EditorLM installer or report this installer version.', mbError, MB_OK);
      RaiseException('EditorLM installation failed before diagnostic logging started.');
    end;
  end;

  WizardForm.ProgressGauge.Style := npbstNormal;
  WizardForm.StatusLabel.Caption := 'EditorLM installation completed.';
end;
