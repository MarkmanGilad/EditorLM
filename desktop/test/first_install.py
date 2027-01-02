"""Exercise Inno window order, the Ready page and launch handoff with an isolated stub.

Excludes registry, shortcuts, uninstaller and any real application path. The
Advance button belongs only to the synthetic test copy of the installer.
"""
import ctypes
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import uuid


def once(text, old, new):
    if text.count(old) != 1:
        raise ValueError("Unexpected Inno template: " + old[:45])
    return text.replace(old, new)


def read_setup_log(raw):
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    text = raw.decode(encoding, errors="replace")
    return text, dict(re.findall(r"QA_(\w+)=([^\r\n]*)", text))


def verify_language(language, fresh, fields):
    # LANG alone does not prove that the visible copy did not fall back to English.
    # Check the localized navigation, not the shared English disclosure below it.
    first, upgrade, progress = {
        "en": ("Choose Install.", "Choose Install to update", "Installing the editor"),
        "fr": ("Choisissez « Installer ».", "Choisissez « Installer » pour mettre à jour", "Installation de l’éditeur"),
        "es": ("Elija «Instalar».", "Elija «Instalar» para actualizar", "Instalando el editor"),
        "ar": ("اختر «تثبيت».", "اختر «تثبيت» لتحديث", "جارٍ تثبيت المحرّر"),
        "he": ("לחץ על ״התקנה״.", "לחץ על ״התקנה״ לעדכון", "מתקינים את העורך"),
    }[language]
    if (fields["LANG"] != language or
            not fields["CAPTION"].startswith(first if fresh else upgrade) or
            not fields["PROGRESS"].startswith(progress) or
            "\ufffd" in fields["CAPTION"] + fields["PROGRESS"]):
        raise AssertionError(("Unexpected setup language", language, fresh))


def interactive_desktop():
    """Inno ignores Cancel in a non-visible window station such as PowerShell Direct."""
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.GetProcessWindowStation.restype = ctypes.c_void_p
    flags = (ctypes.c_uint32 * 3)()  # USEROBJECTFLAGS
    size = ctypes.c_uint32()
    station = user.GetProcessWindowStation()
    if not station or not user.GetUserObjectInformationW(
            ctypes.c_void_p(station), 1, ctypes.byref(flags), ctypes.sizeof(flags), ctypes.byref(size)):
        raise ctypes.WinError(ctypes.get_last_error())
    return bool(flags[2] & 1)  # WSF_VISIBLE


def verify(out, compiler, *, compile_only=False, suite="auto"):
    """The explicit all and cancel suites always require a visible test desktop."""
    if suite not in {"auto", "all", "install", "cancel"}:
        raise ValueError("Expected auto, all, install or cancel")
    if (not compile_only and os.environ.get("GITHUB_ACTIONS") != "true"
            and not Path("C:/EditorLM-2711-UpgradeCheck/.isolated-test").is_file()):
        raise RuntimeError("Disposable runner required")
    if (out / "EditorLM.cs").read_text(encoding="utf8").find("class TestApp{") == -1:
        raise RuntimeError("A disposable launcher stub is required")
    proof = []
    with tempfile.TemporaryDirectory(prefix="entry-") as scratch:
        root = Path(scratch).resolve()
        app = root / "app"
        if any(char in str(app) for char in "{}\r\n"):
            raise ValueError("Unsafe Inno fixture directory")
        payload = out / "payload"
        test_id = str(uuid.uuid4()).upper()
        production_id = "B0FB4598-7FB1-4884-9D7B-BA05A9DDACC7"
        setup = (out / "stable-fixture.iss").read_text(encoding="utf8")
        script = (out / "windows-entry-point.iss").read_text(encoding="utf8")
        setup = setup[:setup.index("[Icons]")] + setup[setup.index("[Run]"):]
        setup = once(setup, production_id, test_id)
        setup = once(setup, r"DefaultDirName={localappdata}\Programs\EditorLM Desktop",
                     "DefaultDirName=" + str(app) + "\nUsePreviousAppDir=no\nUninstallable=no\nCreateUninstallRegKey=no")
        setup = once(setup, "CloseApplications=yes", "CloseApplications=no")
        setup = once(setup, "ChangesAssociations=yes", "ChangesAssociations=no")
        setup = once(setup, "SetupLogging=yes", "SetupLogging=no")
        # Keep the actual install-step handler. Only remove its real shortcut writes.
        script, removed = re.subn(r"(?m)^    RefreshOwnedShortcuts\(ExpandConstant\(.*$", "", script)
        if removed != 2:
            raise ValueError("Unexpected shortcut handlers")
        script = once(script, production_id, test_id)
        instance = "Local\\EditorLM.QA." + test_id
        script = once(script, r"Local\EditorLM.Desktop.Setup", instance)
        script = once(script, "SetupCaption = 'EditorLM Desktop';", "SetupCaption = '" + test_id + "';")
        script = once(script, r"{userappdata}\EditorLM\desktop-account.bin", r"{app}\desktop-account.bin")
        # Compare {app} against the same fixed destination as DefaultDirName.
        # Keep the real upgrade guard: an overridden destination must not match.
        script = once(script, r"ExpandConstant('{localappdata}\Programs\EditorLM Desktop')",
                      "'" + str(app).replace("'", "''") + "'")
        # Query the real extended window style (GWL_EXSTYLE / WS_EX_TOPMOST).
        # Never substitute a fake success for the installer's own SetWindowPos.
        script = once(script, "procedure ReleaseSetup;", r"""
function QaWindowStyle(Window: HWND; Index: Integer): LongInt;
  external 'GetWindowLongW@user32.dll stdcall';

procedure QaOrder(Stage: String);
begin
  if (QaWindowStyle(WizardForm.Handle, -20) and 8) <> 0 then
    Log('QA_' + Stage + '=1')
  else Log('QA_' + Stage + '=0');
end;

procedure ReleaseSetup;""")
        script = once(script, "procedure DeinitializeSetup;\nbegin\n  ReleaseSetup;", r"""procedure DeinitializeSetup;
begin
  ReleaseSetup;
  if ExpandConstant('{param:QA_CANCEL|0}') = '1' then QaOrder('EXIT');""")
        before_run = "procedure PrepareEditorLaunch;\nbegin"
        script = once(script, before_run, before_run + "\n  QaOrder('PRELAUNCH');")
        hints = "  if OpenSignIn then SetProcessHint("
        script = once(script, hints, "  QaOrder('HANDOFF');\n" + hints)
        script = once(script, "  if CurStep = ssPostInstall then begin", r"""  if CurStep = ssInstall then begin
    QaOrder('INSTALLING');
    if ExpandConstant('{param:QA_MINIMIZE|0}') = '1' then begin
      RestoreSetup(WizardForm.Handle, 6); { SW_MINIMIZE }
      PresentSetup;
      if SetupIsMinimized(WizardForm.Handle) then Log('QA_MINIMIZED=1');
    end;
  end;
  if CurStep = ssPostInstall then begin""")
        preparing = "  if InAppUpdate then PresentSetup;"
        script = once(script, preparing, preparing + "\n  QaOrder('PREPARING');")
        # Inno routes the Cancel button through WizardForm.Close. Call it once
        # after the Ready page loads, outside the page-change handler.
        cancel = "  if CurPageID = wpReady then Confirm := False;"
        script = once(script, cancel, "  Log('QA_CANCEL_ENTER=1');\n" + cancel + r"""
  if (CurPageID = wpReady) and Cancel and not Confirm then Log('QA_CANCELLED=1');""")
        script = once(script, "procedure CurPageChanged", r"""
function QaTimer(Window: HWND; ID: UINT_PTR; Delay: UINT; Proc: UINT_PTR): UINT_PTR;
  external 'SetTimer@user32.dll stdcall';
function QaStopTimer(Window: HWND; ID: UINT_PTR): Boolean;
  external 'KillTimer@user32.dll stdcall';
function QaNativeVisible(Window: HWND): LongInt;
  external 'IsWindowVisible@user32.dll stdcall';
function QaNativeEnabled(Window: HWND): LongInt;
  external 'IsWindowEnabled@user32.dll stdcall';

procedure QaClose(Window: HWND; Msg: UINT; ID: UINT_PTR; Tick: DWORD);
begin
  QaStopTimer(0, ID);
  QaOrder('CLOSING');
  Log('QA_NATIVE_VISIBLE=' + IntToStr(QaNativeVisible(WizardForm.Handle)));
  Log('QA_NATIVE_ENABLED=' + IntToStr(QaNativeEnabled(WizardForm.Handle)));
  if (QaWindowStyle(WizardForm.Handle, -16) and $10000000) <> 0 then Log('QA_VISIBLE_STYLE=1');
  if WizardForm.CancelButton.CanFocus then Log('QA_CAN_CANCEL=1');
  WizardForm.Close;
end;

procedure CurPageChanged""")
        ready = "    if OpenSignIn then ShowFirstAgent;"
        script = once(script, ready + "\n    PresentSetup;", ready + r"""
    if ExpandConstant('{param:QA_CANCEL|0}') <> '1' then WizardForm.Left := -20000;
    PresentSetup;
    QaOrder('READY');
    if ExpandConstant('{param:QA_CANCEL|0}') = '1' then begin
      if QaTimer(0, 0, 400, CreateCallback(@QaClose)) = 0 then RaiseLastException;
      Exit;
    end;
    Log('QA_LANG=' + ActiveLanguage);
    Log('QA_CAPTION=' + StringChangeTest(WizardForm.ReadyLabel.Caption));
    Log('QA_REM=' + IntToStr(WizardForm.ReadyLabel.Parent.ClientHeight - WizardForm.ReadyLabel.Top - WizardForm.ReadyLabel.Height));
    if (CodexBox <> nil) and (ClaudeBox <> nil) and (CopilotBox <> nil) then begin
      Log('QA_CHOICES=3');
      Log('QA_MARGIN=' + IntToStr(CodexBox.Parent.ClientHeight - CodexBox.Top - CodexBox.Height));
      Log('QA_DEFAULT=' + SelectedAgents);
      CodexBox.Checked := False;
      if not WizardForm.NextButton.Enabled then Log('QA_BLOCKED=1');
      CodexBox.Checked := ExpandConstant('{param:QA_AGENT|}') = '';
      ClaudeBox.Checked := ExpandConstant('{param:QA_AGENT|}') = 'claude';
      CopilotBox.Checked := ExpandConstant('{param:QA_AGENT|}') = 'copilot';
      if ExpandConstant('{param:QA_AGENT|}') = 'both' then begin
        ClaudeBox.Checked := True; CopilotBox.Checked := True;
      end;
      if ExpandConstant('{param:QA_AGENT|}') = 'all' then begin
        CodexBox.Checked := True; ClaudeBox.Checked := True; CopilotBox.Checked := True;
      end;
      if WizardForm.NextButton.Enabled then Log('QA_ENABLED=1');
    end;
    Log('QA_PROGRESS=' + FmtMessage(CustomMessage('InstallProgress'), ['50']));
    PostMessage(WizardForm.NextButton.Handle, $00F5, 0, 0);""")
        script = once(script, "procedure CurPageChanged", r"""
function StringChangeTest(Value: String): String;
begin
  Result := Value;
  StringChangeEx(Result, #13#10, '|', True);
end;

procedure CurPageChanged""")
        for token in ("[Registry]", "[Icons]", "{userprograms}", "{userdesktop}", "{userappdata}",
                      "{localappdata}", "RefreshOwnedShortcuts(ExpandConstant", production_id):
            if token.casefold() in setup.casefold() or token.casefold() in script.casefold():
                raise ValueError("Unisolated setup copy: " + token)
        (root / "windows-entry-point.iss").write_text(script, encoding="utf8")
        (root / "first.iss").write_text(setup, encoding="utf8")
        shutil.copyfile(out / "installer-he.isl", root / "installer-he.isl")
        result = subprocess.run([str(compiler), "/DVersion=9.9.3", "/DPayload=" + str(payload),
                                 "/DOutput=" + str(root), str(root / "first.iss")],
                                capture_output=True, text=True, timeout=60)
        (out / "compile-first.log").write_text(result.stdout + "\n" + result.stderr, encoding="utf8")
        if result.returncode:
            raise RuntimeError(result.stdout[-640:] + result.stderr)
        if compile_only:
            return
        if suite != "install":
            visible = interactive_desktop()
            if suite != "auto" and not visible:
                raise RuntimeError("Native wizard cancellation requires an interactive Windows test desktop")
            if not visible:
                print("Native Cancel not exercised on this noninteractive runner. Run on an interactive test desktop before release.", flush=True)
            suite = "all" if visible else "install"
        exe = root / "EditorLM-Setup-9.9.3.exe"
        receipt = app / "launch-receipt.txt"
        def run_fixture(name, *args, exit_code=0):
            receipt.unlink(missing_ok=True)
            logfile = root / (name + ".log")
            startup = None
            if name != "cancel":
                startup = subprocess.STARTUPINFO()
                startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
                startup.wShowWindow = subprocess.SW_HIDE
            try:
                with subprocess.Popen([str(exe), *args, "/LOG=" + str(logfile), "/NORESTART"],
                                      cwd=root, startupinfo=startup) as result:
                    try:
                        result.wait(timeout=32)
                    except subprocess.TimeoutExpired:
                        # The Inno loader has its own child. Scope cleanup to this fixture's tree.
                        if result.poll() is None:
                            subprocess.run(["taskkill.exe", "/PID", str(result.pid), "/T", "/F"], check=False)
                        raise
            finally:
                if logfile.is_file():
                    shutil.copyfile(logfile, out / ("setup-" + name + ".log"))
            text, fields = read_setup_log(logfile.read_bytes())
            if result.returncode != exit_code or not fields:
                raise AssertionError(f"Unexpected {name} setup: {result.returncode} " + text[-550:])
            return text, fields

        def launch_receipt():
            # Inno intentionally launches with nowait. The receipt may be
            # visible while Windows still has the test executable mapped.
            for _ in range(150):
                try:
                    lines = receipt.read_text(encoding="utf-8-sig").splitlines()
                    if len(lines) == 7 and lines[6].isdigit():
                        break
                except (FileNotFoundError, PermissionError):
                    pass
                time.sleep(.05)
            else:
                raise AssertionError("No complete launch receipt")
            if Path(lines[0]).resolve() != (app / "EditorLM.exe").resolve():
                raise AssertionError("Unexpected fixture executable")
            process = kernel.OpenProcess(0x00100000, False, int(lines[6]))  # SYNCHRONIZE only
            if process:
                try:
                    if kernel.WaitForSingleObject(process, 5000) != 0:
                        raise AssertionError("Launched test fixture did not exit")
                finally:
                    kernel.CloseHandle(process)
            else:
                error = ctypes.get_last_error()
                if error != 87:  # ERROR_INVALID_PARAMETER when the process is already gone
                    raise ctypes.WinError(error)
            return lines

        def verify_launch(text, expect_window):
            lines = launch_receipt()
            started = int(lines[5])
            if not 0 <= time.time() * 1000 - started < 30000:
                raise AssertionError("Invalid or stale setup timing hint")
            if (("EditorLM startup window detected." in text) != expect_window or
                    "startup display ended" in text or "startup display unavailable" in text):
                raise AssertionError("Unexpected startup indication")
            return lines

        def verify_cancel():
            _, fields = run_fixture("cancel", "/QA_CANCEL=1", exit_code=2)
            required = ("READY", "CLOSING", "CAN_CANCEL", "CANCEL_ENTER", "CANCELLED")
            if (any(fields.get(k) != "1" for k in required) or fields.get("EXIT") != "0"
                    or "PREPARING" in fields or "INSTALLING" in fields or "PRELAUNCH" in fields or receipt.exists()):
                raise AssertionError(("Cancelled wizard", fields))
            print("Verified native Ready-page cancellation and release before exit.", flush=True)

        if suite == "cancel":
            return verify_cancel()

        # A second launch must exit before touching any file, even in the
        # silent in-app update path. Use a private mutex just for this test.
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
        kernel.CreateMutexW.restype = ctypes.c_void_p
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        kernel.WaitForSingleObject.restype = ctypes.c_uint32
        lock = kernel.CreateMutexW(None, False, instance)
        if not lock:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            duplicate = subprocess.run([str(exe), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                                        "/EDITORLMUPDATE=1", "/LOG=" + str(out / "duplicate-setup.log")],
                                       cwd=root, timeout=30)
            log = (out / "duplicate-setup.log").read_bytes()
            if (duplicate.returncode != 1 or app.exists()
                    or b"Another EditorLM setup is already running." not in log):
                raise AssertionError(f"Unexpected duplicate installer result: {duplicate.returncode}")
        finally:
            kernel.CloseHandle(lock)

        for i, (language, new, agent) in enumerate([("en", True, ""), ("he", False, ""),
                                                   ("he", True, "claude"), ("en", False, ""),
                                                   ("en", True, "copilot"), ("he", True, "both"),
                                                   ("en", True, "all"),
                                                   ("fr", True, "claude"), ("fr", False, ""),
                                                   ("es", True, "copilot"), ("es", False, ""),
                                                   ("ar", True, "both"), ("ar", False, "")]):
            if new and app.exists():
                if app.resolve().parent != root or app.name != "app":
                    raise ValueError("Unexpected test path")
                shutil.rmtree(app)
            text, fields = run_fixture("ready-" + str(i), "/LANG=" + language, "/QA_AGENT=" + agent)
            if (any(fields.get(k) != "1" for k in ("READY", "PREPARING", "INSTALLING", "PRELAUNCH"))
                    or fields.get("HANDOFF") != "0"):
                raise AssertionError(("Ready window order", fields))
            verify_language(language, new, fields)
            if "%n" in fields["CAPTION"] or text.count("QA_LANG=") != 1:
                raise AssertionError(fields)
            if fields["PROGRESS"].count("%") != 1 or "50%" not in fields["PROGRESS"] or int(fields["REM"]) < 0:
                raise AssertionError(fields)
            if new != ("Azure" in fields["CAPTION"]) or new and "||" not in fields["CAPTION"]:
                raise AssertionError(fields)
            if new != ("CHOICES" in fields) or new and (fields["CHOICES"] != "3" or fields["DEFAULT"] != "openai.chatgpt"
                                                         or fields.get("BLOCKED") != "1" or fields.get("ENABLED") != "1"
                                                         or int(fields["MARGIN"]) < 0):
                raise AssertionError(fields)
            lines = verify_launch(text, True)
            selected = {"": "openai.chatgpt", "claude": "anthropic.claude-code", "copilot": "github.copilot-chat",
                        "both": "anthropic.claude-code,github.copilot-chat",
                        "all": "openai.chatgpt,anthropic.claude-code,github.copilot-chat"}
            if (Path(lines[0]).resolve() != app / "EditorLM.exe" or lines[2] != str(int(new)) or lines[3] != "0"
                    or lines[4] != (selected[agent] if new else "")):
                raise AssertionError("Wrong first sign-in hint for " + str((language, new, lines[2:])))
            proof.append(dict(language=language, fresh=new, localized=True, clicks=text.count("QA_LANG="),
                              margin=int(fields.get("MARGIN", fields["REM"])), progress=fields["PROGRESS"],
                              browserHint=lines[2], agents=lines[4].split(",") if new else [], firstAgent=lines[4].split(",")[0]))
        for name, args, pinned in [
            ("update", ["/SILENT", "/EDITORLMUPDATE=1"], "1"),
            ("minimized", ["/SILENT", "/EDITORLMUPDATE=1", "/QA_MINIMIZE=1"], "1"),
            ("silent", ["/SILENT"], "0"),
            ("hidden", ["/VERYSILENT"], "0"),
            ("hidden-update", ["/VERYSILENT", "/EDITORLMUPDATE=1"], "0"),
        ]:
            text, fields = run_fixture(name, *args)
            if "READY" in fields or any(fields.get(k) != pinned for k in ("PREPARING", "INSTALLING")):
                raise AssertionError((name, fields))
            if name == "minimized" and fields.get("MINIMIZED") != "1":
                raise AssertionError(("Setup restored itself", fields))
            if "/EDITORLMUPDATE=1" in args:
                if (fields.get("PRELAUNCH") != pinned or fields.get("HANDOFF") != "0"
                        or verify_launch(text, name == "update")[2:5] != ["0", "1", ""]):
                    raise AssertionError((name, fields))
            elif "PRELAUNCH" in fields or receipt.exists():
                raise AssertionError(("Unattended install launched the editor", fields))
        (out / "first-install.json").write_text(json.dumps(proof, ensure_ascii=False), encoding="utf8")
        print("Verified Ready pages, launch hints, window order and minimization.", flush=True)
        if suite == "all":
            verify_cancel()
