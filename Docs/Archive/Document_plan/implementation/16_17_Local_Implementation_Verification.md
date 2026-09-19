> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.
> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.

# Local implementation verification — notebooks and visual sources

Updated: 2026-09-15. Latest verified local package: client 2.2.9; local service catalog: 67. The VSIX is built and verified in isolation, but not installed or accepted in agent hosts; catalog 67 is not published. Earlier version-specific sections are historical records.

## Completed locally

- Shared Python/TypeScript schema 5: typed cells/slides, stable component locations, deduplicated image bytes and separate occurrence decisions. PPTX render-only and unsupported notebook candidates have no invented image path.
- Notebook extraction never executes cells. Per-output and total limits are available through MCP; exhausted totals preserve later cells/images and explicit zero-line markers. Truncation alone does not block completion. No omission-approval mechanism was added.
- Asset viewing verifies source/map/asset hashes and MIME, uses existing crop/cache/lease limits, and changes no review state. SVG fails explicitly pending an accepted safe Draw route.
- Bounded visual queues and version-bound submissions publish immutable canonical/map snapshots. Visual readings retain their distinct origin; changed canonical hashes invalidate affected summaries. Identical submissions and identical extraction requests preserve the current publication. Changed limits retain historical readings for context checking without silently resolving the new queue.
- Completion, status, corpus navigation and embedding selection use the shared coverage gate. PDF/image OCR remains separate. Existing PPTX completion flags cannot bypass it.
- Optional immutable `acquisition` metadata is accepted by the existing source-record updater. Public repository files require the exact commit/path/hash; Colab Drive acquisition has no invented commit.
- Short format references and shared asset instructions are prepared locally. Current local Source Processing and Tool Guide require client 2.2.9 (catalog 67); catalog 63 remains the last verified live interim service.

## Verification performed

- Final candidate regression: 604 tests, 600 passed, four existing optional tests skipped, zero failures. Managed-service tests were included with the existing dedicated Python environment. The focused notebook/PPTX workflow tests passed again after removing the unused legacy PPTX extractor.
- Managed service: 126 Python tests passed, including full-payload reference inclusion and length budgets.
- Notebook integration: extraction → PNG viewing → qualified visual publication → summary → complete → local embedding-source selection. Omitted output was absent from the embedding input; changing limits re-extracted the unchanged source. No provider embedding call was made.
- Notebook resource fixture: 54,580,641 input bytes, 219 canonical bytes, one deduplicated image and two occurrences. Fresh-process peak working set: 140,795,904 bytes; extraction about 0.28 seconds. No raw-file-size rejection.
- PPTX extraction fixtures: grouped Hebrew text, hidden slides, notes, duplicate images and unknown candidates; malformed XML, external references, OLE and UTF-16 entity declarations rejected.
- Installed LibreOffice 26.8.0.3: three slides exported once each, including the hidden slide; no note pages; preserved dimensions/order; one PDF derivative reused across page requests. The 24 evidence-PDF tests passed after extracting the common Office process helper.

## Current fidelity and completion finding

The original synthetic fixture exposed differences between PowerPoint and Impress. Subsequent testing on the authorized real presentation established that the scoped Latin-theme repair resolves the observed table wrapping/overlap; the integrated renderer reproduced the inspected output. Images report `visualFidelity: limited`. The former blanket code-level PPTX block has been removed; current source, canonical and location-map hashes plus resolved material coverage govern completion. Successful rendering alone never establishes complete.

After the review fixes, freshly extracted the original real presentation in a dedicated local test project (no source modification). Its 215 occurrences include 169 pictures, 15 backgrounds, 13 grouped slide layouts, 10 dynamic/extension items, seven unknown objects and one external link. All 215 were pending; the actual registered visual-coverage gate returned false. This is not a completed semantic review or full acceptance of that deck. The existing whole-source review and required summary must still be performed before claiming it complete. In particular, the original external-link preflight limitation remains; the earlier renderer experiment used a separately neutralized copy.

Artifacts remain under ignored `output/pptx-review-gate/` and the prior local fidelity directories. Original content is not reproduced in this report.

## Remaining gates

- Complete representative per-source visual acceptance, including SmartArt/equations, and the real deck’s pending reviews. Completion is enabled conditionally on current coverage; general renderer fidelity is not claimed.
- Accept a safe SVG/Draw path or retain its explicit unresolved state.
- Install and exercise the notebook candidate in a dedicated project in both Codex and Claude Code, including interrupted/resumed work and the writing-readiness interaction from plan 15.
- Approved public Colab acquisition and network behavior, original-file citation opening, macOS acceptance and actual retrieval of visual-only information remain unverified.
- Publish the compatible client and catalog only after their acceptance gates. Plan 18's skill remains a separate subsequent round; its acquisition-record foundation is present.

## Packaged candidate — 2026-09-15

`output/editorlm-2.2.7.vsix` was built with the existing cached VSCE tool, without installing dependencies. Isolated extension-module loading and tokenizer/WASM execution passed through `scripts/verify-vsix.py`. SHA-256: `203b177e7a1a466e2df3fdbd3888ee645a6b231c5fcf808bd78a4a12341cc1bd`.

The candidate has not been installed into a user profile, no new EXE was built, and catalog 64 has not been deployed. The previously verified release installers are retained. Test logs are under `output/16-17-checks/`; comparison exports are under `output/pptx-fidelity/`. These are ignored local test artifacts. Implementation changes remain uncommitted for review; only the earlier authenticated interim catalog-63 release was committed, pushed and deployed.

## GitHub client preparation — 2026-09-15

- Client 2.2.8 prebundles `github-projects/SKILL.md`. Existing signed core releases keep it hidden; a future core declaration installs it for each selected host. Missing mandatory core skills and unknown declarations still fail; withdrawing GitHub retires its unchanged managed envelope.
- The unsigned capability builder omits GitHub while absent from the service manifest and rejects an activation entry without the expected core body. Once the body is registered, it derives the skill metadata from the bundled envelope and requires client 2.2.8 or the higher service minimum. Existing signed releases were not modified. Body acceptance, service publication and signed capability activation remain plan 18; publish the body before enabling discovery.
- Focused capability/project tests: 112 passed. Full regression: 606 tests, 602 passed, four existing skips, zero failures; TypeScript compilation passed. No live-host discovery or network acceptance is claimed by these filesystem tests.
- Updated package: `output/editorlm-2.2.8.vsix`. Isolated extension-module loading and tokenizer/WASM execution passed; packaged GitHub envelope bytes and activation-filter presence checked. SHA-256: `cb42f114179ee81ccdc3c899aba82baac23e0e5b1d3f830618d52a8aa744b534`.
- Plans 16–18 now share the basic authorized Colab/GitHub clone/raw network experiment; those tests remain pending. Plan 15's readiness fix and the PPTX fidelity block are unchanged. No candidate installation, EXE, service deployment or commit was performed in this update.

## Hebrew fidelity diagnosis — 2026-09-15

The synthetic original remains byte-identical (SHA-256 starts `e0a9b4f31a93`). No user presentation, system fonts, installed Office profile, product renderer, or completion gate was changed. Diagnostic copies and results are under `output/pptx-fidelity/diagnosis/` and `variants/`; `diagnosis/comparison.html` shows the reference and experimental renders side by side.

- The original slide has no explicit complex-script font or language on its runs. Its theme contains Hebrew script fonts; PowerPoint reports the title's Latin font as Calibri and complex-script font as `+mn-cs`. This is an inheritance/default-resolution case, not evidence that Hebrew fonts are absent: Arial and Calibri are installed.
- The earlier Impress PDF embedded GuttmanStamNormal for Hebrew. A fresh render with actual user-context font access used NachlieliCLM-Light instead. This establishes environment-sensitive fallback selection, not proven randomness or a missing-font installation requirement.
- An isolated profile with `DefaultLocale_CTL=he-IL` and CTL enabled did not change that fallback. Explicit run language `he-IL` and explicit paragraph `rtl=0`, tested independently, also did not fix it.
- Setting complex-script font Calibri on a diagnostic copy removed the decorative font substitution. Its rendered Hebrew/number order, spacing and weight still differed from the unchanged PowerPoint PNG reference; adding `rtl=0` did not establish fidelity. This experiment changes style and is not an acceptable production repair for arbitrary originals.
- Saving a separate copy through installed PowerPoint and rendering that copy through Impress still selected NachlieliCLM-Light. A PowerPoint save alone is therefore not a verified repair for this fixture.

Conclusion: the tested configuration changes do not repair the acceptance failure. Font-default resolution and bidirectional layout remain separate observed differences. This does not establish that every Hebrew presentation fails, and does not justify a universal font rewrite or disabling the gate. The code remains unchanged; no new VSIX, deployment or code-test claim is attached to this diagnosis. Under plan 16 section 9, switching production rendering to installed PowerPoint requires an explicit product decision. A native Windows path would still require separate implementation and acceptance, with unsupported hosts retaining partial status.

## Installed PowerPoint experiment — 2026-09-15

The user selected installed PowerPoint and then required an experiment before product-code changes. The initial product edit was reverted; the prototype exists only under ignored `output/pptx-fidelity/`. Product rendering and completion gates remain unchanged.

- Tested installed PowerPoint 16.0.20326.20144 on the same original three-slide fixture, opened read-only. Source SHA-256 remained `e0a9b4f31a93b63dd1a6793c2a8738a3a25ee08b7b6915a21f03a37d9e5dda2f`; the original second slide remained hidden.
- PDF export required an explicit COM PrintRange object. PrintHiddenSlides alone still yielded two pages in this experiment. Temporarily clearing slide-hidden flags only in the in-memory presentation produced all three pages; the presentation was closed without saving. A production path must preserve original hidden metadata and discard in-memory changes reliably.
- Verified three pages in original order, each 864 × 486 points, with the hidden chart slide present once and note text absent. Compared all three PDF rasterizations visually against the existing native PNG exports. Hebrew font selection, text/number placement, table, chart, code and image matched the reference in this fixture; minor antialiasing/line rasterization differences remain.
- Reused the existing PowerPoint session for the passive fixture without changing its application settings or closing other presentations. This is not yet a full test of user-session coexistence, timeout recovery or application ownership. The initial prototype's blanket busy check was too restrictive for the existing session and is not a production decision.
- Outputs: `output/pptx-fidelity/native-pdf/powerpoint.pdf`, `Slide1.png`–`Slide3.png`, `report.json`; prototype scripts remain test artifacts. No installer, client version change, deployment, or full-suite rerun for this experiment.

Result: the native route passes the bounded Hebrew failure reproduction and hidden-slide mapping experiment. It is not general acceptance for SmartArt, equations, missing fonts, unsafe packages, other machines, or macOS. Next is product integration with lifecycle safety, cache identity, verified per-source coverage and corresponding tests; the PPTX completion block has not been removed.

## Theme-only Impress experiment — 2026-09-15

At the user's request, tested the proposed theme repair without changing product code. In temporary PPTX copies only, each theme major/minor font group with an empty `a:cs/@typeface` and a Hebrew script font received that Hebrew typeface. Non-theme ZIP parts remained byte-identical, repeat application made no further changes, and the original fixture hashes were preserved. LibreOffice version: 26.8.0.3. Artifacts and machine-readable results: `output/pptx-theme-experiment/`; experiment driver: `output/pptx-fidelity/theme-experiment.py`.

- **Confirmed the font diagnosis.** On the old fixture, the patched derivative embedded ArialMT instead of NachlieliCLM-Light. The original LTR Hebrew/number placement still differed from the PowerPoint reference, which is insufficient grounds for declaring a general Hebrew failure.
- **Proper RTL fixture.** Generated a separate two-slide fixture with explicit RTL/right-aligned paragraphs, language metadata and theme-font references. The patched Hebrew text was readable and the tested numbers, percent, parentheses and version string retained the expected order against direct PowerPoint PNG exports. This supports the proposed direction; it is not acceptance on a real user presentation.
- **Mixed-script limitation.** Tested Hebrew/Arabic/English, then a theme explicitly requesting Hebrew Arial and Arabic Times New Roman. Global `cs=Arial` causes Impress to use Arial for Arabic as well; the patched PDF contained no Times New Roman. The Arabic remained visually readable in this sample, but per-script font intent is not preserved. A generic unconditional theme patch is therefore not validated for mixed complex scripts.
- **Independent visual mismatch.** The proper-RTL chart showed blue/red bars in the native reference, while Impress showed both bars blue both before and after the theme patch. Categories and values 2/5 remained visible. This is not caused or fixed by the theme repair; color can be evidentiary in other charts, so text legibility alone cannot close the visual fidelity gate.

The earlier conclusion that the synthetic LTR fixture establishes a broad Hebrew failure is withdrawn. Theme repair is a promising bounded approach for Hebrew; neither global application to arbitrary scripts nor general chart fidelity has been established. No production renderer, source processing code, completion gate, installer or deployed catalog was changed. Next: an explicitly selected real Hebrew presentation, and a decision on restricting the repair to appropriate script scope before implementation.

## Authorized real-presentation theme experiment — 2026-09-15

The user explicitly selected one real Hebrew presentation. Its originals and derived content remain local; identifying paths, slide images and source text are not copied into this repository report. Diagnostic artifacts are under ignored `output/pptx-real-theme/`.

- Fifteen slides, 256 explicitly RTL paragraphs, no Arabic text detected. Both theme font groups had empty complex-script font definitions and Hebrew script choices. Compared LibreOffice 26.8.0.3 baseline and theme-patched copies with direct PowerPoint PNG exports of all original slides.
- One external hyperlink was neutralized equally in both conversion copies for the isolated test. Only theme XML parts differed between those two copies. Native reference exports opened the original read-only; the source SHA-256 was checked unchanged after export and review. This does not verify hyperlink behavior or the product's current external-reference rejection policy.
- Reviewed all fifteen native/patched pairs at overview resolution and inspected slides 3, 6 and 11 at full exported resolution; baseline slide 6 was also inspected to separate existing defects from regressions.
- Theme repair materially improves Hebrew font selection. Nevertheless, a decimal table value that fits in the native reference and unpatched Impress output splits across lines after the patch on slide 6. Signed values also wrap or show a different sign position. On slide 11 an expanded table cell overlaps the next table and partly obscures its value. These are visual-evidence risks, not merely pixel or styling differences.

Conclusion: theme repair alone is insufficient for visual acceptance of this real deck. The broad earlier claim about Hebrew was too strong, but the narrower gate requiring legible values and faithful visual relationships still fails here. Direct native PowerPoint slide export is the recommended next integration experiment/path for this case; no product code, completion gate, package or deployment was changed. The existing native route still needs lifecycle, failure and platform acceptance before release.

## Hybrid design update — 2026-09-15

The user approved updating the plan to installed PowerPoint as the primary Windows renderer (direct slide PNG export from a temporary copy), with explicitly limited Impress fallback. Completion depends on valid canonical extraction and material visual coverage, not renderer availability or the fidelity label alone. Missing or conflicting labels, legends and spatial relationships remain unresolved; canonical values do not erase visual gaps. The plan now specifies lifecycle/timeout limitations, derivative identity and matching Python/TypeScript coverage checks.

This is a documentation-only design update. Earlier experiment findings remain evidence and are not retrospectively marked passed. No hybrid implementation, completion-gate removal, managed-skill publication, package build or test execution is claimed by this entry.

## Latin-theme follow-up experiment — 2026-09-15

At the user's request, paused hybrid implementation and tested copying the theme Latin typeface into empty complex-script definitions, only in temporary derivatives. The real deck used Calibri Light for major fonts and Calibri for minor fonts; both mixed-script fixtures used Calibri. All fifteen real slides rendered, as did both two-slide mixed fixtures. Input hashes remained unchanged; the real-deck experiment reused the same hyperlink-neutralized baseline as the preceding test. Artifacts: ignored `output/pptx-latin-theme/`; driver: `output/pptx-fidelity/latin-theme-experiment.py`.

- Reviewed all fifteen real-slide comparison pairs at overview resolution and slides 6 and 11 at full exported resolution. The observed decimal/signed-value line wrapping and table overlap are resolved. Sign placement still differs from PowerPoint in RTL cells. Some text wrapping, heading weight and font choices differ, without observed clipping in this review.
- Both mixed-script second slides remain readable, including the fixture requesting distinct Arabic and Hebrew fonts. This confirms glyph rendering in these samples, not preservation of script-specific font intent: the derivative renders both in Calibri.
- The earlier inference that the table wrapping requires changing Impress's layout engine is not supported: changing the selected font resolves this reproduction. The independent chart-color discrepancy has not been repaired by this experiment; meaningful color/legend differences must remain open visual issues even when canonical numeric values are available.

Result: these samples support retaining Impress as a limited renderer and deferring PowerPoint integration, with text/table values taken from canonical extraction and material visual gaps assessed separately. They do not establish a universal Latin-font substitution rule: other theme fonts, unavailable fonts and glyph-coverage fallback still require implementation and tests. Product code and the completion gate remain unchanged; no new build, deployment or full-suite run is claimed. The hybrid design above is paused pending reconciliation with this result.


## Integrated limited Impress path — 2026-09-15

Implemented the approved Latin-theme direction in the product renderer. Only installed Windows Calibri/Calibri Light families are eligible; missing/unknown families remain unchanged. Existing explicit complex-script fonts are preserved. The renderer validates the passive package first, patches a temporary copy only, and keeps the isolated Impress PDF pipeline, hidden-slide mapping and safety checks. Cache identity now includes preprocessing version and actual eligible font-file hashes. Image responses identify `renderer: impress` and `visualFidelity: limited`.

Removed the unconditional PPTX completion block in Python and TypeScript. Existing source/canonical/map hash checks and per-occurrence pending/unresolved counts still govern visual readiness; legacy records without coverage fail. Status routes incomplete coverage to extraction/review instead of requesting a renderer update. The short PPTX reference requires canonical text/table values and leaves material color/label/spatial conflicts unresolved. Plans 15–17 and README reflect deferred PowerPoint integration.

The changed service guidance is staged locally as catalog 65 / Source Processing 1.0.42, with minimum client 2.2.9 so it cannot be advertised as supported by the previously packaged 2.2.8 client. No new VSIX, installation, service publication, commit or push was performed.

Verification: five focused Python extraction/theme/coverage tests and five Node contract/review tests passed; 25 skill-store tests passed; all 27 renderer integration tests passed with normal Windows access, including the added font-policy cache invalidation and limited-renderer metadata assertions. The sandboxed renderer run had a child-path rejection; the normal-access rerun passed. Integrated rendering of the previously authorized neutralized real-deck copy produced all 15 slides; slides 6 and 11 were pixel-identical to the visually inspected Latin experiment. Originals were not modified. The initial full regression exposed Python CRLF output (corrected to required LF) and an incorrectly selected service Python lacking dependencies (rerun using the existing service runtime).

Final regression result: the 606-test Node run passed 601 with four existing skips and one outdated minimum-client expectation. Updated that expectation to 2.2.9; the complete affected server-skill test group then passed, including all 126 Python service tests. Together with the passing renderer and theme tests above, no known test failure remains. TypeScript compilation and `git diff --check` passed. Logs: ignored `output/impress-implementation-tests.log` and `output/impress-service-retest.log`.


## Code-review corrections — 2026-09-15

- Unsupported notebook MIME bundles/types and inline image formats now produce canonical markers and pathless, initially unresolved candidates. The payload is hashed, not copied into canonical evidence or executed. Later cells continue. Literal `base64,` prose is preserved. Python and TypeScript agree on notebook JSON candidates; the viewer reports that no static representation exists instead of suggesting a slide number.
- Plain unstyled/unmerged tables retain canonical text without a separate candidate. Styled/merged tables, connectors and empty shapes are grouped into one layout candidate per slide; meaningful colors and spatial relationships still require review. Transitions are ignored. Timing is retained for build/animation/media commands; unknown extensions remain explicit. SmartArt text is extracted from its linked diagram data part while its visual relationships remain candidates.
- Visual submission accepts either the existing single item or 1–50 `items` at one version/map hash, validates all before publication, rejects duplicates/foreign IDs and publishes one canonical/map pair for the batch. Extraction revision 2 forces an explicit re-extraction to apply changed extraction rules instead of incorrectly retaining an old map.
- Impress conversion timeout scales with slide count (80–600 seconds). Source/derivative safety rules are unchanged. Local guidance advances to catalog 66, Source Processing 1.0.43 and Tool Guide 1.0.24, minimum client 2.2.9. Package remains 2.2.8 until the next actual build; no package/publication is claimed.
- Broad font fallback is deliberately not added: Arial caused the observed numeric wrapping regression. Additional fonts/platforms require their own acceptance. Snapshot deletion is deferred: `visualBase` and `priorVisualMap` reference older snapshots, and concurrent readers also need protection. Keeping only the current pair plus one without reference/reader-aware retention would break correctness. Batching reduces duplicate publications but is not represented as garbage collection.

The current fidelity section above replaces the obsolete blanket-block claim and records the actual fresh real-deck gate result (215 pending, gate false). It does not claim a semantic review or whole-deck completion. No commit, push, installation or service deployment was performed.

Review-fix verification: full Node regression/TypeScript build passed (607 tests: 603 passed, four existing skips, zero failures), including the 126 Python service tests. Seven notebook and seven PPTX Python tests passed separately, covering unsupported representations, later-cell continuity, grouped layouts, ignored transitions and canonical SmartArt text. Atomic batch tests verify duplicate/foreign-item rollback, stale-version rejection and exactly one publication pair. `git diff --check` passed. Log: ignored `output/review-fixes-tests.log`.

All 27 renderer integration tests also passed after these corrections with normal Windows access.


## Client 2.2.9 package — 2026-09-15

Corrected both mojibake ranges in `visualReview.ts` to ASCII `1-50`; the entire file now contains no non-ASCII characters. Unsupported notebook viewing now directs the agent to decide from cell context rather than suggesting a slide. The notebook reference explicitly permits `not_material` when context establishes irrelevance, otherwise `unresolved`; its 204-word body remains within budget. Local catalog 67 / Source Processing 1.0.44 retains minimum client 2.2.9. Updated package.json and the root package-lock versions to 2.2.9.

Full regression and TypeScript compilation passed: 607 tests, 603 passed, four existing skips, zero failures. Built `output/editorlm-2.2.9.vsix` with the existing cached VSCE (no dependency installation). Isolated extension-module loading and tokenizer/WASM execution passed. Compared the packaged notebook/PPTX/Office/render Python files and compiled visual-review module byte-for-byte with the tested source/output; checked the packaged ASCII message and version.

Package: 19,945,436 bytes. SHA-256: `304884e6cb0fbc7f3bf01fb661e6287873185d3fac778b9f1f680471e7676c51`. Logs: ignored `output/client-2.2.9-tests.log` and `output/client-2.2.9-package.log`. Existing verified release installers are preserved; this VSIX is a local acceptance candidate, not a released installer pair. No installation, EXE build, service deployment, commit or push was performed. Next: dedicated-project installation and acceptance in both agent hosts, with compatible managed guidance.


## Coordinated neutral retrieval guidance — 2026-09-16

The user approved including route-neutral source navigation in the coordinated plans 15–17 publication. Catalog 68 versions every skill whose assembled body includes the shared reference. Source Processing remains gated to client 2.2.9; the existing verified 2.2.9 VSIX is the compatible acceptance candidate. This update does not publish a new installer pair or install the candidate.

The shared source-reference rule lets the agent choose and combine the corpus map, summaries, semantic search, canonical reading and original locations without a preferred route. Research and Evidence Review defer route selection to that rule. Required source processing, summary production, embedding, original-evidence verification and the plan-15 readiness check remain mandatory. Existing slide/cell provenance and raw-notebook restrictions are preserved.

Independent static behavioral walkthrough (not a live Codex/Claude host acceptance test):

| Scenario | Observed interpretation of current guidance |
| --- | --- |
| Focused query on complete sources | Agent may select search, summaries or canonical reading; material findings still require original evidence. |
| Comparison of complete sources | Agent chooses the reading strategy; no forced summary-first or RAG-first sequence. Completeness remains its responsibility. |
| Writing from a PPTX with a material visual gap | Readiness blocks treating incomplete material as final writing evidence; complete approved processing first or request the missing scope. |
| Writing from a notebook with pending visual review | Readable raw JSON is not an escape route; process stored visual content and refresh affected artifacts before final use. |

No blocking contradiction was found. Metadata/status checks and original-evidence verification are prerequisites, not a preference for one retrieval method. Live-host acceptance remains open; this walkthrough is not recorded as proving actual agent behavior.

Publication completed from commit `8aa5030806f103e47e401f7b2f01f3370c059f54`: both required CI jobs passed, Render deployment `dep-dakrbqlbedkc73c7vt3g` is Live, and public checks returned catalog 68 / dataset 1.0.0 and HTTP 401 for anonymous skill access. [Deployment receipt](../../Operations/Managed_Service_Deployment.md) records the remaining authenticated read-back and client acceptance; this server publication did not install client 2.2.9 or release a full installer pair.

Publication verification: the full 607-test Node run compiled successfully and passed 599, with four existing skips and four environment failures (Windows DPAPI sandbox access and the default Python service runtime). Reran all four affected test files with normal Windows access and the existing `.test-runtime` service Python: all 24 tests passed, including 126 service tests. After catalog-68 versioning, the complete managed-service validation passed again (126 tests and Python compilation). Logs remain local under ignored `output/coordinated-15-17-tests.log`, `output/coordinated-15-17-recheck.log`, and `output/coordinated-catalog68-service.log`. No package installation or source-document processing was used for these checks. CI and deployment results are recorded separately in Managed Service Deployment.
