> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Stage 18 — Word HTML Finalization

**Status:** **Delivered and in regular use on Windows.** The managed tool, Hebrew DOTX/DOCX templates, Word-automation path, and no-Word Hebrew fallback are implemented and the Word route works in daily project work. The macOS real-Word path is committed release-blocking work in [Stage 23 — macOS Feature Parity](23_macOS_Feature_Parity.md); until it lands, macOS DOCX finalization uses the Pandoc fallback.

## Purpose

Add one managed local tool, `.editorlm/tools/finalize-word.py`, for an agent-approved request to create a DOCX through a locally installed Microsoft Word application. The tool accepts a Markdown or HTML working document beneath `work/` and writes a new `.docx` in the same folder by default; it never changes the input, a template, or any source file.

Markdown conversion is deterministic: the tool first invokes the managed Pandoc finalizer to create a temporary HTML file under `.editorlm/tmp/`. HTML input bypasses that conversion. The tool then uses Word to open the HTML and save a DOCX; this is an import operation, not an upload to a service and does not involve an AI model.

## Word availability and automatic saving

On Windows, detect the locally installed Word desktop application and automate it through its supported COM interface. Run Word invisibly where possible, disable alerts, open the local HTML, and call `SaveAs2` with Word's DOCX format and the exact absolute output path. When `--output` is omitted, that path is the source document's parent folder with its filename changed to `.docx`; Markdown's temporary HTML never changes this destination. Verify that the output exists and is a valid Office package. Therefore, **the DOCX can be saved automatically**; the user does not need to manually use Save As.

Do not change Word's global default save folder. Explicitly passing the source-folder output path makes saving reliable without altering the user's Word settings.

## Post-save viewing

The command supports `--open-in none|vscode|word`, defaulting to `word`.

- `vscode`: the agent opens the completed DOCX with the existing `editorlm_open_project_file` tool, which uses the project's configured local Office viewer. The Word automation closes its own document and quits its own Word instance first.
- `word`: the tool opens the completed DOCX in the Word instance it created, makes the window visible, and leaves both the document and that Word instance open for the user. It must not close or alter any pre-existing user-owned Word process.
- `none`: the tool closes its document and quits only its own Word instance after validation.

Word is never left open after a failed conversion or failed output validation.

On macOS, add the same behavior only after an automated test confirms the installed Microsoft Word version exposes the needed AppleScript operations. If Word is absent, automation access is denied, an interactive dialog appears, or output validation fails, do not claim that a DOCX was created through Word.

## Template contract

The command accepts an optional `--template` DOTX path. DOTX is the standard format for a reusable Word formatting template: Word creates a new DOCX from it, and the template remains unchanged. Template insertion is allowed only at one explicit marker, selected in this order:

1. A Word content control tagged `EditorLMContent`.
2. A Word bookmark named `EDITORLM_CONTENT`.

The tool clears only that range and inserts the converted HTML there, preserving the surrounding template layout, headers, footers, sections, and existing styles. A template without one of these markers is rejected rather than guessing a location.

Before selecting a default, determine whether the document is Hebrew/RTL from the project artifact-language setting and the document's first strong-direction characters. Treat either signal as Hebrew/RTL. An explicitly named DOTX template always wins. Otherwise, if several eligible DOTX templates exist, the agent lists their filenames and asks the user to select one; it does not guess. If no choice is needed, Hebrew/RTL output uses `.editorlm/templates/defaults/Hebrew-Template.dotx`; non-RTL output uses the single applicable template only when one exists.

## Fallback without Word

When Word is not available, use Pandoc locally rather than trying to install Word or use a cloud service. The fallback first creates the same clean semantic HTML used by the Word route, then Pandoc converts that HTML to DOCX. For Hebrew or mixed-direction documents it uses `.editorlm/templates/defaults/Hebrew-Template.docx` as Pandoc's reference document. This preserves supported headings, lists, links, emphasis, tables, and semantic HTML; it must never pass the raw Markdown browser-preview wrapper to a simple line-based builder. The fallback must state that Word import was unavailable.

## Command shape and safety

```text
finalize-word.py --source work/document.md [--output work/document.docx] [--template sources/templates/letter.dotx] [--open-in none|vscode|word]
```

- Accept only `.md` or `.html` sources and `.docx` outputs beneath `work/`; omit `--output` to save alongside the source. The Word route accepts `.dotx` templates from `sources/templates/` or the managed template directory; the no-Word fallback uses the managed DOCX template.
- Stage generated HTML and Word's temporary files beneath `.editorlm/tmp/`, then publish only a validated DOCX to `work/`.
- Reject traversal, a missing source/template/marker, output overwrite unless explicitly requested, Word macro-enabled formats, and a template outside the allowed locations.
- Do not start, close, or interfere with a user-owned Word process; do not transmit document contents outside the computer.
- Preserve the existing Hebrew bidi/language rules. Word import must not override a template's protected header, footer, section, or default language settings.

## Validation and release tests

1. Markdown with headings, lists, tables, links, Hebrew, English, and mixed-direction text produces semantic HTML without an AI call.
2. A Windows Word integration test opens the generated HTML, automatically saves a valid DOCX, and confirms the original input and template bytes are unchanged.
3. Content-control and bookmark templates receive content only at the marker; headers, footers, sections, and surrounding text remain unchanged.
4. Hebrew/RTL detection uses both project language and document text; the agent lists multiple eligible templates and asks the user to choose. The managed Hebrew DOTX template is selected by default for Word automation only when no choice is required; the managed Hebrew DOCX template is selected for the no-Word fallback. Both rendered outputs have correct direction, lists, punctuation, and filename fields.
5. Missing Word uses the Pandoc HTML-to-DOCX fallback. A denied or failed Word HTML import, missing marker, invalid output, or failed fallback conversion publishes no partial DOCX.
6. A real Word-rendered Hebrew and mixed Hebrew/English output is visually inspected on every page before release. macOS support remains unavailable until the corresponding real-Word test passes.
7. `--open-in vscode` opens the completed file through the existing VS Code viewer; `--open-in word` visibly leaves only the tool-owned Word window open; and `none` closes only the tool-owned instance.

## Skill and user-facing guidance changes

Update the managed `finalize` skill and its DOCX-template reference only after the tool and tests exist. They must route a requested DOCX through Word when available, explain that saving is automatic, detect Hebrew/RTL before default selection, list multiple eligible templates for the agent to present to the user, and identify the fallback accurately. For a successful Word conversion, the skill defaults to `--open-in word`, leaving the completed tool-owned Word window open for the user; `--open-in vscode` and `--open-in none` remain explicit user choices. Source Processing remains unchanged: HTML source extraction continues to use `extract-html.py` and is unrelated to this delivery tool.
