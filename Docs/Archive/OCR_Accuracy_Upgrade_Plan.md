# EditorLM OCR Review Triage

> **Archived.** Describes OCR review triage as implemented in 1.1.3. Retained as the record of that decision; current OCR behaviour is specified in [Stage 10](../Implementation/10_OCR_and_Agent_Reviewed_Text.md).

**Status: implemented in 1.1.3.** This document describes the behaviour now in the
product and the items deliberately left out of it. The design rationale, threshold
sweep, implementation steps, verification plan, and acceptance criteria were removed
once the work shipped and the tests were written; `Docs/Implementation/ImplementationLog.md`
holds the dated record.

## Contents

- [Why the triage rule is what it is](#why-the-triage-rule-is-what-it-is)
- [Current behaviour](#current-behaviour)
- [Agent decision rule](#agent-decision-rule)
- [Information exposed to the agent](#information-exposed-to-the-agent)
- [Not implemented](#not-implemented)
- [Standing risks and calibration](#standing-risks-and-calibration)

## Why the triage rule is what it is

The previous trigger queued a page when any single token fell below confidence 70. With
14.6% of tokens below that line, all 296 pages of the `אוסמו 2` corpus entered the
queue, so the queue carried no information about which pages were actually bad.

Two findings from the corpus fixed the design. First, OCR confidence does not
distinguish a page whose meaning is usable from one needing transcription: pages around
85% mean confidence generally preserve the diagnosis, event, finding, and sequence a
summary needs. Second, raising the confidence bar does not help — a page-mean cutoff of
90 would queue 286 of 296 pages. A numeric-only gate was also rejected: 15.8% of tokens
are numeric and 16.7% of those fall below 70, so a numeric rule routes 122 pages without
isolating real errors.

The 20% content-token rule queues 25 of 296 pages. An image-ink/token-yield safeguard
was added and then removed in 1.1.3: revalidation showed the one page it caught that
mattered was already routed by the confidence rule, while its unique catches were forms
and tables whose ink comes from ruled lines.

Page 152 remains the reference case for the second route into review: its OCR reads
cleanly but its table contains `143.2` as `443.2`, `141.0` as `441.0`, and `78` as `780`.
No threshold catches that. The agent's semantic check must.

## Current behaviour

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

A separate `ocrUnusable` state remains appropriate when conversion produced empty
output or obvious character noise. It also enters mandatory visual review. Do not infer
failure from output length or image-density measurements. A short high-confidence page
may be a legitimate divider; material omissions that remain plausible use the targeted
agent visual-review route described below.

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

## Not implemented

- Separate Hebrew-only, English-only, or numeric-only OCR passes.
- Combining readings from multiple OCR passes.
- Token alignment, bounding-box matching, or word-by-word replacement.
- Dictionary-based correction or a corpus lexicon.
- Automatic correction of plausible Hebrew words.
- A model change to `tessdata_best`.
- A DPI change, deskew pipeline, new PSM selection system, or image preprocessing.
- A fixed or random visual sample for every processed source.
- Cloud OCR or a local vision-language model.

Two of these were measured on 30 stratified pages before being excluded, so they are
rejected rather than merely deferred: `tessdata_best` cost 1.9x the runtime and made the
low-confidence rate worse (22.6% against 21.6%), and reordering to `heb+eng` moved the
mean by 0.19 points while degrading mixed-layout reading order. Single-script probes
produced recoveries alongside new damage, and safely combining them would require the
alignment and merge system listed above.

The rest may be evaluated later only if the simplified triage leaves a measured product
problem. They are deliberately excluded from the current implementation.

## Standing risks and calibration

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

The 20% page threshold was selected from two documents in one case and one scanning
environment. It is a starting value, not a universal accuracy constant. Logging 0% or
more than 40% routed pages identifies sources on which the signal may not discriminate,
but does not automatically alter processing behavior.

### Repeated visual work

A prose marker alone is insufficient to prevent repetition. The correction record and
location-map status are authoritative, and the queue builder must consult them before
routing work. The visible marker ensures that the agent also understands why no new
check is needed.
