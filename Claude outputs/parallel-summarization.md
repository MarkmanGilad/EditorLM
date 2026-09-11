# Parallel summarization

Source Processing explicitly requests sub-agents (delegation, parallel agent work) for this step. The original source is never split or copied; only the reading is divided.

## 1. When

1. Apply only after a source's canonical text is complete: direct text, a completed conversion, or a completed OCR review. Conversion, OCR, page review and corrections stay sequential per the existing routes.
2. Split a source into reading ranges when it has more than 50 mapped pages, or more than 2,000 canonical lines when it has no page map.
3. In a multi-source scope, give each source below that limit one sub-agent for its whole text.
4. Keep the sequential process for one source within the limit, or when the client offers no delegation tools.

## 2. Plan ranges (primary agent)

1. Take the version and size from `editorlm_get_source_processing_status` or `editorlm_get_source_record`; do not read the source to plan.
2. Cut consecutive ranges of about 50 pages (or 2,000 lines) covering the whole source, with an overlap of 2 pages (or 60 lines) at each boundary. Cut at page breaks; do not spend reads searching for topic boundaries.
3. Create the combined summary file with a short introduction placeholder and `<!-- editorlm-summary-progress: L0 -->`, and register it with `complete: false` per Resume a summary. If work is interrupted, resume from the returned ranges and this marker.
4. Number the ranges in source order and keep the list until the merge is complete.

## 3. Brief each sub-agent

1. Spawn without inherited conversation (on Codex, `fork_turns: "none"`). The brief is self-contained: Project Subject text or `general`, exact source path, `version`, the range as `line_start`/`line_end` or `location`/`location_end` including its overlap, the required output in section 4, and the constraints below.
2. Tell it to call `get_project_tool_guide` and follow "Focused source reading": read the range in ordered calls, retain `version`, and stop and report if the version changes. It loads no other skill.
3. Constraints: read only the assigned range plus overlap. Never start OCR, submit or complete page reviews, correct text, update records, embed, write files, edit the summary or the medical index, search the web, or ask the user. It may view pages and close-ups with `editorlm_get_rendered_source_page` under the tool-guide rules; it reports pages that need review instead of reviewing them.
4. Run at most three sub-agents at a time; start the next range when one finishes. Wait with long intervals (minutes), not repeated polling.
5. Under a known medical task, say so in the brief and request section 4 item 5.

## 4. Sub-agent report (final answer only)

1. `Range`: source, version, first and last canonical line actually read, and whether the range was clipped.
2. `Summary`: sections in the Combined summary format in source order, with searchable headings by chapter, witness or topic and `[L120-L245]` references to this version. Overlap material is summarized once, in this section.
3. `Boundary`: open threads at the start and at the end of the range, such as a testimony, topic or table that continues, each with its lines.
4. `Flags`: unresolved OCR uncertainty, user-supplied unverified text, illogical or contradictory material passages that need page review, and embedded images not describable from text, each with page and lines.
5. `Medical` (only when requested): each finding with date or explicitly unknown, document identity, exact lines and physical page, for the primary agent's index update.
6. The answer is the only deliverable; a sub-agent writes nothing.

## 5. Merge (primary agent)

1. Assemble the sections in source order into the one combined summary. Overlapped material appears once; join boundary threads that continue across ranges under one heading; keep every `[L…]` reference.
2. Check coverage before anything else: ranges are consecutive, every line of the source is inside a reported range, and every range reported the same version. Re-run a failed, stale-version or incomplete range yourself or with a new sub-agent.
3. Resolve flags sequentially through the existing routes: page review, Agent Vision, corrections. After a correction, reread and refresh the affected sections against the new version.
4. Under a medical task, classify the returned findings and update the index per Medical Evidence Classification before reporting the source.
5. Write the introduction, remove the progress marker, report through `editorlm_update_source_record`, then embed per Complete.
6. Mention sub-agents to the user only when a failure or an unresolved flag changes the next action.
