[Setup]
AppId={{B0FB4598-7FB1-4884-9D7B-BA05A9DDACC7}
AppName=EditorLM Desktop
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\EditorLM Desktop
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.22000
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
DisableReadyMemo=yes
DisableStartupPrompt=yes
DisableFinishedPage=yes
ShowLanguageDialog=no
LanguageDetectionMethod=uilanguage
UsePreviousLanguage=no
OutputDir={#Output}
OutputBaseFilename=EditorLM-Setup-{#Version}
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
SetupIconFile={#Payload}\resources\app\resources\win32\code.ico
UninstallDisplayIcon={app}\EditorLM.exe
CloseApplications=yes
SetupLogging=yes
ChangesAssociations=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "he"; MessagesFile: "compiler:Languages\Hebrew.isl,installer-he.isl"

[Messages]
en.WizardReady=Install EditorLM
en.WizardInstalling=Installing EditorLM
en.InstallingLabel=Please keep this window open. EditorLM will open when installation is complete.

[CustomMessages]
en.FirstAgent=Choose one or more assistants. You can add more in Settings.
en.FirstSetup=Choose Install to set up EditorLM and open your browser to sign in.%n%nConnecting your account sets up the first project with the assistants you choose. Local document processing and semantic search are enabled. Search indexing uses EditorLM credits. Assistant usage is covered by your provider.%n%nRecognition of scanned pages with Microsoft Azure is optional.
en.UpgradeSetup=Choose Install to update EditorLM. Your projects and account settings stay in place. The editor will reopen automatically.
en.OpeningEditor=Opening EditorLM
en.OpeningDetail=Installation is complete. Your workspace will open automatically.
en.InstallProgress=Installing the editor and document tools (%1%%)
en.CloseEditor=EditorLM is still open. Save your work and choose File > Exit in EditorLM. Then click Retry in this window.
en.CheckFailed=EditorLM could not check whether the editor is closed. Close EditorLM and retry Setup.
en.SetupPaused=Installation paused. Close EditorLM and open the downloaded installer again.

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userprograms}\EditorLM Desktop"; Filename: "{app}\EditorLM.exe"; AppUserModelID: "EditorLM.Desktop"

[Registry]
Root: HKCU; Subkey: "Software\Classes\editorlm"; ValueType: string; ValueName: ""; ValueData: "URL:EditorLM Desktop"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\editorlm"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\editorlm\Application"; ValueType: string; ValueName: "ApplicationName"; ValueData: "EditorLM Desktop"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\editorlm\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\EditorLM.exe"" --open-url -- ""%1"""

[Run]
Filename: "{app}\EditorLM.exe"; Flags: nowait; Check: LaunchAfterInstall; BeforeInstall: PrepareEditorLaunch; AfterInstall: ShowEditorLaunch

[Code]
#include "windows-entry-point.iss"

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
begin
  if MaxProgress > 0 then
    WizardForm.StatusLabel.Caption := FmtMessage(CustomMessage('InstallProgress'), [IntToStr(Round(100.0 * CurProgress / MaxProgress))]);
end;
