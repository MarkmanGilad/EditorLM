#!/usr/bin/env python3
"""Create a local DOCX from a work Markdown or HTML file, using Word when available."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
import uuid
from pathlib import Path, PurePosixPath
from project_layout import artifact_language, existing_project_path
from runtime_guard import verify_managed_runtime

verify_managed_runtime()


PANDOC_VERSION = "3.10.2"


class WordUnavailable(RuntimeError):
    pass


def ps_quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def quarantine_owned_word_recovery(record, token):
    """Move only recovery files carrying this invocation's unique document marker.

    Called only after the identity-recorded Word process has exited. A private
    copy preserves failed generated work; unrelated and changing files stay put.
    """
    moved = []
    archive = Path(os.environ.get("LOCALAPPDATA", tempfile.gettempdir())) / "EditorLM" / "word-recovery" / token
    for folder in dict.fromkeys(record.get("recoveryPaths", [])):
        if not isinstance(folder, str) or not folder: continue
        root = Path(folder)
        if not root.is_dir() or root.is_symlink(): continue
        root = root.resolve()
        for source in root.rglob("*"):
            if source.suffix.lower() not in {".asd", ".as$"} or source.is_symlink() or not source.is_file(): continue
            if not source.resolve().is_relative_to(root) or source.stat().st_size > 128 * 1024 * 1024: continue
            data = source.read_bytes()
            if token.encode("utf-16le") not in data and token.encode("ascii") not in data: continue
            archive.mkdir(parents=True, exist_ok=True)
            if archive.resolve() != archive.absolute(): raise RuntimeError("Word recovery archive must not traverse links.")
            target = archive / (hashlib.sha256(str(source).encode()).hexdigest()[:16] + "-" + source.name)
            with target.open("xb") as stream: stream.write(data)
            if target.read_bytes() != data: raise RuntimeError("Word recovery archive verification failed.")
            if source.read_bytes() == data:
                source.unlink()
                moved.append(str(target))
    return moved


def strip_word_recovery_marker(output, token):
    """Remove this call's internal ownership variable from the generated DOCX."""
    from lxml import etree
    with zipfile.ZipFile(output) as package:
        items = [(entry, package.read(entry)) for entry in package.infolist()]
    rewritten = []
    for entry, data in items:
        if entry.filename == "word/settings.xml":
            root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True))
            word = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
            for prop in list(root.iter(word + "docVar")):
                if prop.get(word + "name") == "EditorLMAutomationLease" and prop.get(word + "val") == token:
                    parent = prop.getparent()
                    parent.remove(prop)
                    if not len(parent): parent.getparent().remove(parent)
            data = etree.tostring(root, encoding="UTF-8", xml_declaration=True)
        rewritten.append((entry, data))
    staged = output.with_name(output.name + ".recovery-marker.tmp")
    try:
        with zipfile.ZipFile(staged, "w") as package:
            for entry, data in rewritten: package.writestr(entry, data)
        os.replace(staged, output)
    finally:
        staged.unlink(missing_ok=True)


def run_word_script(body, timeout):
    """Bound COM calls and reap only a newly created, identity-recorded Word.

    Word is a separate process, so killing a timed-out PowerShell worker alone
    leaves it behind. PID plus creation time protects against PID reuse; the
    baseline and handoff marker protect pre-existing/user-visible sessions.
    """
    with tempfile.TemporaryDirectory(prefix="editorlm-word-call-") as directory:
        lease = Path(directory) / "owned.json"
        handed_off = Path(directory) / "handed-off"
        exited = Path(directory) / "exited"
        token = "editorlm-word-" + uuid.uuid4().hex
        script = Path(directory) / "word.ps1"
        prelude = r'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class EditorLMWordPid { [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid); }'
$baseline = @(Get-Process WINWORD -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
function Register-OwnedWord($application) {
  # Word.Application has no Hwnd; a new hidden application has no document
  # window yet. Accept only one unambiguous new process after COM activation.
  $created = @(Get-Process WINWORD -ErrorAction SilentlyContinue | Where-Object { $baseline -notcontains $_.Id })
  if ($created.Count -ne 1) { throw 'Cannot establish unambiguous ownership of a new Word instance.' }
  $process = $created[0]
  $recoveryPaths = @((Join-Path $env:APPDATA "Microsoft\Word"), (Join-Path $env:LOCALAPPDATA "Microsoft\Office\UnsavedFiles"))
  try { $recoveryPaths += [string]$application.Options.DefaultFilePath(5) } catch {}
  @{ pid = $process.Id; started = $process.StartTime.ToFileTimeUtc().ToString(); recoveryPaths = $recoveryPaths } | ConvertTo-Json -Compress | Set-Content -LiteralPath $leasePath -Encoding UTF8
}
function Mark-OwnedWordDocument($document) {
  $null = $document.Variables.Add('EditorLMAutomationLease', $recoveryToken)
}
'''
        script.write_text("$recoveryToken = " + ps_quote(token) + "\n$leasePath = " + ps_quote(lease) + "\n$handoffPath = " + ps_quote(handed_off) + "\n" + prelude + body, encoding="utf-8-sig")
        try:
            result = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
                                  capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
            result.word_recovery_token = token
            return result
        finally:
            primary_failure = sys.exception()
            if lease.is_file() and not handed_off.exists():
                # Never enumerate or stop arbitrary Word instances on failure.
                cleanup = Path(directory) / "cleanup.ps1"
                cleanup.write_text("$ErrorActionPreference = 'Stop'\n$lease = Get-Content -Raw -LiteralPath " + ps_quote(lease) + r''' | ConvertFrom-Json
$process = Get-Process -Id $lease.pid -ErrorAction SilentlyContinue
if ($process -and $process.ProcessName -eq 'WINWORD' -and $process.StartTime.ToFileTimeUtc().ToString() -eq $lease.started) {
  Stop-Process -Id $process.Id -Force
  if (-not $process.WaitForExit(5000)) { throw 'Owned Word did not exit.' }
}
if (-not (Get-Process -Id $lease.pid -ErrorAction SilentlyContinue)) { Set-Content -LiteralPath ''' + ps_quote(exited) + r''' -Value 'exited' }
''', encoding="utf-8-sig")
                try:
                    subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(cleanup)],
                                   capture_output=True, timeout=10)
                    if exited.is_file():
                        quarantine_owned_word_recovery(json.loads(lease.read_text(encoding="utf-8-sig")), token)
                except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as cleanup_failure:
                    if primary_failure is None:
                        raise RuntimeError("Word recovery cleanup was incomplete; generated work was preserved for inspection.") from cleanup_failure
                    print('EDITORLM_WORD_RECOVERY_CLEANUP_FAILED: owned recovery was preserved for inspection.', file=sys.stderr)


def work_path(value, suffixes):
    path = PurePosixPath(value)
    if not isinstance(value, str) or "\\" in value or path.is_absolute() or ".." in path.parts or len(path.parts) < 2 or path.parts[0] != "work" or path.suffix.lower() not in suffixes:
        raise ValueError("Use a permitted path beneath work/.")
    return path


def project_path(root, path):
    result = (root / Path(*path.parts)).resolve()
    result.relative_to(root)
    return result


def contains_hebrew(text):
    return re.search(r"[\u0590-\u05ff\ufb1d-\ufb4f]", text) is not None


def use_hebrew_template(root, text):
    language = artifact_language(root, missing=None)
    # Preserve established template selection for existing projects. A Hebrew
    # quotation must not select that template for the two new writing choices.
    return language == "Hebrew" or (language not in {"Arabic", "Spanish"} and contains_hebrew(text))


def default_template(root, text):
    if use_hebrew_template(root, text):
        return root / ".editorlm" / "templates" / "defaults" / "Hebrew-Template.dotx"
    return None


def usable_default_template(root, text):
    template = default_template(root, text)
    return template if template is not None and template.is_file() else None


def free_output_path(root, relative):
    """Choose 'name (2).docx' etc.; an existing document is never replaced."""
    number = 2
    while True:
        candidate = relative.with_name(f"{relative.stem} ({number}){relative.suffix}")
        if not project_path(root, candidate).exists(): return candidate
        number += 1


def select_template(root, requested, text, resolutions):
    """Return (template, dot_template). Unusable selections fall back with a report."""
    if not requested:
        return usable_default_template(root, text), None
    try:
        template = existing_project_path(root, requested)
    except (OSError, ValueError):
        template = None
    suffix = template.suffix.lower() if template is not None else ""
    if template is not None and template.is_file() and suffix == ".dotx":
        return template, None
    if template is not None and template.is_file() and suffix == ".docx":
        # Word and Pandoc both accept an ordinary DOCX as the formatting source.
        resolutions.append({"code": "template_docx_used"})
        return template, None
    if template is not None and template.is_file() and suffix == ".dot":
        return None, template
    resolutions.append({"code": "template_unusable_default_used",
                        "reason": "missing" if template is None or not template.is_file() else "unsupported_format"})
    return usable_default_template(root, text), None


def convert_dot_template(dot, temporary):
    """Save a private DOTX copy of a legacy DOT through Word; the original is only read."""
    if os.name != "nt": raise WordUnavailable("Microsoft Word automation is unavailable on this platform.")
    converted = temporary / "selected-template.dotx"
    result = run_word_script(f'''try {{ $word = New-Object -ComObject Word.Application }} catch {{ [Console]::Error.WriteLine('EDITORLM_WORD_UNAVAILABLE: ' + $_.Exception.Message); exit 30 }}
Register-OwnedWord $word
$word.Visible = $false
$word.DisplayAlerts = 0
try {{
  $document = $word.Documents.Open({ps_quote(dot)}, $false, $true)
  Mark-OwnedWordDocument $document
  [string]$savePath = {ps_quote(converted)}
  [int]$saveFormat = 14
  $document.SaveAs2([ref]$savePath, [ref]$saveFormat)
}} finally {{
  if ($document) {{ try {{ $document.Close(0) }} catch {{}} }}
  try {{ $word.Quit() }} catch {{}}
}}
''', 90)
    if result.returncode == 30:
        raise WordUnavailable("Microsoft Word is unavailable or automation access was denied.")
    if result.returncode != 0 or not is_valid_docx(converted):
        raise RuntimeError("Microsoft Word could not convert the DOT template.")
    strip_word_recovery_marker(converted, result.word_recovery_token)
    return converted


def stable_review(root, document, expected_sha, resolutions):
    """Render for review; one retry if the file changed underneath, then report."""
    review = render_for_review(root, document)
    if hashlib.sha256(document.read_bytes()).hexdigest() != expected_sha:
        review = render_for_review(root, document)
        if hashlib.sha256(document.read_bytes()).hexdigest() != expected_sha:
            resolutions.append({"code": "document_changed_during_review"})
            review = dict(review, visualVerified=False)
    return review


def is_valid_docx(path):
    try:
        with zipfile.ZipFile(path) as package:
            if "word/document.xml" not in package.namelist() or "[Content_Types].xml" not in package.namelist():
                return False
            document = package.read("word/document.xml").decode("utf-8", errors="replace")
            # The managed browser-preview envelope must never appear as visible Word text.
            return "editorlm-hebrew-html-start" not in document and "editorlm-hebrew-html-end" not in document
    except zipfile.BadZipFile:
        return False


def strip_managed_hebrew_html(content):
    content = re.sub(r"^\\s*<!-- editorlm-hebrew-html-start -->.*?<!-- editorlm-hebrew-html-end -->\\s*", "", content, count=1, flags=re.IGNORECASE | re.DOTALL)
    content = re.sub(r"^\\s*<div\\b[^>]*\\bdir=[\"']rtl[\"'][^>]*>\\s*", "", content, count=1, flags=re.IGNORECASE)
    return re.sub(r"\\s*</div>\\s*$", "", content, count=1, flags=re.IGNORECASE)


def html_from_source(root, source, temporary):
    # Word COM can fail to resolve a temporary HTML filename containing Hebrew.
    # Keep the source filename intact and use an ASCII-only private import path.
    html = temporary / "input.html"
    if source.suffix.lower() == ".html":
        # Keep user-authored semantic HTML intact, but remove only EditorLM's Markdown-preview envelope.
        html.write_text(strip_managed_hebrew_html(source.read_text(encoding="utf-8")), encoding="utf-8")
        return html
    temporary_name = ".editorlm-word-" + next(tempfile._get_candidate_names()) + ".html"
    result = subprocess.run([sys.executable, str(root / ".editorlm" / "tools" / "finalize-document.py"), "--project-root", str(root), "--source", source.relative_to(root).as_posix(), "--output", "work/" + temporary_name, "--format", "html"], capture_output=True, text=True)
    # The managed HTML finalizer publishes only under work/. Move its deterministic result to private temporary state.
    published = root / "work" / temporary_name
    if result.returncode != 0 or not published.is_file():
        raise RuntimeError("Pandoc could not create the intermediate HTML: " + result.stderr.strip())
    shutil.move(str(published), html)
    return html


def powershell_word(html_path, output, template):
    if os.name != "nt": raise WordUnavailable("Microsoft Word automation is unavailable on this platform.")
    with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
        script = Path(directory) / "word.ps1"
        def quote(value): return "'" + str(value).replace("'", "''") + "'"
        template_value = "$null" if template is None else quote(template)
        script.write_text(f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {{ $word = New-Object -ComObject Word.Application }} catch {{ [Console]::Error.WriteLine('EDITORLM_WORD_UNAVAILABLE: ' + $_.Exception.Message); exit 30 }}
Register-OwnedWord $word
$word.Visible = $false
$word.DisplayAlerts = 0
try {{
  # Open the file as HTML first. Word parses semantic HTML here; it is never inserted as plain text.
  $import = $word.Documents.Open({quote(html_path)}, $false, $true)
  if ({template_value} -ne $null) {{
    $document = $word.Documents.Add({template_value})
    Mark-OwnedWordDocument $document
    $control = @($document.ContentControls | Where-Object {{ $_.Tag -eq 'EditorLMContent' }}) | Select-Object -First 1
    if ($control) {{ $range = $control.Range }} elseif ($document.Bookmarks.Exists('EDITORLM_CONTENT')) {{ $range = $document.Bookmarks.Item('EDITORLM_CONTENT').Range }} else {{ throw 'Template has no single insertion marker. Use prepare_template to create an editable copy, fill its regions with native document tools, then render_only to validate and review it.' }}
    $range.Text = ''
    $range.FormattedText = $import.Content.FormattedText
  }} else {{ $document = $import; $import = $null; Mark-OwnedWordDocument $document }}
  # Explicit primitive types prevent Windows PowerShell from passing a wrapped PSObject to COM.
  [string]$savePath = {quote(output)}
  [int]$saveFormat = 16
  $document.SaveAs2([ref]$savePath, [ref]$saveFormat)
}} finally {{
  if ($import) {{ try {{ $import.Close(0) }} catch {{}} }}
  if ($document) {{ try {{ $document.Close(0) }} catch {{}} }}
  try {{ $word.Quit() }} catch {{}}
}}
''', encoding="utf-8-sig")
        result = run_word_script(script.read_text(encoding="utf-8-sig"), 90)
        if result.returncode == 30:
            raise WordUnavailable("Microsoft Word is unavailable or automation access was denied.")
        if result.returncode != 0:
            raise RuntimeError("Microsoft Word could not import the HTML and create the DOCX: " + result.stderr.strip())
        strip_word_recovery_marker(output, result.word_recovery_token)


def pandoc():
    candidates = [os.environ.get("EDITORLM_PANDOC"), shutil.which("pandoc")]
    candidates += [str(Path.home() / "AppData" / "Local" / "EditorLM" / "runtime" / f"pandoc-{PANDOC_VERSION}" / "pandoc.exe")]
    if sys.platform == "linux":
        candidates.append(str(Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") /
                              "EditorLM/runtime" / f"pandoc-{PANDOC_VERSION}" / "bin/pandoc"))
    executable = next((candidate for candidate in candidates if candidate and Path(candidate).is_file()), None)
    if not executable:
        raise RuntimeError("Microsoft Word is unavailable and Pandoc is required for the DOCX fallback. Repair or update the EditorLM installation.")
    result = subprocess.run([executable, "--version"], capture_output=True, text=True, timeout=15)
    if result.returncode != 0 or not re.search(rf"^pandoc {re.escape(PANDOC_VERSION)}(?:\s|$)", result.stdout, flags=re.MULTILINE):
        raise RuntimeError(f"EditorLM requires Pandoc {PANDOC_VERSION}. Repair or update the EditorLM installation.")
    return executable


def fallback(root, html, output, text, selected_template=None):
    template = selected_template or root / ".editorlm" / "templates" / "defaults" / "Hebrew-Template.docx"
    # HTML's browser-tab title is not an extra visible document heading.
    command = [pandoc(), str(html), "--from=html", "--to=docx", "--metadata=title:", "--output", str(output)]
    if selected_template is not None or use_hebrew_template(root, text):
        if not template.is_file(): raise RuntimeError("The managed Hebrew DOCX template is missing.")
        command += ["--reference-doc", str(template)]
    result = subprocess.run(command, capture_output=True, text=True, timeout=90)
    if result.returncode != 0 or not is_valid_docx(output):
        raise RuntimeError("Pandoc could not create a valid DOCX fallback.")


def open_in_word(path):
    if os.name != "nt": return
    target = Path(path).resolve()
    if not target.is_file(): raise RuntimeError("The DOCX to open does not exist.")
    mutex = "Local\\EditorLM.Word.View"  # Serialize viewer calls, including different documents.
    body = r'''Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Reflection;
using System.Globalization;
public static class EditorLMWordDispatch {
  // Office's native IDispatch names are English even on a Hebrew desktop.
  // PowerShell's default late binding can silently return null properties.
  static readonly CultureInfo Culture = CultureInfo.GetCultureInfo("en-US");
  public static object Get(object value, string name) { return value.GetType().InvokeMember(name, BindingFlags.GetProperty, null, value, null, Culture); }
  public static object Call(object value, string name, object[] args) { return value.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, value, args, Culture); }
  public static void Set(object value, string name, object argument) { value.GetType().InvokeMember(name, BindingFlags.SetProperty, null, value, new object[] { argument }, Culture); }
}
public static class EditorLMWordWindows {
  public delegate bool Callback(IntPtr hwnd, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Callback callback, IntPtr state);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
  [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid, [MarshalAs(UnmanagedType.IDispatch)] out object result);
  public static object[] NativeWindows() {
    var results = new List<object>();
    Callback children = (hwnd, state) => {
      var name = new StringBuilder(128); GetClassName(hwnd, name, name.Capacity);
      if (name.ToString() == "_WwG") {
        object result; Guid iid = new Guid("00020400-0000-0000-C000-000000000046");
        if (AccessibleObjectFromWindow(hwnd, 0xfffffff0, ref iid, out result) == 0 && result != null) results.Add(result);
      }
      return true;
    };
    EnumWindows((hwnd, state) => {
      var name = new StringBuilder(128); GetClassName(hwnd, name, name.Capacity);
      if (name.ToString() == "OpusApp") EnumChildWindows(hwnd, children, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return results.ToArray();
  }
  public static bool HasDocumentCaption(string filename) {
    bool found = false;
    EnumWindows((hwnd, state) => {
      var name = new StringBuilder(128); GetClassName(hwnd, name, name.Capacity);
      if (name.ToString() == "OpusApp") {
        var title = new StringBuilder(1024); GetWindowText(hwnd, title, title.Capacity);
        if (title.ToString().StartsWith(filename + " ", StringComparison.OrdinalIgnoreCase)) found = true;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
''' + f'''$mutex = New-Object System.Threading.Mutex($false, {ps_quote(mutex)})
$locked = $false; $word = $null; $document = $null; $owned = $false
try {{
  try {{ $locked = $mutex.WaitOne(20000) }} catch [System.Threading.AbandonedMutexException] {{ $locked = $true }}
  if (-not $locked) {{ throw 'Another Word viewing request is still running.' }}
  [string]$target = {ps_quote(target)}
  # Word's ROT registration can lag until focus changes. Native document
  # windows also find the exact file in another existing Word instance.
  foreach ($window in [EditorLMWordWindows]::NativeWindows()) {{
    try {{
      $candidate = [EditorLMWordDispatch]::Get($window, 'Document')
      $candidatePath = [string][EditorLMWordDispatch]::Get($candidate, 'FullName')
      if ([string]::Equals([IO.Path]::GetFullPath($candidatePath), $target, [StringComparison]::OrdinalIgnoreCase)) {{
        $document = $candidate; $word = [EditorLMWordDispatch]::Get($window, 'Application'); break
      }}
    }} catch {{}}
  }}
  if ($null -eq $word) {{
    # A modal/busy Word may reject native COM calls. Do not create a second
    # copy when its existing caption suggests this document is already open.
    if ([EditorLMWordWindows]::HasDocumentCaption([IO.Path]::GetFileName($target))) {{ throw 'Word already has this document open but is busy; dismiss its dialog before requesting viewing again.' }}
    $baseline = @(Get-Process WINWORD -ErrorAction SilentlyContinue | ForEach-Object {{ $_.Id }})
    $word = New-Object -ComObject Word.Application
    Register-OwnedWord $word
    $owned = $true
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $originalSecurity = $word.AutomationSecurity
    $word.AutomationSecurity = 3
  }}
  $documents = [EditorLMWordDispatch]::Get($word, 'Documents')
  if ($null -eq $document) {{
    $count = [int][EditorLMWordDispatch]::Get($documents, 'Count')
    for ($index = 1; $index -le $count; $index++) {{
      $candidate = [EditorLMWordDispatch]::Call($documents, 'Item', [object[]]@($index))
      $candidatePath = [string][EditorLMWordDispatch]::Get($candidate, 'FullName')
      if ([string]::Equals([IO.Path]::GetFullPath($candidatePath), $target, [StringComparison]::OrdinalIgnoreCase)) {{
        $document = $candidate; break
      }}
    }}
  }}
  if ($null -eq $document) {{ $document = [EditorLMWordDispatch]::Call($documents, 'Open', [object[]]@($target, $false, $false, $false)) }}
  $null = [EditorLMWordDispatch]::Call($document, 'Activate', [object[]]@())
  if ($owned) {{ $word.DisplayAlerts = -1; $word.AutomationSecurity = $originalSecurity }}
  [EditorLMWordDispatch]::Set($word, 'Visible', $true)
  # This instance now belongs to the user; later cleanup must leave it alone.
  if ($owned) {{ Set-Content -LiteralPath $handoffPath -Value 'opened' }}
}} catch {{
  $viewingFailure = $_
  if ($owned -and $word) {{ try {{ $word.Quit() }} catch {{}} }}
  throw $viewingFailure
}} finally {{
  if ($document) {{ [Runtime.InteropServices.Marshal]::ReleaseComObject($document) | Out-Null }}
  if ($word) {{ [Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null }}
  if ($locked) {{ $mutex.ReleaseMutex() }}
  $mutex.Dispose()
}}
'''
    try:
        result = run_word_script(body, 30)
    except subprocess.TimeoutExpired as error:
        raise RuntimeError("Word viewing timed out; the saved DOCX is unchanged.") from error
    if result.returncode != 0:
        raise RuntimeError("The DOCX was saved, but Word could not open it for viewing: " + result.stderr.strip())


def export_word_pdf(source, output):
    if os.name != "nt":
        return "word_unavailable_on_platform"
    def quote(value): return "'" + str(value).replace("'", "''") + "'"
    with tempfile.TemporaryDirectory(prefix="editorlm-word-render-") as directory:
        script = Path(directory) / "render.ps1"
        script.write_text(f'''$ErrorActionPreference = 'Stop'
$word = $null; $document = $null
try {{ $word = New-Object -ComObject Word.Application }} catch {{ exit 30 }}
Register-OwnedWord $word
try {{
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $word.AutomationSecurity = 3
  $document = $word.Documents.Open({quote(source)}, $false, $true, $false)
  $document.ExportAsFixedFormat({quote(output)}, 17)
}} finally {{
  if ($document) {{ try {{ $document.Close(0) }} catch {{}} }}
  if ($word) {{ try {{ $word.Quit() }} catch {{}} }}
}}
''', encoding="utf-8-sig")
        try:
            result = run_word_script(script.read_text(encoding="utf-8-sig"), 60)
        except subprocess.TimeoutExpired:
            return "word_pdf_export_timeout"
        if result.returncode == 30: return "word_unavailable"
        if result.returncode != 0 or not output.is_file(): return "word_pdf_export_failed"
    return None


def render_for_review(root, source):
    """Produce review artifacts; never claim that their contents were inspected."""
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    base = project_path(root, PurePosixPath(".editorlm/tmp/word-review"))
    base.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix=digest[:12] + "-", dir=base))
    pdf = directory / "document.pdf"
    result = {"status": "unavailable", "sourceSha256": digest, "visualVerified": False}
    if sys.platform == "linux":
        # Reuse the source renderer's isolated profile, process timeout and
        # passive private-copy rules. Never rewrite the generated DOCX.
        from office_renderer import DocumentRenderer
        class RenderUnavailable(RuntimeError):
            pass
        def fail(reason):
            raise RenderUnavailable(reason)
        try:
            derivative = DocumentRenderer(directory, fail, detach_template=True).render(source, directory)
        except RenderUnavailable as error:
            result["reason"] = str(error)
            return result
        pdf = Path(derivative["path"])
        result.update(renderer=derivative["renderer"], rendererVersion=derivative["rendererVersion"],
                      revisionPolicy=derivative["revisionPolicy"], linkPolicy=derivative["linkPolicy"])
    else:
        error = export_word_pdf(source, pdf)
        if error:
            result["reason"] = error
            return result
        result["renderer"] = "Microsoft Word"
    result["pdfPath"] = pdf.relative_to(root).as_posix()
    try:
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(str(pdf)) as document:
            pages = []
            for number in range(len(document)):
                page = document[number]
                try:
                    bitmap = page.render(scale=1.5)
                    try:
                        image = bitmap.to_pil()
                        try:
                            target = directory / f"page-{number + 1:04}.png"
                            image.save(target)
                        finally: image.close()
                    finally: bitmap.close()
                finally: page.close()
                pages.append({"page": number + 1, "imagePath": target.relative_to(root).as_posix()})
        if not pages: raise ValueError("empty_pdf")
    except ImportError:
        result["reason"] = "pdf_page_renderer_missing"
        return result
    except Exception:
        result["reason"] = "pdf_page_render_failed"
        return result
    result.update(status="ready_for_review", pages=pages, pageCount=len(pages))
    return result


def prepare_template(root, source, output_relative):
    """Create an editable copy, without guessing destinations or changing original parts."""
    if source.suffix.lower() == ".dot":
        raise ValueError("EDITORLM_WORD_DIAGNOSTIC word_template_dot_requires_conversion")
    if source.suffix.lower() not in (".dotx", ".docx") or not is_valid_docx(source):
        raise ValueError("Template preparation requires a valid DOTX or DOCX file.")
    output = project_path(root, work_path(output_relative, {".docx"}))
    if output.exists():
        raise ValueError("Output already exists; choose a new DOCX filename.")
    template_type = b"application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"
    document_type = b"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
    original_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="editorlm-template-") as directory:
        staged = Path(directory) / "working.docx"
        with zipfile.ZipFile(source) as original, zipfile.ZipFile(staged, "w") as copy:
            for entry in original.infolist():
                data = original.read(entry)
                if entry.filename == "[Content_Types].xml":
                    data = data.replace(template_type, document_type)
                copy.writestr(entry, data)
        if not is_valid_docx(staged):
            raise ValueError("Template preparation did not produce a valid DOCX.")
        if hashlib.sha256(source.read_bytes()).hexdigest() != original_hash:
            raise ValueError("Template changed during preparation; retry with the current template.")
        output.parent.mkdir(parents=True, exist_ok=True)
        # Exclusive creation protects an existing working document, including concurrent saves.
        with output.open("xb") as target, staged.open("rb") as prepared:
            shutil.copyfileobj(prepared, target)
    return {"status": "prepared_for_editing", "outputPath": output_relative,
            "templateSha256": original_hash, "visualVerified": False,
            "nextAction": "Inspect this working copy with native document tools and fill the appropriate paragraphs/tables using the approved content. No markers are required. Then call render_only with this DOCX and the original template; inspect every rendered page before delivery."}


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass
    parser = argparse.ArgumentParser(description="Create a DOCX from Markdown or HTML with local Word automation.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True)
    parser.add_argument("--output")
    parser.add_argument("--template")
    parser.add_argument("--open-in", choices=("none", "vscode", "word"))
    parser.add_argument("--force-fallback", action="store_true")
    parser.add_argument("--prepare-template", action="store_true", help="Copy source DOTX/DOCX to an editable work DOCX without requiring markers.")
    parser.add_argument("--render-only", action="store_true", help="Render an existing work DOCX without modifying it.")
    args = parser.parse_args(); root = Path(args.project_root).resolve()
    if args.open_in is None:
        args.open_in = "none" if args.render_only or args.prepare_template or sys.platform == "linux" else "word"
    if args.prepare_template:
        if args.render_only or args.force_fallback or args.template or not args.output:
            raise ValueError("prepare-template requires source template and output only; it cannot be combined with render-only or fallback.")
        template = existing_project_path(root, args.source)
        print(json.dumps(prepare_template(root, template, args.output), ensure_ascii=False))
        return
    source = existing_project_path(root, work_path(args.source, {".docx"} if args.render_only else {".md", ".html"}).as_posix())
    if not source.is_file(): raise ValueError("Source does not exist.")
    if args.render_only:
        if args.output or args.force_fallback: raise ValueError("render-only accepts source, optional template and open-in only.")
        if not is_valid_docx(source): raise ValueError("Source is not a valid DOCX.")
        from docx_validation import validate_docx
        template = existing_project_path(root, args.template) if args.template else None
        if template is not None and template.suffix.lower() not in (".docx", ".dotx"):
            raise ValueError("Validation templates must be DOCX or DOTX files.")
        validation = validate_docx(source, template, root)
        failed = any(item.get("status") == "failed" for item in validation.values() if isinstance(item, dict))
        # Failed checks are findings; the unchanged document is still rendered for review.
        resolutions = []
        review = stable_review(root, source, validation["sourceSha256"], resolutions)
        viewing = {"requested": args.open_in, "status": "not_opened"}
        if args.open_in == "word" and failed:
            viewing["reason"] = "validation_failed"
        elif args.open_in == "word":
            try:
                open_in_word(source)
                viewing["status"] = "opened" if os.name == "nt" else "unavailable"
            except RuntimeError as error:
                viewing.update(status="failed", reason=str(error))
        print(json.dumps({"outputPath": args.source, "resolutions": resolutions, "validation": validation, "review": review, "viewing": viewing}, ensure_ascii=False))
        return
    # Resolvable conditions never stop the work: each automatic resolution is
    # reported so the user can request a different one.
    resolutions = []
    output_relative = work_path(args.output, {".docx"}) if args.output else PurePosixPath(args.source.removesuffix(".delivery.md") + ".docx") if args.source.endswith(".delivery.md") else PurePosixPath(args.source).with_suffix(".docx")
    output = project_path(root, output_relative)
    if output.exists():
        output_relative = free_output_path(root, output_relative)
        output = project_path(root, output_relative)
        resolutions.append({"code": "output_renamed", "outputPath": output_relative.as_posix()})
    text = source.read_text(encoding="utf-8")
    language = artifact_language(root, missing=None)
    template, dot_template = select_template(root, args.template, text, resolutions)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
        temporary = Path(directory)
        if dot_template is not None:
            try:
                template = convert_dot_template(dot_template, temporary)
                resolutions.append({"code": "template_dot_converted"})
            except (WordUnavailable, RuntimeError, OSError, subprocess.TimeoutExpired):
                template = usable_default_template(root, text)
                resolutions.append({"code": "template_dot_unconvertible_default_used"})
        html = html_from_source(root, source, temporary)
        staged = temporary / "finalized.docx"
        if args.force_fallback:
            fallback(root, html, staged, text, template)
        else:
            try:
                powershell_word(html, staged, template)
                if not is_valid_docx(staged):
                    raise RuntimeError("Microsoft Word could not import the HTML and create the DOCX: invalid package")
            except WordUnavailable:
                fallback(root, html, staged, text, template)
                resolutions.append({"code": "word_unavailable_pandoc_used"})
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                staged.unlink(missing_ok=True)
                try:
                    fallback(root, html, staged, text, template)
                except RuntimeError:
                    raise RuntimeError(str(error) + "; the Pandoc fallback was also unavailable.") from error
                resolutions.append({"code": "word_import_failed_pandoc_used"})
        if not is_valid_docx(staged):
            raise RuntimeError("DOCX validation failed; no output was published.")
        from docx_creation import normalize_generated_docx
        normalization = normalize_generated_docx(staged, template, language)
        resolutions.extend(normalization["resolutions"])
        from docx_validation import validate_docx
        validation = validate_docx(staged, template, root, output)
        failures = sorted(name for name, item in validation.items()
                          if isinstance(item, dict) and item.get("status") == "failed")
        if failures:
            # Delivered with full results; never presented as verified.
            resolutions.append({"code": "validation_failed_delivered", "checks": failures})
        shutil.move(str(staged), output)
    review = stable_review(root, output, validation["sourceSha256"], resolutions)
    viewing = {"requested": args.open_in, "status": "not_opened"}
    if args.open_in == "word" and failures:
        viewing["reason"] = "validation_failed"
    elif args.open_in == "word":
        try:
            open_in_word(output)
            viewing["status"] = "opened" if os.name == "nt" else "unavailable"
        except RuntimeError as error:
            viewing.update(status="failed", reason=str(error))
    print(json.dumps({"outputPath": output_relative.as_posix(), "resolutions": resolutions,
                      "styles": {"added": normalization["addedStyles"], "mapped": normalization["mappedStyles"]},
                      "validation": validation, "review": review, "viewing": viewing}, ensure_ascii=False))


if __name__ == "__main__": main()
