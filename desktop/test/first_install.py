"""Exercise only the Inno Ready page and launch handoff with an isolated stub.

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


def verify(out, compiler):
    if (out / "EditorLM.cs").read_text(encoding="utf8").find("class TestApp{") == -1:
        raise RuntimeError("A disposable launcher stub is required")
    proof = []
    with tempfile.TemporaryDirectory(prefix="entry-") as scratch:
        root = Path(scratch).resolve()
        app = root / "app"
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
        script = script[:script.index("procedure CurStepChanged")]
        script = once(script, production_id, test_id)
        instance = "Local\\EditorLM.QA." + test_id
        script = once(script, r"Local\EditorLM.Desktop.Setup", instance)
        script = once(script, "SetupCaption = 'EditorLM Desktop';", "SetupCaption = '" + test_id + "';")
        script = once(script, r"{userappdata}\EditorLM\desktop-account.bin", r"{app}\desktop-account.bin")
        # Instrument the Ready page only. The separate in-app Installing
        # page also requests foreground attention and must stay unchanged.
        ready_label = "    if OpenSignIn then ShowFirstAgent;"
        script = once(script, ready_label + "\n    PresentSetup;", ready_label + r"""
    WizardForm.Left := -20000;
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
            if token in setup or token in script:
                raise ValueError("Unisolated setup copy: " + token)
        (root / "windows-entry-point.iss").write_text(script, encoding="utf8")
        (root / "first.iss").write_text(setup, encoding="utf8")
        shutil.copyfile(out / "installer-he.isl", root / "installer-he.isl")
        result = subprocess.run([str(compiler), "/DVersion=9.9.3", "/DPayload=" + str(payload),
                                 "/DOutput=" + str(root), str(root / "first.iss")],
                                capture_output=True, text=True, timeout=60)
        if result.returncode:
            raise RuntimeError(result.stdout[-640:] + result.stderr)
        exe = root / "EditorLM-Setup-9.9.3.exe"
        receipt = app / "launch-receipt.txt"
        # A second launch must exit before touching any file, even in the
        # silent in-app update path. Use a private mutex just for this test.
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
        kernel.CreateMutexW.restype = ctypes.c_void_p
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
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
                                                   ("en", True, "all")]):
            if new and app.exists():
                if app.resolve().parent != root or app.name != "app":
                    raise ValueError("Unexpected test path")
                shutil.rmtree(app)
            receipt.unlink(missing_ok=True)
            logfile = root / ("run-" + str(i) + ".log")
            startup = subprocess.STARTUPINFO()
            startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            startup.wShowWindow = subprocess.SW_HIDE
            try:
                with subprocess.Popen([str(exe), "/LANG=" + language, "/LOG=" + str(logfile),
                                       "/QA_AGENT=" + agent, "/NORESTART"],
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
                    shutil.copyfile(logfile, out / ("setup-ready-" + str(i) + ".log"))
            raw = logfile.read_bytes()
            text = raw.decode("utf-16" if raw.startswith(b"\xff\xfe") else "utf-8-sig", errors="replace")
            fields = dict(re.findall(r"QA_(\w+)=([^\r\n]*)", text))
            if result.returncode or not fields:
                raise AssertionError("No Ready screen confirmation: " + str(result.returncode) + " " + text[-550:])
            if fields["LANG"] != language or "%n" in fields["CAPTION"] or text.count("QA_LANG=") != 1:
                raise AssertionError(fields)
            if fields["PROGRESS"].count("%") != 1 or "50%" not in fields["PROGRESS"] or int(fields["REM"]) < 0:
                raise AssertionError(fields)
            if new != ("Azure" in fields["CAPTION"]) or new and "||" not in fields["CAPTION"]:
                raise AssertionError(fields)
            if new != ("CHOICES" in fields) or new and (fields["CHOICES"] != "3" or fields["DEFAULT"] != "openai.chatgpt"
                                                         or fields.get("BLOCKED") != "1" or fields.get("ENABLED") != "1"
                                                         or int(fields["MARGIN"]) < 0):
                raise AssertionError(fields)
            for _ in range(150):
                if receipt.is_file() and receipt.stat().st_size:
                    break
                time.sleep(.05)
            lines = receipt.read_text(encoding="utf-8-sig").splitlines()
            selected = {"": "openai.chatgpt", "claude": "anthropic.claude-code", "copilot": "github.copilot-chat",
                        "both": "anthropic.claude-code,github.copilot-chat",
                        "all": "openai.chatgpt,anthropic.claude-code,github.copilot-chat"}
            if (Path(lines[0]).resolve() != app / "EditorLM.exe" or lines[2] != str(int(new)) or lines[3] != "0"
                    or lines[4] != (selected[agent] if new else "")):
                raise AssertionError("Wrong first sign-in hint for " + str((language, new, lines[2:])))
            proof.append(dict(language=language, fresh=new, clicks=text.count("QA_LANG="),
                              margin=int(fields.get("MARGIN", fields["REM"])), progress=fields["PROGRESS"],
                              browserHint=lines[2], agents=lines[4].split(",") if new else [], firstAgent=lines[4].split(",")[0]))
        (out / "first-install.json").write_text(json.dumps(proof, ensure_ascii=False), encoding="utf8")
        print("Real Ready pages and launch hints verified in English and Hebrew.", flush=True)
