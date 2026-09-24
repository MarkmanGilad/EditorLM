> Archived on 2026-09-24. Historical plan/evidence; current behavior is described in the [Project Book](../../../../Project_Book/00_README.md). Remaining work is tracked in the active planning documents; this archive does not claim unresolved acceptance passed.

# Topic: delivery and validation

Load before finalizing or validating a deliverable. Modes and fields are in the tool schemas; the approval boundary and format rules are in the Finalize skill and its references.

## Routes

- Any available format-appropriate generator may create a deliverable under `work/`; managed creation remains available. `.delivery.md` is required for the managed Markdown route only. Existing artifacts go directly to format-specific validation and available visual review, without a Markdown round-trip. Template and RTL requirements, citation conversion, source protection and external-action approvals apply to every generator equally.
<!-- editorlm-evidence-pdf-tool: v3 -->
- Evidence PDFs follow the `editorlm-evidence-packet` skill and its approved selection contract.

<!-- editorlm-hebrew-docx-tool: v1 -->
## DOCX

- Creation validates before publication and adapts output to the selected template; unsupported requirements fail without publication. Word and fallback conversion both honor that template.
- Existing DOCX validation is read-only and can compare an optional project template. Do not describe unchecked references, directionality, template or visual checks as passed.

## HTML and PDF

- Creation needs a prepared delivery Markdown and output. Existing HTML/PDF validation preserves the input hash, checks local structure and internal links, and distinguishes unchecked template, visual and external-reference checks. PDF review images require an available local renderer and inspection before a visual-verification claim. HTML validation executes no scripts or network fetches.

## Cross-document references

- DOCX, HTML and PDF validation checks supported local cross-document references: target-file existence and, for targets under `work/`, HTML anchors, DOCX bookmarks and explicit PDF `#page=N` bounds; Word's separate anchor is checked with its relationship target. Files outside the project, symlinks and junctions, network and application URLs, query-dependent navigation and unsupported fragments stay unchecked. Source fragments need canonical source-location verification; a target or location check is neither evidence verification nor a viewer-click test.
