// An Edge download can already be opening when the user clicks it again.
// Claim one installer per Windows session before showing any wizard page.
// Let the OS release the handle at process exit, including on cancellation.
const
  SetupInstanceName = 'Local\EditorLM.Desktop.Setup';
  SetupCaption = 'EditorLM Desktop';
  SetupTopmost = -1;     { HWND_TOPMOST }
  SetupOrdinary = -2;    { HWND_NOTOPMOST }
  SetupOrderFlags = $0213; { SWP_NOOWNERZORDER, NOACTIVATE, NOMOVE, NOSIZE }
  SetupMessageTopmost = $00040000; { MB_TOPMOST }

function CreateSetupInstance(Attributes: LongWord; Owner: Boolean; Name: String): THandle;
  external 'CreateMutexW@kernel32.dll stdcall';
function FindSetupWindow(ClassName, Title: String): HWND;
  external 'FindWindowW@user32.dll stdcall';
function SetupIsMinimized(Window: HWND): Boolean;
  external 'IsIconic@user32.dll stdcall';
function RestoreSetup(Window: HWND; Cmd: Integer): Boolean;
  external 'ShowWindow@user32.dll stdcall';
function ActivateSetup(Window: HWND): Boolean;
  external 'SetForegroundWindow@user32.dll stdcall';

function ShowSetupProgress(Window: HWND; AfterWindow, X, Y, Width, Height: Integer; Flags: Cardinal): Boolean;
  external 'SetWindowPos@user32.dll stdcall';
function FlashSetup(Window: HWND; Invert: Boolean): Boolean;
  external 'FlashWindow@user32.dll stdcall';

function InitializeSetup: Boolean;
var Window: HWND; Instance: THandle; ErrorCode: LongInt;
begin
  Instance := CreateSetupInstance(0, False, SetupInstanceName);
  ErrorCode := DLLGetLastError;
  Result := (Instance <> 0) and (ErrorCode <> 183); { ERROR_ALREADY_EXISTS }
  if Result then Exit;
  if Instance = 0 then begin
    if not WizardSilent then MsgBox(SysErrorMessage(ErrorCode), mbError, MB_OK or SetupMessageTopmost);
    Exit;
  end;
  Log('Another EditorLM setup is already running.');
  if WizardSilent then Exit;
  Window := FindSetupWindow('TWizardForm', SetupCaption);
  if Window <> 0 then begin
    if SetupIsMinimized(Window) then RestoreSetup(Window, 9); { SW_RESTORE }
    ActivateSetup(Window);
  end;
end;

procedure InitializeWizard;
begin
  WizardForm.Caption := SetupCaption;
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  { Nothing has been installed on the Ready page. Keep Inno's confirmation
    when the installer is already changing files. }
  if CurPageID = wpReady then Confirm := False;
end;

// One stable executable path. Retain old folders and user data; refresh only
// existing links whose target is an EditorLM executable directly under {app}.
function IsVersionDirectory(const Value: String): Boolean;
var I, Dots, Digits: Integer;
begin
  Result := False;
  Dots := 0; Digits := 0;
  for I := 1 to Length(Value) do begin
    if Value[I] = '.' then begin
      if Digits = 0 then Exit;
      Dots := Dots + 1; Digits := 0;
    end else if (Value[I] >= '0') and (Value[I] <= '9') then begin
      Digits := Digits + 1;
      if Digits > 8 then Exit;
    end else Exit;
  end;
  Result := (Dots = 2) and (Digits > 0);
end;

function IsOwnedEditor(const Target: String): Boolean;
var Folder, Root: String;
begin
  Root := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  Folder := ExtractFileDir(Target);
  Result := (CompareText(ExtractFileName(Target), 'EditorLM.exe') = 0) and
    ((CompareText(Folder, Root) = 0) or
     ((CompareText(ExtractFileDir(Folder), Root) = 0) and IsVersionDirectory(ExtractFileName(Folder))));
end;

function CheckEditorClosed: String;
var Locator, Services, Processes, Process: Variant; I: Integer;
begin
  Result := '';
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Services := Locator.ConnectServer('.', 'root\cimv2');
    Processes := Services.ExecQuery('SELECT ExecutablePath FROM Win32_Process WHERE Name = ''EditorLM.exe''');
    for I := 0 to Processes.Count - 1 do begin
      Process := Processes.ItemIndex(I);
      if not VarIsNull(Process.ExecutablePath) then
        if IsOwnedEditor(Process.ExecutablePath) then begin
          Result := CustomMessage('CloseEditor');
          Exit;
        end;
    end;
  except
    Result := CustomMessage('CheckFailed');
  end;
end;

function InAppUpdate: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:EDITORLMUPDATE|0}') = '1');
end;

function LaunchAfterInstall: Boolean;
begin
  Result := (not WizardSilent) or InAppUpdate;
end;

{ WizardSilent is true for both /SILENT and /VERYSILENT. Inno shows
  the in-app /SILENT wizard before calling PrepareToInstall. }
function InteractiveSetup: Boolean;
begin
  Result := (not WizardSilent) or (InAppUpdate and WizardForm.Visible);
end;

var
  OpenSignIn, SetupPinned: Boolean;
  CodexBox, ClaudeBox, CopilotBox: TNewCheckBox;

function SelectedAgents: String;
begin
  Result := '';
  if CodexBox.Checked then Result := 'openai.chatgpt';
  if ClaudeBox.Checked then begin
    if Result <> '' then Result := Result + ',';
    Result := Result + 'anthropic.claude-code';
  end;
  if CopilotBox.Checked then begin
    if Result <> '' then Result := Result + ',';
    Result := Result + 'github.copilot-chat';
  end;
end;

procedure AgentChanged(Sender: TObject);
begin
  WizardForm.NextButton.Enabled := SelectedAgents <> '';
end;

function AddAgent(Caption: String; Index, RowTop: Integer): TNewCheckBox;
var Cell: Integer;
begin
  Cell := WizardForm.ReadyLabel.Width div 3;
  Result := TNewCheckBox.Create(WizardForm);
  Result.Parent := WizardForm.ReadyPage;
  Result.Left := WizardForm.ReadyLabel.Left + Index * Cell;
  Result.Top := RowTop;
  Result.Width := Cell - ScaleX(2);
  Result.Height := ScaleY(22);
  Result.Caption := Caption;
end;

{ Use the existing Ready page. Do not add a wizard step or change upgrades. }
procedure ShowFirstAgent;
var LabelText: TNewStaticText;
begin
  if CodexBox <> nil then begin AgentChanged(nil); Exit; end;
  LabelText := TNewStaticText.Create(WizardForm);
  LabelText.Parent := WizardForm.ReadyPage;
  LabelText.Left := WizardForm.ReadyLabel.Left;
  LabelText.Top := WizardForm.ReadyLabel.Top + WizardForm.ReadyLabel.Height + ScaleY(12);
  LabelText.Width := WizardForm.ReadyLabel.Width;
  LabelText.AutoSize := False;
  LabelText.WordWrap := True;
  LabelText.Caption := CustomMessage('FirstAgent');
  WizardForm.AdjustLabelHeight(LabelText);
  CodexBox := AddAgent('Codex (ChatGPT)', 0, LabelText.Top + LabelText.Height + ScaleY(5));
  ClaudeBox := AddAgent('Claude Code', 1, CodexBox.Top);
  CopilotBox := AddAgent('Copilot (GitHub)', 2, CodexBox.Top);
  CodexBox.Checked := True;
  CodexBox.OnClick := @AgentChanged;
  ClaudeBox.OnClick := @AgentChanged;
  CopilotBox.OnClick := @AgentChanged;
  LabelText.FocusControl := CodexBox;
end;

function SetProcessHint(Name, Value: String): Boolean;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

function IsFirstSetup: Boolean;
begin
  // Read {app} on the Ready page, after the destination has been set.
  Result := not WizardSilent and
    not FileExists(ExpandConstant('{app}\EditorLM.exe')) and
    not FileExists(ExpandConstant('{userappdata}\EditorLM\desktop-account.bin')) and
    not RegKeyExists(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{B0FB4598-7FB1-4884-9D7B-BA05A9DDACC7}_is1');
end;

{ Set z-order only at page transitions. Windows keeps keyboard focus and
  decides when to show the wizard. Never restore a minimized wizard here. }
procedure PresentSetup;
begin
  if not InteractiveSetup then Exit;
  if SetupIsMinimized(WizardForm.Handle) then Exit;
  if ShowSetupProgress(WizardForm.Handle, SetupTopmost, 0, 0, 0, 0, SetupOrderFlags) then
    SetupPinned := True
  else begin
    Log('Could not keep the setup wizard above other windows.');
    if WizardForm.Visible then FlashSetup(WizardForm.Handle, True);
  end;
end;

procedure ReleaseSetup;
begin
  if not SetupPinned then Exit;
  if ShowSetupProgress(WizardForm.Handle, SetupOrdinary, 0, 0, 0, 0, SetupOrderFlags) then
    SetupPinned := False
  else Log('Could not release the setup window order.');
end;

procedure DeinitializeSetup;
begin
  ReleaseSetup;
end;

procedure SetupSystemTime(var Ticks: Int64);
  external 'GetSystemTimeAsFileTime@kernel32.dll stdcall';

procedure MarkEditorLaunch;
var Ticks: Int64;
begin
  { One timing hint only. No wall clock is written to the application log. }
  SetupSystemTime(Ticks);
  SetProcessHint('EDITORLM_SETUP_LAUNCH_MS', IntToStr((Ticks div 10000) - 11644473600000));
end;

{ The executable is already running. Cover the cold start in this wizard
  until the account page has a window. The title is only a display hint,
  never proof of login, component activation or chat readiness. }
procedure ShowEditorLaunch;
var Page: TOutputMarqueeProgressWizardPage; Attempt: Integer;
begin
  if not InteractiveSetup or SetupIsMinimized(WizardForm.Handle) then Exit;
  try
    Page := CreateOutputMarqueeProgressPage(CustomMessage('OpeningEditor'), '');
    Page.SetText(CustomMessage('OpeningDetail'), '');
    Page.Show;
    try
      for Attempt := 1 to 150 do begin
        if SetupIsMinimized(WizardForm.Handle) then Break;
        if FindWindowByWindowName('חשבון EditorLM Desktop') <> 0 then begin
          Log('EditorLM startup window detected.');
          Exit;
        end;
        Page.Animate;
        Sleep(80);
      end;
      Log('EditorLM startup display ended without a window signal.');
    finally
      Page.Hide;
    end;
  except
    Log('EditorLM startup display unavailable.');
  end;
end;

procedure PrepareEditorLaunch;
begin
  { [Run] starts the editor before ssPostInstall. }
  ReleaseSetup;
  { An ephemeral hint to open the browser, never proof of consent or access.
    A failure to pass the hint leaves the normal sign-in button available. }
  if OpenSignIn then SetProcessHint('EDITORLM_SETUP_SIGN_IN', '1')
  else SetProcessHint('EDITORLM_SETUP_SIGN_IN', '0');
  if OpenSignIn and (CodexBox <> nil) then
    SetProcessHint('EDITORLM_SETUP_AGENTS', SelectedAgents)
  else SetProcessHint('EDITORLM_SETUP_AGENTS', '');
  if InAppUpdate then SetProcessHint('EDITORLM_SETUP_UPDATED', '1')
  else SetProcessHint('EDITORLM_SETUP_UPDATED', '0');
  MarkEditorLaunch;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpReady) and not WizardSilent then begin
    OpenSignIn := IsFirstSetup;
    if OpenSignIn then WizardForm.ReadyLabel.Caption := CustomMessage('FirstSetup')
    else WizardForm.ReadyLabel.Caption := CustomMessage('UpgradeSetup');
    WizardForm.AdjustLabelHeight(WizardForm.ReadyLabel);
    if OpenSignIn then ShowFirstAgent;
    PresentSetup;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var Attempt: Integer;
begin
  { The editor may still be closing. Keep the visible update above it. }
  if InAppUpdate then PresentSetup;
  Result := CheckEditorClosed;
  { The updater opens Setup, then requests a normal exit. Let a closing
    editor release its files before asking the user to retry. Never force it. }
  if LaunchAfterInstall then
    for Attempt := 1 to 20 do begin
      if Result <> CustomMessage('CloseEditor') then Break;
      Sleep(300);
      Result := CheckEditorClosed;
    end;
  while Result <> '' do begin
    Log('EditorLM setup paused: ' + Result);
    if not InteractiveSetup then Exit;
    if MsgBox(Result, mbInformation, MB_RETRYCANCEL or SetupMessageTopmost) <> IDRETRY then begin
      Result := CustomMessage('SetupPaused');
      Exit;
    end;
    Result := CheckEditorClosed;
  end;
end;

procedure RefreshOwnedShortcuts(const Folder: String);
var Find: TFindRec; Shell, Link: Variant; FileName, OldTarget, OldFolder, Icon: String;
begin
  if not FindFirst(AddBackslash(Folder) + '*.lnk', Find) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    repeat
      if Find.Attributes and FILE_ATTRIBUTE_DIRECTORY = 0 then begin
        FileName := AddBackslash(Folder) + Find.Name;
        try
          Link := Shell.CreateShortcut(FileName);
          OldTarget := Link.TargetPath;
          if IsOwnedEditor(OldTarget) and (CompareText(OldTarget, ExpandConstant('{app}\EditorLM.exe')) <> 0) then begin
            OldFolder := ExtractFileDir(OldTarget);
            Icon := Link.IconLocation;
            Link.TargetPath := ExpandConstant('{app}\EditorLM.exe');
            if CompareText(Link.WorkingDirectory, OldFolder) = 0 then
              Link.WorkingDirectory := ExpandConstant('{app}');
            if CompareText(Copy(Icon, 1, Length(AddBackslash(OldFolder))), AddBackslash(OldFolder)) = 0 then
              Link.IconLocation := AddBackslash(ExpandConstant('{app}')) + Copy(Icon, Length(AddBackslash(OldFolder)) + 1, Length(Icon));
            // Arguments, description, hotkey, window style and pin membership stay intact.
            Link.Save;
            Log('Updated an existing EditorLM shortcut to the stable entry point.');
          end;
        except
          Log('An existing shortcut could not be refreshed; the Start Menu entry remains available.');
        end;
      end;
    until not FindNext(Find);
  finally FindClose(Find); end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then PresentSetup;
  if CurStep = ssPostInstall then begin
    RefreshOwnedShortcuts(ExpandConstant('{userappdata}\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'));
    RefreshOwnedShortcuts(ExpandConstant('{userdesktop}'));
  end;
end;
