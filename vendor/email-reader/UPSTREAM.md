# EditorLM Email Reader — upstream and local changes

Source: `VictorChen.email-reader` 0.2.6 from the Visual Studio Marketplace (MIT, see `LICENSE`).
The upstream repository linked from the Marketplace (`github.com/victorchentw/email_reader_vscodeextension`)
was not publicly reachable on 2026-09-27, so `out/` holds the published compiled JavaScript of 0.2.6.

Local changes (EditorLM 0.2.7):

1. `out/loadMsg.js` — `deEncapsulateSync` receives `decode` (iconv-lite). Without it, MSG bodies that exist only as
   RTF-encapsulated HTML (common for Outlook/Exchange Hebrew mail, font charset 177 under `\ansicpg1252`) threw
   `Unknown encoding`, and the viewer fell back to a left-aligned plain-text `<pre>`.
2. `out/loadMsg.js` — the plain-text fallback is `<pre dir="auto">`.
3. `out/loadEml.js` — plain-text EML bodies (`textAsHtml`) are wrapped in `<div dir="auto">`.
4. Identity renamed so it can coexist with the Marketplace extension: publisher `editorlm`, view types
   `editorlm-email-reader.eml|msg`, commands `editorlm-email-reader.*`, file-system schemes `editorlm-eml|msg`.

Build: `npm run package:email` (bundles `out/extension.js` with esbuild into `dist/extension.js`).

The automatic MSG converter shares `out/msgParser.js` and `out/emailMarkdown.js`
with the viewer. `out/convertMsg.js` writes the body and indexed, sanitized
attachment names without VS Code or network access. Strict automatic parsing
fails on unreadable attachments instead of silently omitting them. Rebuild its
checked-in managed runtime with `node scripts/build-msg-converter.cjs` from the
repository root using the already installed Email Reader dependencies.
