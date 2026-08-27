#ifndef Version
  #error Version must be supplied by the build script.
#endif
#ifndef RepositoryRoot
  #error RepositoryRoot must be supplied by the build script.
#endif

#ifdef SingleWindowPrototype
  #define InstallerScript "Install-EditorLM-SingleWindow.ps1"
  #define SetupOutputName "EditorLM-SingleWindow-Setup-" + Version
  #define SetupInstruction "VS Code will open one EditorLM window and show live setup progress. Keep that window open until the EditorLM account screen appears."
  #define SetupProgressCaption "Installing EditorLM. Keep the one EditorLM window open until its account screen appears..."
#else
  #define InstallerScript "Install-EditorLM.ps1"
  #define SetupOutputName "EditorLM-Setup-" + Version
  #define SetupInstruction "During setup, VS Code may open and close more than once. Do not close these temporary windows or start working yet. Wait until setup finishes and the final EditorLM window opens."
  #define SetupProgressCaption "Installing EditorLM. VS Code may open and close; wait for the final EditorLM window..."
#endif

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
    'EditorLM also registers and allows its five local Codex tools so they can run without repeated prompts. You can remove them later. These acknowledgements do not authorize a future token purchase.',
    False, False);
  UsageConsentPage.Add('Codex uses my ChatGPT account and is subject to my ChatGPT plan and usage limits.');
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
    '  "schemaVersion": 2,' + #13#10 +
    '  "chatGptAccountAccepted": true,' + #13#10 +
    '  "editorLmTokenCostsAccepted": true,' + #13#10 +
    '  "codexToolsAccepted": true' + #13#10 +
    '}' + #13#10;
  if (not ForceDirectories(StateDirectory)) or
     (not SaveStringToFile(ConsentPath, ConsentJson, False)) then
    RaiseException('EditorLM could not save the required usage consent.');
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  LogPath: String;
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
    if MsgBox('EditorLM installation did not complete.' + #13#10 + #13#10 +
      'The installation log is:' + #13#10 + LogPath + #13#10 + #13#10 +
      'Open the log now?', mbError, MB_YESNO) = IDYES then
      ShellExec('', 'notepad.exe', '"' + LogPath + '"', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
    RaiseException('EditorLM installation failed. See the installation log for details.');
  end;

  WizardForm.ProgressGauge.Style := npbstNormal;
  WizardForm.StatusLabel.Caption := 'EditorLM installation completed.';
end;
