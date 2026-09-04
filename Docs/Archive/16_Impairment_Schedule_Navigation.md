# Revised plan: impairment-first medical evidence workflow

> **Archived.** Delivered as the local baseline, then superseded by [Stage 19 — Server Impairment Schedule and On-Demand Local Law Text](../Implementation/19_Server_Impairment_Schedule_and_On_Demand_Law_Text.md). Kept for traceability; the impairment-first workflow it defines remains in force through Stage 19.

**Status:** Implemented historical local baseline. Version 1.3.0 replaces local structured JSON and TypeScript lookup with the Stage 19 authenticated server lookup while preserving the impairment-first workflow and retained local law HTML.

## Purpose

Build an entirely local EditorLM capability that organizes approved medical material by impairment before any disease-level summary or disability assessment. The schedule guides classification and the later review of conditions, evidence gaps, and a user-requested assessment; it does not diagnose a condition or independently decide entitlement.

## Approved scope

Use the impairment schedule for medical-material classification in National Insurance work injury and general disability, income-tax medical matters, tort claims, and Ministry of Defense / disabled-IDF-veteran matters when no dedicated compensation-officer schedule is available. The Ministry of Defense use is explicitly labelled analogous. The general procedural chapters of the regulations remain intentionally out of scope.

## Agent workflow

1. Create or update `work/MEDICAL_REFERENCES_BY_IMPAIRMENT.md`. It is the first working artifact, organized by impairment headings and, when known, their candidate schedule paths.
2. Read approved medical documents and add a concise factual digest beneath every relevant impairment. Each digest carries an exact source reference. If that impairment already exists, append the new digest there; otherwise add a new heading.
3. Place one document under multiple impairments whenever it materially supports each of them. Preserve supporting, contrary, and uncertain material; do not force a document into only one category.
4. Only after the material is classified, create or update `work/IMPAIRMENT_SUMMARY.md`. Summarize each impairment from all of its collected digests. Return to the cited original source whenever the digest lacks a material fact or the meaning is uncertain.
5. For each impairment, record established facts, candidate schedule criteria, contradictory evidence, and what is missing to determine a degree of disability.
6. If the user asks for an assessment, evaluate the complete impairment summary against every supported candidate criterion and reopen original sources when needed. Consider a higher applicable degree only where every required condition is documented; never manufacture evidence, a diagnosis, or a final entitlement conclusion.

## Managed schedule and lookup tool

- Package the three JSON layers as managed local schedule data: chapter descriptions for routing, the reduced no-percentage tree for navigation, and the full tree for conditions and percentages. Keep the HTML, PDF, and Word source files with provenance and refresh metadata.
- Add a manifest describing scope, source files, known version/refresh status, permitted use, and the Ministry of Defense analogue label. Preserve stable hierarchical IDs; `para_ids.json` is a navigation aid, not the complete index.
- Build one narrow MCP tool: `search_impairment_schedule`. It accepts a Hebrew/English query, optional chapter or provision ID, and a bounded limit. It performs deterministic normalized exact/substring search and returns the provision path, condition text, percentage, and source provenance needed by the classification and summary workflow.
- The tool loads only managed schedule data. It does not read arbitrary workspace files, call a provider, use semantic search, search the web, or add a panel interface.

## Managed skills

1. Add a default **Medical Evidence Classification** skill that implements the two-artifact workflow: references by impairment first, then summary by impairment.
2. The skill requires exact medical-source locations, allows a source under multiple impairments, preserves contradictions, and reports missing criterion evidence instead of guessing.
3. Revise **Medical Committee Argument** to invoke the classification skill before argument drafting and to state the approved use contexts, including the clearly labelled analogous Ministry of Defense fallback.
4. Keep the existing requirement for explicit permission before any external legal/policy search. Local schedule lookup is not an external search.

## Verification

- Validate the three JSON layers, chapter consistency, unique provision paths, valid `para_ids`, and retained conditions/percentages.
- Test Hebrew and mixed-language lookup, chapter routing, provision IDs, bounded results, percentage-bearing conditions, and no-match behavior.
- Test that lookup reads only managed schedule data, returns provenance/scope labels, and makes no gateway or semantic-search call.
- Test adding a digest under an existing impairment, creating a new impairment, placing one source under multiple impairments, and generating summaries only after the references layer exists.
- Test that assessment identifies missing evidence and verifies criteria against the complete impairment collection rather than selecting a percentage from isolated material.
- Test generated-skill restoration, packaged-resource inclusion, and all relevant project tests. Increment the extension version for any local VSIX update and retain only the latest package.

## Open item

Define a repeatable source-refresh and legal-currency review process before the bundled schedule is described as current.

No coding begins until this revised plan is explicitly agreed.
