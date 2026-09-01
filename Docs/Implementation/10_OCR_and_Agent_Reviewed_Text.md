# Stage 10 — OCR and Agent-Reviewed Text

**Status:** **Finished and packaged in version 0.2.8.** Targeted visual verification, universal page-aware readable text, and mixed per-page selectable/OCR/agent-vision routing are implemented and automated-tested. Remaining release evaluation is tracked only in Stage 15.

## Implemented summary

- Added managed `.editorlm/tools/ocr-source.py` for PDF, PNG, JPEG, BMP, TIFF, and WebP. It preserves usable selectable PDF text and renders only scanned or defective pages with pinned `pypdfium2` at 300 DPI.
- Added local Tesseract 5.5.3 `eng+heb` recognition, OSD orientation attempts, TSV confidence/bounding boxes, source/runtime fingerprints, resumable page manifests, deterministic review sampling, and separate raw/reviewed artifacts.
- Canonical `parsed-text.txt`, `location-map.json`, and a completed registry record appear only after every queued item is confirmed, corrected, or explicitly unresolved. Originals are never changed.
- The Windows installers verify and provision a pinned Universität Mannheim runtime below `%LOCALAPPDATA%\EditorLM\runtime\ocr\`; the private Python runtime pins Pillow 12.3.0 and pypdfium2 5.13.0.
- Automated tests cover review gating, correction, provenance, source preservation, and resume. A real Windows trial verified exact English/Hebrew recognition for an image and scanned PDF, mixed-PDF selective OCR, review completion, and unchanged source hashes.
- Added `ocr-source.py --agent-vision`, which renders non-selectable pages without starting Tesseract and requires a complete visible page transcription or an explicit unresolved result before publishing provisional readable text.
- The managed Source Processing skill now chooses one complete route: `convertible-sources.md` for directly readable or locally convertible material, or `visual-sources.md` for scanned and image-based material. The visual route owns OCR, bounded visual review, unresolved-page reporting, both summaries, and corpus completion without a second routing step.
- Later corrections replace the complete page entry in `ocr/corrections.jsonl` and rebuild `parsed-text.txt` and its location map; agents are explicitly prohibited from editing canonical parsed text directly.

The beta retains every rendered scanned page locally for review, reproducibility, and resume. These artifacts are rebuildable and gitignored. The targeted-verification design below supersedes older statements in this document that imply Tesseract or a second full-page visual pass is required for every Hebrew page.

## Goal

Make scanned PDFs and text-heavy images usable as source-grounded evidence without changing the originals. Usable selectable text remains authoritative. Conventional English print may use local OCR; Hebrew, structurally mixed, or uncertain pages use agent vision. Codex verifies material supporting spans, exact-value fields, anomalies, and a deterministic sample against rendered originals before summarization and embedding continue. OCR confidence is a supplemental signal, not a sufficient quality gate.

## User flow

Scanned-text conversion is part of an approved Source Processing scope, not a separate workflow stage shown to the user and not a new panel button.

1. The normal extractor first attempts selectable-text extraction.
2. It detects pages or images that need conversion and preserves exact physical-page identity.
3. Each page follows its selected OCR or agent-vision path independently within a mixed source.
4. EditorLM creates page artifacts, typed/legacy location data, available confidence signals, and a review queue.
5. Codex verifies material evidence, exact fields, anomalies, and the deterministic sample against original page images. It may correct derived text, but never the source file.
6. Unreadable text remains explicitly marked as uncertain or missing; Codex must not guess.
7. After review, the normal Level A–C summaries, corpus map, and automatic embedding use the reviewed readable text.

The existing approval for that source-processing scope covers local OCR and the necessary Codex review. Do not add per-page approval prompts. If a future design sends images to a service other than the user's existing Codex session, it requires a separate product and privacy decision.

## Product boundary

- Files under `sources/` are immutable.
- OCR, rendered pages, corrections, and review records are derived local artifacts under `.editorlm/processed/<source-id>/`.
- The first implementation is local and does not call a cloud OCR provider.
- EditorLM owns deterministic rendering, OCR execution, confidence/location capture, and the review queue.
- Codex owns judgment: checking uncertain regions, making readable corrections, preserving uncertainty, and creating the normal summaries.
- OCR output is evidence-navigation material, not automatically verified ground truth.
- Handwriting, damaged scans, complex tables, mathematical notation, and unusual scripts may remain unresolved and must be reported honestly.
- OCR must not become a second document editor, general image-analysis engine, or replacement for the existing non-text visual-description rule.

## Stage 10A — Tesseract capability and packaging spike

Before final implementation, verify a pinned Tesseract 5 pipeline with a narrowly selected local PDF page renderer. The spike must confirm:

- English and Hebrew printed-text recognition;
- word or line confidence values;
- page coordinates or bounding boxes;
- orientation handling;
- deterministic command-line or library invocation;
- redistribution terms compatible with EditorLM;
- a redistributable binary source for every supported operating-system/architecture target;
- pinned binaries and `eng`/`heb` language data with checksums or vendor-signature verification, license notices, and reproducible provenance;
- installation under a separate EditorLM-owned native OCR runtime, not inside the private Python environment and not on the user's system `PATH`.

Tesseract 5 with official `heb+eng` language data is the selected OCR engine. Existing usable PDF text remains authoritative; only scanned or defective pages are rendered and sent to OCR. Tesseract TSV output supplies word confidence and bounding-box signals for the Codex review queue. Codex checks the output against rendered originals and corrects only derived text; it is not the OCR engine.

The Windows installer now provisions this separate runtime by pinned download and never uses system `PATH`; the vendor package includes license files. `installer/ocr-runtime-manifest.json` records the exact download URL, engine and language-data SHA-256 values, signer, immutable `tessdata_fast` commit, library versions, and verification method. The separate macOS OCR packaging requirement is recorded only in Stage 15.

Use an isolated layout such as `%LOCALAPPDATA%\EditorLM\runtime\ocr\tesseract-<version>\` on Windows and `~/Library/Application Support/EditorLM/runtime/ocr/tesseract-<version>/` on macOS. The Windows implementation verifies the native dependencies, licensing, redistribution source, and isolated runtime. The representative English/Hebrew quality, processing-time, and native macOS gates are consolidated in Stage 15. The initial implementation remains entirely local and uses no second OCR engine.

Selection evidence:

- [Tesseract language support](https://tesseract-ocr.github.io/tessdoc/Data-Files-in-different-versions.html) lists Hebrew as `heb`.
- [Tesseract output documentation](https://github.com/tesseract-ocr/tesseract/blob/main/doc/tesseract.1.asc) defines TSV rows with recognized text, confidence, and bounding boxes.

## Processing design

### Detection and rendering

- For PDFs, attempt the existing page-level selectable-text extraction first.
- OCR a page when it has no text or when a conservative rule identifies text that is too sparse or malformed to be usable.
- Preserve good selectable text on mixed PDFs; do not OCR every page merely because one page is scanned.
- Render only OCR-required pages at a tested resolution, initially around 300 DPI, with exact original page numbers.
- Apply lossless orientation correction as derived processing only; never rotate or rewrite the source.
- Text-heavy PNG, JPEG, TIFF, and supported image sources enter the same OCR path after Source Processing approval.

### Local artifacts

Use versioned, rebuildable artifacts such as:

```text
.editorlm/processed/<source-id>/
  ocr/
    pages/page-0001.png
    raw/page-0001.txt
    raw/page-0001.tsv
    review-queue.json
    corrections.jsonl
  parsed-text.txt
  location-map.json
  OCR_REVIEW.md
```

`raw/` preserves the engine text and word-level TSV confidence/bounding boxes. `review-queue.json` contains one item per affected or sampled page, its reasons and rendered-page path, plus nested low-confidence word regions where available. `corrections.jsonl` records the page item, decision, corrected page text when needed, and unresolved uncertainty; it references rather than duplicates the preserved raw text. `parsed-text.txt` is the canonical reviewed readable text used downstream. `location-map.json` maps retained page text to the original page and references its OCR TSV; word-level bounding boxes remain in that TSV and the applicable review item. Rendered page images are local, derived, gitignored, and rebuildable.

### Agent verification

Codex must inspect every page with no usable result; every span supporting a material summary statement; quotations, names, dates, amounts, measurements, citations, and other exact fields used downstream; structural or language anomalies; and the deterministic sample of remaining pages. Low confidence may add an item, but high confidence never exempts material or sampled text from verification. A substantive hidden error in the sample expands review to its physical section; repeated or systematic errors expand review to every affected page.

Codex compares each queued page and its flagged word regions with the rendered original, corrects only what is visibly supported, and records unresolved spans. It may improve line breaks and reading order for readability while preserving content and page provenance. It must not silently reconstruct words from context, use a summary as a substitute for unreadable text, or mark a source complete while required review items remain unresolved without disclosure.

## Implemented skill and tool changes

- The managed Source Processing skill routes scanned PDFs and text-heavy images into the documented `ocr-source.py` tool instead of ad hoc commands.
- One source-processing approval covers local OCR and review; only blocking failures or material unreadable sections need a concise report.
- Registry records include engine/runtime identity, language set, source fingerprint, OCR page count, review status, and canonical reviewed-text path.
- Source completion and embedding remain unavailable until required OCR review is complete or unresolved limitations are explicitly recorded.
- The existing vision path remains available for charts, diagrams, photographs, layout, and other non-text content.
- `EDITORLM_TESSERACT_COMMAND_JSON` and `EDITORLM_TESSDATA_DIR` work only when `EDITORLM_OCR_TEST_MODE=1`; they exist solely for automated fixtures. Installers and normal project guidance never set or expose this test mode.

## Failure and update behavior

- A failed page remains retryable without rerunning successful unchanged pages.
- Changing the source invalidates its OCR and reviewed artifacts through the existing source fingerprint/version rules.
- Changing only the Project Subject does not rerun OCR.
- Changing OCR engine, language data, rendering settings, or artifact schema invalidates only affected derived OCR artifacts.
- Cancellation or interruption leaves completed page artifacts intact and resumes from the first incomplete page.
- If the engine is unavailable, the source remains registered and reports one concise blocking message; it is not silently omitted from corpus coverage.

## Required tests

- English and Hebrew scanned PDFs with exact typed and legacy page mapping.
- Mixed selectable-text, OCR, and agent-vision pages in one source; each physical page retains its selected mode and original number.
- Text-heavy PNG/JPEG and a multi-page image format if supported by the selected engine.
- Rotated pages, multi-column text, footnotes, tables, poor contrast, noise, and partial cropping.
- Empty OCR output and deliberately corrupted text create review items rather than invented content.
- Material spans, exact fields, anomalies, and low-confidence regions route to verification and retain page/bounding-box provenance after correction.
- A deterministic sample of remaining pages can reveal an overconfident failure and trigger section/document escalation.
- Original source hashes remain unchanged after OCR, review, retry, update, and failure.
- Interrupted processing resumes without repeating completed pages.
- Reviewed text feeds normal summaries and embeddings; unreviewed required items block completion.
- The Windows installer provisions and verifies the pinned engine and English/Hebrew language data without modifying the user's system Python or project folder. Stage 12 applies the equivalent requirement to macOS before macOS OCR distribution.
- A representative real corpus confirms acceptable English/Hebrew accuracy and practical processing time before release approval.

## Acceptance criteria

- A user can add a scanned PDF or text-heavy image and process it through the normal source workflow without installing tools manually.
- Local OCR remains local, agent vision uses the approved Codex source-processing path, originals remain unchanged, and all readable text retains original page provenance.
- Codex checks material spans, exact fields, anomalies, required samples, and unresolved areas against the original and never guesses unreadable content.
- Raw OCR, reviewed text, corrections, and unresolved limitations remain distinguishable.
- Mixed PDFs preserve existing selectable text and route only pages needing conversion through OCR or agent vision.
- No source is summarized, embedded, or marked complete from unreviewed OCR when required review items remain.
- The workflow adds no repeated approvals or new panel controls.
- Packaging, privacy, multilingual quality, resume, and source-preservation tests pass for the current Windows beta. Stage 12 repeats the platform gates before macOS OCR distribution.

## Real-corpus evaluation — combined-language OCR and full review

A real 20-page scanned Hebrew legal document (a Hebrew-dominant document with occasional embedded English brand names/emails, processed in a live EditorLM project, not a synthetic fixture) went through the current pipeline and came back with all 20/20 pages marked unresolved, with systematic corruption throughout. Investigated directly against the actual pinned runtime (`tesseract.exe` + the pinned `heb`/`eng` tessdata already provisioned on the test machine); no product code was changed.

**Root cause, confirmed by direct A/B test, same page, same engine, only the `-l` language argument changed:** this doc's own Stage 10A section pins `eng+heb` as the OCR language set unconditionally (line 57: "Tesseract 5 with official `heb+eng` language data is the selected OCR engine"), applied to every document regardless of its actual language mix. On Hebrew-dominant pages, combined-language mode causes Tesseract to systematically misclassify whole Hebrew words as English and substitute garbage Latin tokens (`WIN`, `DAD`, `NINN`, `WANN`, `ANNI` in place of real words like `הנוגע`, `גורם`, `הפרה`, `האמור`, `אחרי`). Switching only the language argument to `heb` on the identical page turned near-unusable output into text matching a direct human/vision reading almost word for word, with no other change.

**It is not simply "always use `heb`," though.** On a genuinely mixed page (a letter with an English brand name and an email/URL embedded in otherwise-Hebrew prose), `heb`-only correctly reads the Hebrew but turns the English brand name and the email/URL line into garbage; `eng+heb` correctly reads the English tokens but reintroduces the same whole-word Hebrew corruption elsewhere on that same page. Neither a single blanket-`heb` nor blanket-`eng+heb` setting is correct for a document that mixes both — this needs to be language-adaptive (per page, or finer), not a fixed constant for the whole run.

**A separate evaluation on the same corpus (pages 1, 10, 20) found real, complementary results that this doc should also fold in:** switching to `tessdata_best` (vs. the pinned `tessdata_fast`) measurably reduced low-confidence words and systematic character errors, at a small processing-time cost (~1.73s/page vs. 1.41s/page). Page-adapted PSM helped on uniform single-column pages but not on complex multi-column ones. That evaluation's own conclusion — no need to replace the Tesseract engine itself — held up, but it did not test the language-selection variable at all, and its residual "mixed-page" failures are the same language-selection problem described above, not something the model tier or PSM setting fixes.

**Cost consequence, checked against this doc's own review-sampling design:** the anomaly-driven review queue determines whether OCR is cheaper than having Codex read every page image directly. On this real document, the `eng+heb` corruption was severe enough that all 20 pages were flagged, meaning Codex had to read every page image in full to correct the raw text anyway — at that point the OCR pass adds cost without avoiding full per-page visual reading. A rough token comparison bears this out at real scale: OCR text alone is meaningfully cheaper, but OCR text plus all 20 flagged images is slightly more expensive than direct image reading. Exact release measurements belong to Stage 15.

**Recommendation recorded from this evaluation:** route language and structural complexity per page instead of trusting a fixed `eng+heb` configuration; retain direct agent vision for Hebrew, complex, or uncertain pages; and treat OCR sampling as a saving only when representative release evaluation shows that few pages need escalation. The implemented mixed-page routing follows this direction, while its release measurements are centralized in Stage 15.

### EditorLM assessment of the evaluation

The review identifies a real failure: when all 20 pages are queued for visual review, the current OCR path provides no model-token saving and is more complicated than direct agent vision. The language-only A/B result is useful evidence, but it does not prove that fixed `eng+heb` is the sole or universal primary cause. The separate tests also found independent effects from language choice, `tessdata_best`, and page-segmentation mode. Likewise, accurate direct Codex reading on two inspected pages is encouraging but is not a representative accuracy result. The broader comparative release evaluation is consolidated in Stage 15.

The cost claim can now be made concrete. OpenAI's published GPT-5.6 formula uses 32-by-32-pixel patches and a 1.2 multiplier for image input. At 2480 by 3507 pixels, each tested page is approximately 10,296 input tokens; 20 pages are approximately 205,920 image-input tokens. The current OCR text is approximately 8,657 tokens. Therefore OCR text alone saves about 96% of model input, OCR plus review of two pages saves about 86%, and OCR plus review of all 20 pages uses about 4% more input than direct image reading. These figures use `detail: original`, which OpenAI recommends for OCR and other fine-detail tasks. See [Images and vision](https://developers.openai.com/api/docs/guides/images-vision).

At current GPT-5.6 Sol API rates, the 20 image inputs cost approximately $0.82, while the OCR text input costs approximately $0.035. If direct vision must also emit the complete canonical transcription required by EditorLM, the estimated output raises the direct path to roughly $1 for this 20-page document. At GPT-5.6 Luna rates the comparable direct-path amount is only about $0.05, but equivalent Hebrew transcription quality has not been established. Codex subscription use is not billed to the user per document in this way, yet image processing still consumes materially more model context and usage allowance. Embedding cost is essentially the same after canonical text exists and does not affect this comparison. See [GPT-5.6 model pricing](https://developers.openai.com/api/docs/models/compare).

This assessment led to the implemented mixed per-page routing rather than a fixed source-wide engine choice. As a useful measurement threshold, reviewing no more than about 20% of pages retains roughly 75% of the input-token saving; reviewing about half retains only roughly 46%. Representative accuracy, elapsed-time, review-rate, and model-usage measurement is consolidated in Stage 15.

### Follow-up: citations independently verified, one overclaim withdrawn, one gap in the cost comparison

Fetched both cited pages directly rather than taking the figures on faith. `developers.openai.com/api/docs/guides/images-vision` does state the patch formula `ceil(width/32) × ceil(height/32)` with a 1.2 multiplier for `gpt-5.6-sol`/`gpt-5.6-terra`, and `original`/omitted `detail` on GPT-5.6 models does behave as claimed. Recomputed from the formula independently: `ceil(2480/32) × ceil(3507/32) = 78 × 110 = 8,580` patches × 1.2 = exactly 10,296 tokens/page, × 20 = 205,920. `developers.openai.com/api/docs/models/compare` lists Sol at $4.00/1M input tokens; 205,920 × $4/1M = $0.8237 and 8,657 × $4/1M = $0.0346 — both match the assessment's figures to the cent. The citations and arithmetic hold up; this isn't a hand-wavy estimate.

**Withdrawing the overclaim, keeping the demonstrated mechanism.** Fair correction: a 2-page A/B test doesn't establish `eng+heb` as *the sole or universal* cause, and I shouldn't have implied that. What it does establish, because the same page/engine/image was run twice with only the language argument changed, is that this specific mechanism (combined-language mode substituting whole Hebrew words with garbage Latin tokens) is real and reproduces on demand — that's narrower than "the primary problem" but it's not merely "encouraging," either; it's a controlled before/after on identical input. The assessment's caution that a real evaluation needs to compare both paths against the same manually-checked pages, with `tessdata_best`/PSM/language all varied independently, is the right bar and higher than what either informal test cleared.

**One gap in the cost comparison as written:** it's built entirely around a choice between `gpt-5.6-sol` and `gpt-5.6-luna`, but EditorLM doesn't get to pick a tier per request — whichever model actually backs a given Codex session is the only one that matters for this decision, and that isn't named here. The Luna number is also explicitly caveated as unverified for Hebrew accuracy in this same section, which is the right caveat — but it means the "$0.05 vs $1" contrast currently reads more favorably to the cheap tier than the evidence supports, since the entire case for direct vision over OCR rests on accuracy, not just cost, and Luna's accuracy is exactly the untested variable. Before finalizing a page threshold, the representative evaluation this section already calls for should be run against whatever model tier EditorLM's Codex integration actually uses, not against Sol as a stand-in.

### Follow-up: on the specific proposal to standardize on Luna for direct-vision reading

Confirmed Luna's price is real (verified above, $0.20/1M input vs Sol's $4.00/1M — a genuine ~20x reduction). But this proposal is trading on the cost side of a comparison whose accuracy side is explicitly marked unverified in the same section, and that's the side that actually decides whether this is a good idea. A cheap model that reads Hebrew unreliably doesn't save anything — it reproduces exactly the failure this whole investigation started from: a source that looked "processed" but was quietly wrong throughout, discovered only because someone happened to check. Smaller/cheaper model tiers typically show their biggest accuracy gaps on lower-resource scripts precisely because there's less Hebrew training data to compress into a smaller model, so there's real reason to expect Luna's gap versus Sol to be *larger* for Hebrew than for English, not the same size — the opposite of what the cost table alone would suggest.

I have no way to test this myself: there's no tool available to me here that can invoke GPT-5.6 Luna, so I can't independently reproduce a Luna-vs-Sol accuracy comparison the way I reproduced the Tesseract `heb`-vs-`eng+heb` one. This needs someone with API access to run: same representative pages (include at least one dense small-print page like the page-20 footer/sidebar case, since that's the hardest layout found so far), Luna transcription vs Sol transcription vs corrected-Tesseract (`heb`-only + `tessdata_best`) vs a manually-checked ground truth, scored on actual word-level accuracy, not eyeballed. If Luna's error rate on Hebrew is high enough that a meaningful fraction of pages then need Sol-tier or human review to fix, the net cost may land back above pure Sol — the same "OCR-plus-review-everything erases the saving" shape already found twice in this document, just with a different cheap first pass. Worth running that test explicitly before adopting Luna as the default, rather than adopting it on the price difference alone.

## Direct-vision model comparison — completed follow-up evaluation

The earlier statement that Luna could not be tested is now superseded. A controlled read-only comparison was completed against the actual rendered images for pages 1, 10, and 20 of the same 20-page Hebrew source. Pages 1 and 10 are relatively uniform Hebrew pages; page 20 combines a main Hebrew letter, a narrow small-print name column, English text, signatures, and several footer address blocks. Every run received the same instruction to transcribe all visible text exactly, preserve Hebrew/English and reading order, and report uncertainty. No OCR text was supplied to the models, and no project or product files were changed by the evaluation.

The first comparison ran GPT-5.6 Luna and GPT-5.6 Sol at `low` reasoning effort on all three pages. A second comparison ran both at `medium` effort on page 20. GPT-5.4 and GPT-5.5 were then run at `low` effort on page 20. Results were checked manually against the rendered originals rather than by comparing model outputs with one another.

| Model and effort | Observed result |
| --- | --- |
| GPT-5.6 Sol `medium` | Best overall result. It preserved the main text, mixed-language content, and page structure with one small unreported wording error in the main body and a few uncertain small names. |
| GPT-5.4 `low` | Nearly matched Sol `medium` on the main body and was substantially better than Sol `low` there. It still made unreported errors in the recipient name and small sidebar names. |
| GPT-5.6 Sol `low` | Strong on the two uniform pages but introduced material, partly nonsensical wording in clauses 4 and 5 of the complex page. |
| GPT-5.6 Luna `medium` | Improved several main-body clauses compared with Luna `low`, but retained multiple substantive and unreported errors in the heading, clauses, names, and addresses. |
| GPT-5.6 Luna `low` | Produced readable structure but made substantive unreported substitutions even on the uniform pages and more errors on the complex page. It did not reliably identify the pages or spans that required escalation. |
| GPT-5.5 `low` | Failed this example despite its higher price: it repeatedly substituted `השתתפות` for `השותפות` throughout the main body without marking the substitutions as uncertain. |

Reasoning effort affected transcription quality in this test. Moving Sol from `low` to `medium` materially improved the complex page. Moving Luna to `medium` also helped, but not enough to make Luna a safe first-pass transcription and escalation classifier. Higher effort can add variable reasoning-token use and latency; these agent runs did not expose API usage telemetry, so the exact reasoning overhead was not measured. OpenAI's guidance likewise recommends increasing effort only where representative evaluation demonstrates a quality gain. See [GPT-5.6 model guidance](https://developers.openai.com/api/docs/guides/latest-model).

This evidence does not support Luna as EditorLM's unattended first-pass reader: its self-reported uncertainty did not cover several visible errors, so routing only Luna-flagged pages to Sol would allow incorrect canonical text through. GPT-5.5 also has no demonstrated role here because it cost more and performed worse on the tested page. GPT-5.4 `low` is the strongest lower-cost candidate found so far; its published API rate is $2.50 per million input tokens and $15 per million output tokens, compared with $4 and $20 for GPT-5.6 Sol. See [GPT-5.4 pricing](https://developers.openai.com/api/docs/models/gpt-5.4) and [GPT-5.6 Sol pricing](https://developers.openai.com/api/docs/models/gpt-5.6-sol).

This preimplementation comparison supported GPT-5.6 Sol vision at `medium` effort for difficult pages and rejected unattended Luna transcription. It did not replace the implemented mixed per-page routing. The larger manually checked Hebrew/English comparison is consolidated in Stage 15.

## Degraded-scan, second-pass, and 200-page cost evaluation — 2026-08-25

No product code was changed in this evaluation. It added two lower-quality scanned sources from the same real project:

- `sources/Week 4 - Vygotsky_Learning_Development 1935 ENGLISH.pdf` — 14 English pages, faded but structurally simple;
- `sources/התנהגות של הרס עצמי, גיל ההתבגרות וטראומה.pdf` — six Hebrew pages with two columns, footnotes, and English bibliography entries.

Pages 3 and 7 of the English source and pages 1 and 6 of the Hebrew source were rendered at 300 DPI. Each was run through the pinned Tesseract configuration (`eng+heb`, OEM 1, PSM 3), a language-specific Tesseract run, GPT-5.4 `low`, and GPT-5.6 Sol `medium`. The model outputs were checked visually against the rendered originals; this is a controlled qualitative sample, not a formal word-error-rate corpus.

| Page | Current OCR result | Direct-vision result |
| --- | --- | --- |
| English 3 | 421 words, average confidence 95.0, seven words below 70; a few visible errors such as `lcarning` | Sol was essentially exact; GPT-5.4 had one obvious minor wording error |
| English 7 | 386 words, average confidence 96.2, no words below 70; a few visible errors such as `S4` and `analvzing` | Both models preserved text and structure; Sol was the cleaner result |
| Hebrew 1 | 559 words, average confidence 90.0, 25 words below 70; columns were mixed and Hebrew words became Latin garbage | Sol preserved the layout and most text but made unreported semantic substitutions; GPT-5.4 was less complete and less accurate |
| Hebrew 6 | 700 words, average confidence 90.5, 33 words below 70; mixed Hebrew/English reading order was unreliable | Sol preserved both columns and bibliography but still made several unreported Hebrew substitutions; GPT-5.4 was materially weaker |

The OCR confidence score is not a safe quality gate for Hebrew: both Hebrew pages scored around 90 despite obvious reading-order and word failures. Hebrew-only OCR improved some Hebrew text but failed badly on the mixed-language bibliography; page 6 fell to an average confidence of 60.9 with 324 words below 70. A blanket per-document language setting is therefore insufficient.

The second-pass experiment separated generation from verification. Sol first produced a complete transcription and was then asked to compare it with the original image rather than continue writing. The comparison exposed substantive first-pass substitutions, including `תלות בהורים מנוכרים` for `תלות בחומרים ממכרים`, `בעיות משמעות` for `בעיות משמעת`, and replacement of `שימוש בסמים ואלכוהול` with unrelated fluent text. This confirms that Sol can perform the visual check, but the check must be an explicit second operation; a fluent first-pass transcription is not itself evidence of exactness.

### Measured-input cost projection

The cost sample used the first ten rendered pages of the 20-page Hebrew source already processed in the real project. Every page is 2480 by 3507 pixels. OpenAI's published GPT-5.6 image formula therefore gives exactly 10,296 image-input tokens per page and 102,960 per ten-page pass. The ten corresponding OCR texts contain 15,937 characters and 2,857 whitespace-separated words. Scaling the previously measured 8,657-token full-document text count by the exact character share gives a 4,365-token transcription proxy for these ten pages.

At the current Sol rates of $4 per million input tokens and $20 per million output tokens:

| Ten-page operation | Estimated API cost |
| --- | ---: |
| First visual pass plus complete transcription | $0.50 |
| Second image comparison plus corrections only | $0.44 |
| Second image comparison plus a complete revised transcription | $0.52 |
| Two-pass total | **$0.94–$1.02** |
| Linear 200-page projection | **$18.74–$20.31** |

The projection excludes variable reasoning tokens because the Codex agent runs did not expose API usage telemetry. Prompt overhead is negligible at this scale, while `medium` reasoning may not be. A conservative EditorLM budget for 200 similarly dense pages remains **$25–$30** until a gateway-backed run records actual reasoning usage and latency. Reusing cached image input could lower the second-pass cost, but the product must not promise that saving until it is measured in the intended request topology. See [Images and vision](https://developers.openai.com/api/docs/guides/images-vision) and [GPT-5.6 Sol pricing](https://developers.openai.com/api/docs/models/gpt-5.6-sol).

## Implemented targeted-verification workflow

The product should not perform a separate second visual transcription of every page by default. Summarization already identifies which passages matter to the resulting knowledge artifact. Verification should therefore be evidence-directed, with deterministic sampling to detect plausible but unreported transcription errors.

### 1. Initial readable text

- For Hebrew or structurally mixed scanned pages, GPT-5.6 Sol at `medium` effort performs one visual transcription pass.
- For conventional English printed pages, retain local OCR as the first pass while its measured quality remains acceptable.
- Preserve page boundaries, reading order, language changes, and explicit uncertainty. Every text span must retain its original page reference.
- The first-pass result is provisional readable text; it is not yet verified ground truth.

### 2. Evidence-linked summarization

- Create the normal section or document summary from the provisional readable text.
- Record the page or page range supporting every material summary statement.
- Identify the exact supporting transcript spans before treating the summary as complete.
- Do not perform a second full transcription merely because summarization has started.

### 3. Targeted visual-review queue

Queue only:

1. every transcript span supporting a material summary statement;
2. quotations, names, dates, amounts, measurements, numbered provisions, citations, and bibliographic details used downstream;
3. every span or page marked uncertain, structurally suspicious, unexpectedly short, mixed-language, or affected by unclear reading order; and
4. a deterministic quality-control sample of 10% of the remaining pages, with at least two sampled pages from each physical section when the section is large enough.

The sample supplements evidence verification; it does not replace it. A fluent transcript is not a reason to skip the sample because the observed Sol errors were linguistically plausible.

### 4. Verification operation

For each queue item, give Sol only the original page image, the relevant transcript span, and the summary statement or exact field being checked. Sol returns one of:

- `confirmed` — the visible source supports the transcript and the derived statement;
- `corrected` — a visibly supported replacement span plus any required summary correction; or
- `unresolved` — the image does not support a reliable reading.

Return corrections rather than a complete rewritten page unless page-level reading order is defective. Apply corrections to canonical readable text before finalizing the summary or embedding the source. Preserve every decision with its page provenance.

### 5. Escalation rules

- A substantive, previously unreported error in the deterministic sample expands visual review to every page in that physical section.
- The same error pattern in two sections, or evidence that page order or columns were handled systematically incorrectly, expands review to every affected page in the document.
- Minor punctuation, spacing, or harmless line-break differences do not trigger escalation unless exact quotation is required.
- Unresolved material evidence remains disclosed and cannot support a verified statement.

### 6. Completion and user experience

The source may proceed to final summary and embedding only when all material supporting spans, special exact-value fields, anomaly items, and sampled pages have decisions, and all corrections have been applied. This remains part of approved Source Processing: it creates no new user-facing stage and requires no per-page approval. Report only unresolved material limitations.

### 7. Cost and evaluation consequence

The earlier $18.74–$20.31 projection represents two image passes across all 200 pages and is an upper comparison case, not the current default. If targeted verification inspects about 10–25% of pages, image-review input falls by roughly 75–90% relative to a complete second image pass. Exact total cost still depends on supporting passages and reasoning tokens. The gateway-backed usage/latency trial is listed in Stage 15.

## Implemented universal page-aware readable text

Page-aware readable text is the normal representation for every paginated source. Medical records use exactly the same conversion as legal, academic, administrative, or other documents.

1. Preserve usable selectable PDF text page by page.
2. Classify each remaining physical page independently rather than applying one recognition mode to the entire source. For unknown or mixed sources, run ordinary OCR preparation once to create rendered page images, inspect every non-selectable page at low detail for script/layout, and rerun with `--agent-vision-pages` for Hebrew, mixed-language, complex-layout, or uncertain pages. Do not use OCR confidence alone; known all-Hebrew or all-complex scans may use source-wide agent vision directly. Conventional English print may remain on local OCR.
3. Preserve one page artifact and one location-map entry for every physical page, including an explicit unresolved/blank result when no reliable text is available.
4. Add typed `sourcePath` and `pageNumber` fields while retaining `sourceLocation: page[N]`, parsed-text line ranges, kind, and review references for backward compatibility.
5. Keep `parsed-text.txt` as clean canonical content; page headers need not be injected into the text because provenance belongs in the location map.
6. Rebuild canonical text and locations only through the managed corrections flow. Originals remain immutable.

Stage 10 ends with universal canonical page text and page provenance. It does not decide whether a page is medically, legally, or academically relevant. Stage 8 consumes the page mappings while preserving coherent semantic units that may span adjacent pages, and Stage 9 may use verified page selections to create a general evidence packet.

Automated tests cover selectable, OCR, agent-vision, and mixed-mode pages; typed and legacy location fields; unresolved text, resume/correction behavior, unchanged source hashes, and runtime compatibility with legacy location maps. The managed tool accepts `--agent-vision-pages 2,5-7`; unselected non-selectable pages remain on local OCR, while `--agent-vision` retains source-wide routing. Routing discovery is now explicit in the managed visual-verification reference, and rerouting reuses unchanged OCR pages when the source and OCR runtime are unchanged. Every completed physical page receives a 1-based typed location entry, including blank or unresolved text. Representative mixed-language and multi-image evaluation remains required before release acceptance.

## Proposed follow-up — parallel visual review for long scanned sources

**Status:** Planned; no implementation is included in the current release.

### Goal

Reduce elapsed time for large scanned sources that need visual transcription while preserving page provenance, resumability, and one canonical publication step.

### Workflow: serial versus parallel

1. **Serial — prepare and OCR one source.** Render each required page once at 300 DPI and retain its page number, source fingerprint, image fingerprint, and review state. Run local OCR for every non-selectable page, then queue pages with empty, implausibly short, noisy, or low-confidence output. Use a small visual sample to detect comparable pages with plausible but materially wrong OCR.
2. **Parallel — independent page transcription.** The coordinator assigns the queued pages to separate, non-overlapping page ranges; a document map is not needed for this fixed page-range split. Each Codex native subagent writes only immutable per-page JSON review records under the processed-source directory. A record includes page number, corrected transcription or unresolved note, status, and source/image fingerprints.
3. **Serial — publish canonical text.** The coordinator validates complete page coverage and fingerprints, then merges records in page order into `ocr/corrections.jsonl`, `parsed-text.txt`, and the location map. No worker writes these shared canonical files.
4. **Serial — map a long document.** One coordinator creates `DOCUMENT_MAP.md` from the complete canonical text: the chronological structure, physical section boundaries, page ranges, and each section's scope. This is the sole document map for the source; workers never create or change it.
5. **Parallel — section summaries.** After canonical text and the document map are complete, Codex may assign independent mapped sections to native subagents for both a neutral section summary and a Project-Subject section summary. Workers cite only their assigned original page ranges and write separate section-summary files.
6. **Serial — synthesize and publish.** The coordinator checks that every mapped section has both summaries, resolves duplication or contradiction, writes the two source-level summaries, then updates corpus records. It embeds only when no unresolved material remains or the user explicitly skips it.
7. **Serial — unresolved reporting.** Treat batches as internal context and scheduling limits. After source-processing approval, Codex continues through all batches without requesting another user confirmation. Unresolved pages are recorded but do not interrupt remaining approved pages; only after all processing are they listed for Resolve Unclear Sources.
8. Checkpoint each page and section. An interrupted run resumes only unfinished work.

### Evaluation and acceptance

- Test a representative corpus of at least 100 scanned Hebrew pages containing handwriting, tables, blank pages, and printed text.
- Compare sequential execution with two-, three-, and four-way Codex-native page ranges.
- Measure elapsed time, complete page coverage, duplicate or missing records, restart behavior, visual-transcription quality, and model/rate-limit failures.
- Start with at most three concurrent page ranges. Raise the limit only when the representative evaluation shows no quality or reliability regression.
