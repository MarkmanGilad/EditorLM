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
DisableFinishedPage=yes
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
Filename: "{app}\EditorLM.exe"; Flags: nowait; Check: LaunchAfterInstall

[Code]
#include "windows-entry-point.iss"

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
begin
  if MaxProgress > 0 then
    WizardForm.StatusLabel.Caption := Format('Installing the editor and document tools (%d%%)', [Round(100.0 * CurProgress / MaxProgress)]);
end;
