# EditorLM OCR Review-Triage Upgrade Plan

**Implementation status (2026-09-02):** Code, managed guidance, automated tests, and version 1.1.2 release packaging are complete. A packaged-project smoke test remains.

## Contents

- [Purpose and decision](#purpose-and-decision)
- [Evidence from the experiment](#evidence-from-the-experiment)
- [Scope and non-goals](#scope-and-non-goals)
- [Proposed behavior](#proposed-behavior)
- [Agent decision rule](#agent-decision-rule)
- [Information exposed to the agent](#information-exposed-to-the-agent)
- [Implementation plan](#implementation-plan)
- [Verification plan](#verification-plan)
- [Acceptance criteria](#acceptance-criteria)
- [Risks and safeguards](#risks-and-safeguards)
- [Experiment record](#experiment-record)

## Purpose and decision

EditorLM's current OCR review trigger is too sensitive: one low-confidence token can
send an otherwise readable page to visual review. On the `אוסמו 2` test corpus this
caused all 296 pages to enter the visual-review queue, even though inspection showed
that pages around 85% mean OCR confidence generally preserved their main meaning.

This plan narrows the change to review triage. It keeps the existing local OCR
configuration, performs visual review immediately after OCR for the small set of pages
that cross the page threshold, and also lets the agent request visual review later when
it needs it to understand or use a relevant passage. OCR confidence remains a
background routing signal; it does not become a table or a second document the agent
must read.

The selected direction is:

1. Keep the current single `eng+heb` OCR pass, 300-DPI rendered pages, model tier, OEM,
   and PSM configuration.
2. Replace the current per-token page trigger with mandatory visual review when more
   than 20% of content tokens have confidence below 70. On the measured corpus this is
   25 of 296 pages.
3. Let the agent additionally open and visually review any other original page during
   summarization or a later workflow action when relevant text cannot be understood
   without guessing.
4. Record every completed visual review durably and display its status with that page's
   processed text so another agent does not repeat it.
5. Do not require a fixed visual sample for every source. The present experiment has
   already established that the current confidence signal is unsuitable as a broad
   mandatory-review rule.

## Evidence from the experiment

The experiment used the existing rendered images for 296 pages across:

- `אוסמו - תביעה מלאה.pdf` — 111 pages.
- `אוסמו תיק רפואי.pdf` — 185 pages.

The current configuration is `-l eng+heb --oem 1 --psm 3`, rendered at 300 DPI, with
per-word low confidence defined as confidence below 70.

Measured on the 185-page medical file:

| Token class | Tokens | Mean confidence | Below 70 |
|---|---:|---:|---:|
| Hebrew | 24,736 | 87.7 | 7.8% |
| Latin | 4,686 | 76.7 | 28.1% |
| Digits | 7,128 | 83.6 | 16.1% |
| Punctuation and symbols | 2,370 | 64.4 | 53.6% |
| All | 38,920 | 84.2 | 14.6% |

The useful finding is not that every OCR token is correct. It is that OCR confidence
does not reliably distinguish a page whose main content is usable from one requiring
visual transcription. Pages with recognisable errors still commonly preserve the
diagnosis, event, finding, and sequence needed for summarization.

Simulating page-level visual-review thresholds against all 296 pages produced:

| Low-confidence content-token rate above | Pages requiring visual review |
|---:|---:|
| Any amount | 291 |
| 5% | 271 |
| 10% | 160 |
| 15% | 57 |
| **20%** | **25** |
| 25% | 12 |

Content tokens are tokens containing Hebrew, Latin, or digits. Punctuation-only tokens
are excluded because their low confidence is usually cosmetic and otherwise dominates
the signal.

The TSV parser itself is part of this definition. Tesseract TSV is not CSV-quoted, and
OCR output may contain a literal `"`. The current product parser's default CSV quote
handling can then combine later rows and incorrectly change a page's token counts. The
experiment's quote-neutral parser yields the table above; the implementation must parse
TSV with quoting disabled (or split each row into its fixed fields) before applying the
threshold.

Raising confidence requirements does not solve triage. A page-mean cutoff of 90 would
send 286 of 296 pages to review. Defining a low-confidence word as below 90 while
retaining a 15% page-rate rule would send 276 pages. Both effectively recreate the
original problem.

Numbers also cannot be a separate broad automatic gate. Across the 296 pages, 10,038 of 63,409
OCR tokens contained only numbers and associated punctuation (15.8%), and 16.7% of
those numeric tokens were below confidence 70. A candidate rule requiring at least ten
numeric tokens and more than 15% low-confidence numeric tokens would route 122 pages;
combined with the 20%-content rule it would create an unnecessarily large review set.

Page 152 illustrates the preferred semantic trigger. Its overall OCR was readable, but
the table contained implausible changes such as `143.2` to `443.2`, `141.0` to `441.0`,
and `78` to `780`. Page 152 does not cross the 20% automatic threshold, but the agent
can notice and visually check those anomalies when the values become relevant. This is
the required second route into visual review.

The existing `unexpectedly-short` rule also routed four genuine one-word divider pages
(`פנימאי`, `אורולוג`, `נוירולוג`, and `אורתופד`). A reproduced full-resolution pixel
check, defining ink as grayscale below 200, found 0.34–0.39% ink and 2.5–2.9 content
tokens per ink-percent on those four pages. Every other page had at least 2.94% ink and
at least 14.6 content tokens per ink-percent. This clean separation on the test corpus
supports a cheap ink-to-token safeguard, while its threshold still needs validation on
other source types.

## Scope and non-goals

### In scope

- Reduce OCR-only visual-review workload.
- Preserve page provenance so any original page can be opened on demand.
- Route the small above-threshold set directly to visual review without exposing
  confidence tables to the agent.
- Give managed skills one consistent decision rule for targeted visual inspection.
- Permit additional targeted visual inspection during source summarization, evidence review,
  planning, drafting, review and verification, or finalization.
- Preserve explicit user-directed visual review of any requested scope.

### Not part of this change

- Separate Hebrew-only, English-only, or numeric-only OCR passes.
- Combining readings from multiple OCR passes.
- Token alignment, bounding-box matching, or word-by-word replacement.
- Dictionary-based correction or a corpus lexicon.
- Automatic correction of plausible Hebrew words.
- A model change to `tessdata_best`.
- A DPI change, deskew pipeline, new PSM selection system, or image preprocessing.
- A fixed or random visual sample for every processed source.
- Cloud OCR or a local vision-language model.

These ideas may be evaluated later only if the simplified triage change leaves a
measured product problem. They are deliberately excluded from the current
implementation.

## Proposed behavior

### 1. OCR conversion remains unchanged

The canonical OCR output continues to come from one local `eng+heb` pass. The parsed
text, raw TSV, page images, location map, and physical page provenance remain available
as they are today. This plan does not rewrite OCR text or silently correct it.

### 2. Compute one internal page signal

For each page:

1. Read recognized tokens with non-negative confidence.
2. Retain as content tokens only tokens containing a Hebrew letter, Latin letter, or
   digit.
3. Count content tokens whose confidence is below 70.
4. Compare `low_content_tokens * 5 > content_tokens`. This is the exact integer form of
   “more than 20%” and avoids a floating-point boundary.
5. Set `ocrReviewRequired = true` when that comparison is true.

The exact counts and percentage remain internal metadata. They are retained for tests,
diagnostics, and later evaluation, but they are not inserted into the source text and
are not presented to the agent during ordinary summarization.

### 3. Visually review pages that cross the threshold

Every page with `ocrReviewRequired = true` enters the existing review queue and is
visually checked after OCR, before the source's canonical text and summaries are
completed. The reviewer compares the rendered original with the OCR, then records one
of the existing durable outcomes in `ocr/corrections.jsonl`:

- `confirmed` when the OCR text is usable as written;
- `corrected` with the complete visually reviewed page text when changes are needed; or
- `unresolved` with the readable text and a concise explanation when visual review
  cannot resolve the page.

A separate `ocrUnusable` state remains appropriate when conversion produced no usable
text, obvious character noise, or an abnormally low token yield despite normal visible
ink. It also enters mandatory visual review. Empty or short output must not silently
pass merely because a percentage cannot be calculated.

Use the existing rendered grayscale image for this narrow check; add no image-processing
dependency. Record the percentage of pixels below grayscale 200 and content tokens per
ink-percent. A one-word page below the initial 0.5% ink calibration may be classified
as `blank-or-divider` instead of unusable. Empty output remains review-required. With at least 0.5% ink, route a
page when its token yield falls below one quarter of the source median. Treat these as
initial corpus-calibrated values and validate them on another source type before making
them permanent defaults.

### 4. Visual inspection remains available at every workflow action

The original page image or PDF page must remain directly openable from its physical
page provenance. The agent may use it during:

- initial source processing and section summarization;
- later synthesis across source summaries;
- evidence-gap review;
- planning or drafting when a passage becomes important;
- review and verification;
- finalization; or
- a user-directed visual-review request.

A page below the automatic threshold may therefore be reviewed later when it becomes
relevant to a more specific claim. A page already reviewed against the same source and
OCR runtime must not be reviewed again unless the source changed, the stored outcome is
unresolved, or the user explicitly requests a new check.

## Agent decision rule

When reading OCR text for a task, the agent uses this sequence:

1. **Existing review status:** If the page is marked visually confirmed or corrected,
   use that reviewed text and do not inspect it again. Reopen it only when the outcome
   is unresolved, the source changed, or the user explicitly requests rechecking.
2. **Relevance:** Does the page or passage contain information material to the current
   task? If not, continue without visual inspection.
3. **Comprehensibility:** Can the relevant meaning be stated without supplying missing
   text, choosing between alternatives, or guessing? If yes, continue from the OCR
   text.
4. **Material uncertainty:** Would the unclear part change a conclusion, chronology,
   attribution, diagnosis, amount, laterality, negation, or other material detail? If
   yes, open the original and visually review the complete page, paying particular
   attention to the uncertain passage or table region. Completing the page-level review
   prevents another workflow action from having to reopen a different part of it.
5. **Record the result:** Write `confirmed`, `corrected`, or `unresolved` to the existing
   correction record, rebuild the canonical page text, and expose the resulting visual
   review status with the page. Do not silently rewrite canonical OCR text from context
   alone.

The agent should open the page when relevant text shows one or more of these conditions:

- an important sentence is broken, truncated, or syntactically unintelligible;
- a number, date, dosage, measurement, name, or identifier appears implausible or
  conflicts with another relevant passage;
- a negation or laterality appears missing, reversed, or inconsistent;
- row-to-column association in a relevant table is unclear;
- a heading or sentence refers to a finding, result, attachment, or continuation that
  appears absent from the OCR text;
- mixed Hebrew and English prevents identification of a relevant drug, test,
  abbreviation, or diagnosis; or
- the agent would otherwise need to guess in order to summarize or rely on the text.

For a page below the automatic threshold, the following do not by themselves justify
additional visual inspection:

- cosmetic header, logo, footer, or punctuation corruption;
- a misspelled word whose intended meaning is clear and immaterial;
- the mere presence of dates, identifiers, measurements, or other numbers; or
- an error in content that is irrelevant to the current task.

This is the canonical decision sentence that managed skills should reference:

```text
inspect visually = relevant AND cannot be used without material guessing
```

The user may always request visual inspection of a page range, document section, table,
or category of values. That explicit scope overrides the automatic review policy.

## Information exposed to the agent

The agent should receive:

- the OCR text;
- physical source and page provenance; and
- at the start of every visually reviewed page block, one short status line:

```text
[Visual OCR review completed: OCR confirmed against the original page.]
[Visual OCR review completed: text corrected against the original page.]
[Visual OCR review attempted: unresolved — <short reason>.]
```

The marker must appear with the page in `parsed-text.txt`, not only in a hidden queue or
confidence sidecar. It is provenance metadata rather than source content. The
corresponding `location-map.json` entry and `ocr/corrections.jsonl` record remain the
authoritative machine-readable state. Before requesting vision, the tool and the agent
check that state; `confirmed` and `corrected` pages are skipped automatically.

The ordinary reading path must not include:

- a table of confidence percentages by page;
- lists of every low-confidence token;
- bounding boxes or raw TSV rows;
- competing OCR readings; or
- speculative replacement candidates.

This avoids consuming context and distracting summarization. The agent sees only a
single completed-review status, never the underlying page percentage or token list.
Detailed confidence and box data stay available to the managed tool for diagnostics,
but the agent sees them only if a specific investigation requires them.

## Implementation plan

### Step 1 — Change page triage

Update the repository source for `.editorlm/tools/ocr-source.py` and its generated
project-shell copy:

- replace the `any token below 70` page trigger with the 20%-content rule;
- parse Tesseract TSV without CSV quote semantics and add a regression fixture
  containing a literal `"` token;
- compare integer counts with `low_content_tokens * 5 > content_tokens`;
- exclude punctuation-only tokens from the denominator;
- distinguish low-ink blank/divider pages from normal-ink pages with abnormally low
  token yield;
- preserve explicit handling for genuinely empty or unusable OCR output;
- emit a stable `ocrReviewRequired` reason distinct from `ocrUnusable`; and
- route every required page through the existing visual-review and correction flow
  before initial source processing completes.

Increment the processor or review-policy version when stored review semantics require
existing projects to rebuild their readiness records. Do not force OCR reruns when the
existing TSV contains everything needed to recalculate the signal.

Treat 20% and the ink-to-token values as initial calibrations from one corpus. Record
per source the number and percentage of pages routed by each reason. A source routing
more than 40% or exactly 0% of its OCR pages triggers a diagnostic notice for later
threshold evaluation; it does not silently change the threshold or block processing.

### Step 2 — Record completed review visibly and only once

Reuse `ocr/corrections.jsonl` statuses and the reviewed kinds already stored in
`location-map.json`. When rebuilding `parsed-text.txt`, prefix each reviewed page block
with the matching short visual-review status line. Normal unreviewed pages expose no OCR
statistics or status table.

Write or change the marker only during the same canonical-text rebuild that recomputes
all `parsedTextLineStart` and `parsedTextLineEnd` values. Include review status in the
page/chunk fingerprint so changed markers or reviewed text invalidate stale embeddings.
Do not preserve old line ranges or embedding chunks across that rebuild.

Before adding a page to visual work, check for an existing `confirmed` or `corrected`
record that matches the current source fingerprint and OCR runtime. Skip it when found.
An `unresolved` record remains eligible for a later attempt. Source or runtime changes
invalidate the prior result through the existing fingerprint/version rules.

Support adding a later agent-selected OCR page to the same correction flow, rebuilding
the canonical text and location map afterward. Preserve exact physical page links so
the agent can open the original immediately.

No new general-purpose file-reading tool is required. Reuse the existing source/page
opening capability and existing local processed-source access.

### Step 3 — Update managed skills

Update the repository-managed source-processing, evidence-review, drafting/review, and
finalization guidance wherever it currently treats OCR confidence as an automatic
visual-review command. Keep one canonical statement of the decision rule and route
other skills to it rather than duplicating a long checklist.

The guidance must state that:

- pages above the 20% threshold and unusable pages are visually reviewed after OCR;
- below-threshold pages may be selected later after relevance is evaluated;
- a below-threshold page is opened when material understanding would otherwise require
  guessing;
- an agent may initiate the check during summarization or any later workflow action;
- completed `confirmed` and `corrected` pages are not reviewed again;
- user-directed visual review always applies to the requested scope; and
- there is no routine fixed or random visual sample requirement.

Update managed `AGENTS.md` language that currently mandates a deterministic sample so
newly initialized projects and refreshed project shells receive the same policy.

### Step 4 — Update status and schema documentation

Document the meaning of `ocrReviewRequired`, `ocrUnusable`, the visible completed-review
markers, and any changed review-queue fields.
Update `Docs/Repository_Context.md` if this plan or an implementation document changes
purpose. Keep user-facing language focused on source processing and targeted visual
inspection, not internal implementation-stage names.

### Step 5 — Package only after verification

After code, managed assets, skills, and tests agree:

- increment the extension version;
- build the extension and installation packages;
- keep only the latest VSIX in `release/`; and
- test both a refreshed existing project and a newly initialized project.

## Verification plan

### Unit tests

- A page with exactly 20% low-confidence content tokens is not queued; a page above
  20% requires visual review.
- A literal `"` OCR token does not consume or combine subsequent TSV rows.
- Punctuation-only tokens do not affect the percentage.
- Hebrew, Latin, and numeric content tokens share the same page calculation.
- The threshold uses exact integer comparison rather than floating-point division.
- The four measured low-ink one-word divider fixtures are not marked unusable, while a
  normal-ink page with abnormally low token yield is marked unusable.
- Empty or unusable OCR receives the stronger unusable state.
- Every `ocrReviewRequired` page needs a durable correction record before initial
  source processing completes.
- Normal processed text contains no confidence table or token list.
- A confirmed or corrected page exposes exactly one compact completed-review marker
  plus page provenance.
- Adding or changing that marker rebuilds later page line ranges and invalidates stale
  embedding chunks.
- An existing confirmed or corrected result is not queued again for the same source
  fingerprint and runtime.

### Integration tests

- Recalculate the existing `אוסמו 2` TSV output without rerunning OCR and confirm that
  the quote-neutral 20% rule routes the stored set of 25 page identifiers to initial
  visual review. Store and compare the identifiers, not only the total.
- Confirm that page 152 remains below the automatic threshold yet can still be selected
  and recorded as visually reviewed when its implausible table values matter.
- Confirm that a source with a genuinely empty OCR page cannot be marked complete
  without resolving that page.
- Confirm that source summaries can reference and open any physical page regardless of
  its automatic-review state.
- Complete a reviewed page, rerun the workflow, and confirm that neither the tool nor
  the managed guidance asks for the same visual review again.

### Managed-guidance tests

Add or update tests demonstrating that the agent:

- visually reviews every page routed by the 20% rule during initial source processing;
- visually checks a relevant implausible value even when the page was not automatically
  routed;
- continues without a visual check when the intended meaning is clear and immaterial;
- may defer the check until drafting or review when relevance emerges later; and
- does not recheck a page marked visually confirmed or corrected;
- follows an explicit user request for visual review.

No per-source deterministic sample test should remain.

## Acceptance criteria

The change is ready when:

1. Existing OCR output is preserved and no multi-pass or word-merging system is added.
2. The `אוסמו 2` automatic visual-review count falls from an uninformative 296-page
   queue to the measured 25-page set under the 20% rule. More precisely, 291 pages
   currently carry the confidence reason; the remaining current items have other
   reasons, including four genuine divider pages handled by the ink-to-token rule.
3. Every page in that set is visually reviewed and recorded before initial source
   processing completes.
4. The agent receives no page-confidence table during ordinary summarization.
5. The agent can open any original page at any workflow action and has the concise
   relevance-and-material-uncertainty decision rule.
6. Every visually reviewed page displays its completed status with its processed text,
   and confirmed or corrected pages are not reviewed twice.
7. Empty or unusable pages cannot silently pass.
8. No fixed visual sample is required for each source.
9. Relevant tests, build checks, managed-asset refresh, and installer packaging pass.
10. Processing logs record the routed rate and reason counts so the corpus-calibrated
    thresholds can be reassessed without exposing those statistics to the agent.

This is a workload and decision-quality change, not a claim that OCR text is verified
or error-free.

## Risks and safeguards

### Silent omissions

An omitted phrase may leave no malformed token for the agent to notice. A fixed visual
sample does not reliably protect against this and is therefore not required. The
practical safeguards are page-count completeness, explicit unusable-page handling, and
the semantic clues in the decision rule: abrupt endings, empty table cells, headings
without content, and references to absent findings or continuations.

### Plausible but wrong text

Confidence cannot detect every valid-looking substitution. The agent should not open a
page merely because such errors are possible; that would return to universal review.
It should inspect when a relevant passage is contradictory, implausible, or material
and uncertain. Final claims must remain proportionate to the evidence actually checked.

### Too many numeric reviews

Medical records naturally contain many dates, identifiers, and measurements. A hard
numeric-confidence rule expands the queue sharply and is excluded. Numeric anomalies
instead use the same relevance-and-material-uncertainty rule as prose.

That semantic rule has a known limit: `78` becoming `780` is conspicuous, while an
unfamiliar measurement changing from `143.2` to `443.2` may look plausible to an agent
without the relevant domain context. This plan does not add another numeric system. If
material numeric errors survive into deliverables after the simplified policy ships,
the first follow-up experiment should test within-column magnitude outliers rather than
another confidence gate.

### Corpus-specific calibration

The 20% page threshold and ink-to-token boundary were selected from two documents in
one case and one scanning environment. They are starting values, not universal accuracy
constants. Logging 0% or more than 40% routed pages identifies sources on which the
signal may not discriminate, but does not automatically alter processing behavior.

### Repeated visual work

A prose marker alone is insufficient to prevent repetition. The correction record and
location-map status are authoritative, and the queue builder must consult them before
routing work. The visible marker ensures that the agent also understands why no new
check is needed.

## Experiment record

The exploratory experiment was performed locally on 2026-09-02. It did not change the
EditorLM application, installed OCR runtime, or project sources.

Thirty stratified pages were rerun under four configurations:

| Configuration | Seconds/page | Mean confidence | Below 70 |
|---|---:|---:|---:|
| Current fast model, `eng+heb` | 1.318 | 80.21 | 21.6% |
| Current fast model, `heb+eng` | 1.329 | 80.40 | 21.3% |
| `tessdata_best`, `eng+heb` | 2.504 | 79.16 | 22.6% |
| `tessdata_best`, `heb+eng` | 2.484 | 79.43 | 22.2% |

Changing language order produced negligible aggregate improvement and sometimes made
mixed-layout reading order worse. `tessdata_best` took about 1.9 times longer, improved
some readings, and introduced other omissions or errors; it did not improve the overall
low-confidence rate. Separate Hebrew-only, English-only, and numeric-only probes also
produced recoveries alongside damage to valid text. Because safely selecting and
combining those readings would require a complex alignment and merge system, all such
work is removed from this plan.

The experiment supports the narrower implementation: retain the current OCR output,
visually review the 25 pages selected by the 20% rule, and let the agent additionally
request targeted visual inspection when other text becomes relevant and materially
uncertain.
