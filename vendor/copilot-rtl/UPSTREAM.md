# Upstream and changes

Source: locally installed NabiKAZ.vscode-copilot-rtl 2.3.0, matching the reviewed
upstream source at https://github.com/NabiKAZ/vscode-copilot-rtl.
License: GPL-3.0-only; upstream notices and LICENSE.txt retained.
Font: bundled Vazirmatn, with its upstream font license retained in fonts/.

Original extension.js SHA-256:
af1b6d9cc76847f385f5ea495346e8bc018d3d4d46876e0cd02f47b9b74f6490
Original upstream rtl-fix.js SHA-256:
82f1beaf3eff48d0913b906c2619b79c55f7ba17c7163c70e9f7e96c26c0393a

EditorLM changes (2026-10-01):
- Own identity editorlm.copilot-rtl 2.3.2; original author attribution retained.
- patch.cjs maps integrity keys relative to out/, checks original bytes, preserves
  every integrity entry, updates the one intentional HTML checksum and records
  the original checksum for exact restoration. No blanket warning suppression.
- Preserve HTML indentation on removal; exclusive lock, atomic writes and rollback.
- Installer prepares while VS Code is closed, before the first profile window.
- Enable/Disable requests full exit/reopen because product metadata is cached.
- Hebrew native notification and dialog text is right-aligned with RTL direction,
  including notices beginning with an English product name. Reused English rows
  lose the Hebrew styling; action text, links and event handlers are untouched.
  This presentation runs independently of the Copilot chat direction setting.
- Updated script assets trigger close/reopen even when workbench HTML is unchanged.
- Upstream chat rendering and font assets are unchanged.

EditorLM correction (2026-10-02): removed upstream prompt-line CSS direction, alignment and transitions. Monaco owns input/caret/selection coordinates; independently moving view-line text caused a left caret with right-aligned Hebrew. Rendered chat and Hebrew notice handling remain intact.

EditorLM 2.3.4–2.3.7 (2026-10-04): restored Copilot prompt-input RTL through Monaco's own per-line
text direction, which renders RTL lines and keeps caret, arrow keys, selection and mouse hit
testing consistent. patch.cjs adds one marked hook to the line-direction resolver in
`vs/workbench/workbench.desktop.main.js`, updates only that integrity entry, records it in a
schema-2 receipt and removes it byte-exactly on Disable. An unknown bundle shape leaves the
bundle untouched. Only Copilot chat input models answer the hook; the `copilotRtl.direction`
setting applies: `auto` uses each line's first strong character, `rtl`/`ltr` force. The status-bar menu is the reliable switch; the upstream Ctrl+Alt+R binding is unchanged but may not reach VS Code on Windows, where Ctrl+Alt acts as AltGr.
