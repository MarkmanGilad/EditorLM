#ifndef Version
  #error Version must be supplied by the build script.
#endif
#ifndef RepositoryRoot
  #error RepositoryRoot must be supplied by the build script.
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
OutputBaseFilename=EditorLM-Setup-{#Version}
Compression=lzma2/max
SolidCompression=yes
PrivilegesRequired=lowest
Uninstallable=no
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#RepositoryRoot}\release\editorlm-{#Version}.vsix"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\Install-EditorLM.ps1"; DestDir: "{tmp}"; Flags: deleteafterinstall
Source: "{#RepositoryRoot}\installer\python-requirements-runtime.txt"; DestDir: "{tmp}"; Flags: deleteafterinstall

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  LogPath: String;
  Parameters: String;
begin
  if CurStep <> ssPostInstall then
    exit;

  LogPath := ExpandConstant('{localappdata}\EditorLM\logs\install-{#Version}.log');
  WizardForm.StatusLabel.Caption := 'Installing and verifying EditorLM. This may take several minutes...';
  WizardForm.ProgressGauge.Style := npbstMarquee;

  Parameters := '-NoProfile -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{tmp}\Install-EditorLM.ps1') + '" -LogPath "' + LogPath + '"';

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
