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
          Result := 'EditorLM is still open. Save your work and choose File > Exit in EditorLM. Then click Retry in this dialog.';
          Exit;
        end;
    end;
  except
    Result := 'EditorLM could not check whether the editor is closed. Close EditorLM and retry Setup.';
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

procedure CurPageChanged(CurPageID: Integer);
begin
  { Legacy shells and standalone downloads still need one visible confirmation. }
  if (CurPageID = wpReady) and not WizardSilent then
    WizardForm.BringToFront;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var Attempt: Integer;
begin
  Result := CheckEditorClosed;
  { The updater opens Setup, then requests a normal exit. Let a closing
    editor release its files before asking the user to retry. Never force it. }
  if LaunchAfterInstall then
    for Attempt := 1 to 20 do begin
      if Pos('EditorLM is still open.', Result) <> 1 then Break;
      Sleep(300);
      Result := CheckEditorClosed;
    end;
  while Result <> '' do begin
    Log('EditorLM setup paused: ' + Result);
    if not LaunchAfterInstall then Exit;
    if MsgBox(Result, mbInformation, MB_RETRYCANCEL) <> IDRETRY then begin
      Result := 'Setup stopped because EditorLM is still open. Click Cancel below to close Setup. After exiting EditorLM, open the saved installer from Downloads\EditorLM Updates.';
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
  if CurStep = ssPostInstall then begin
    RefreshOwnedShortcuts(ExpandConstant('{userappdata}\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'));
    RefreshOwnedShortcuts(ExpandConstant('{userdesktop}'));
  end;
end;
