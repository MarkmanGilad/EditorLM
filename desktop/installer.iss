[Setup]
AppId={{B0FB4598-7FB1-4884-9D7B-BA05A9DDACC7}
AppName=EditorLM Desktop (Internal Pilot)
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\EditorLM Desktop
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.26200
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableFinishedPage=yes
OutputDir={#Output}
OutputBaseFilename=EditorLM-Setup-{#Version}
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
SetupIconFile={#Payload}\resources\app\resources\win32\code.ico
UninstallDisplayIcon={app}\{#Version}\EditorLM.exe
CloseApplications=yes
ChangesAssociations=yes

[Files]
Source: "{#Payload}\*"; DestDir: "{app}\{#Version}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userprograms}\EditorLM Desktop"; Filename: "{app}\{#Version}\EditorLM.exe"

[Registry]
Root: HKCU; Subkey: "Software\Classes\editorlm"; ValueType: string; ValueName: ""; ValueData: "URL:EditorLM Desktop"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\editorlm"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\editorlm\Application"; ValueType: string; ValueName: "ApplicationName"; ValueData: "EditorLM Desktop"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\editorlm\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#Version}\EditorLM.exe"" ""%1"""

[Run]
Filename: "{app}\{#Version}\EditorLM.exe"; Flags: nowait skipifsilent

[Code]
procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
begin
  if MaxProgress > 0 then
    WizardForm.StatusLabel.Caption := Format('Installing the editor and document tools (%d%%)', [Round(100.0 * CurProgress / MaxProgress)]);
end;
