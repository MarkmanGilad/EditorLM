# XLSX Sources

XLSX extraction records sheet/drawing occurrences, shared images and stored chart labels. Use the visual queue, including hidden sheets.

For an image marked `embeddedImageReviewEligible`, view its asset and submit `mapping.kind: embedded_image` with the exact asset identity, visual basis and occurrence/context basis. Review repeated occurrences separately. A cell anchor is not a verified full object extent or printed page.

For charts or transformed images, view the Calc derivative through the same page tool and submit its path/id/hash, inspected pages and occurrence-identification basis. Calc uses stored formula results, exposes hidden sheets in a private copy and may clip cell display; it neither proves result currency nor replaces full cell text. Unsupported formula/link contexts fail explicitly. Missing rendering or uncertain identification stays `unresolved`; unsupported objects are not accepted through this route. XML labels or coverage text cannot replace visual review; formula, format and other coverage gaps remain separate. Old XLSX records without the current visual inventory require re-extraction; status points to `editorlm_extract_source`, and coverage resubmission cannot renew them. Binary XLS retains its existing route.

Calc and the XLSX inventory select the same OOXML Fallback branches. Missing or ambiguous fallback blocks rendering. Saved reviews remain valid when only Calc or fonts change. Open the retained image/PDF with mode review, review_element_id and current source/map hashes; select a page only for a multi-page mapping. No Office conversion occurs, and missing evidence is not replaced. A policy-version change alone does not invalidate a decision. Current canonical text is usable for explicitly scoped embedding while visual obligations remain open.

For Excel inspect hidden sheets, charts/drawings/comments, formulas, external links and presentation-dependent meaning. Distinguish formula expressions and stored cached results from fresh calculation. Do not run macros, links or code. A simple table needs no render when inspection establishes that its meaning is fully retained.

For review decisions and publication, follow the shared procedure in [Visual sources](visual-sources.md).

A missing or changed retained review image/PDF affects only its dependent occurrences. The queue exposes them as `unresolved` with `evidenceUnavailable`; their recorded readings remain in canonical text, without a current verification claim. Continue unrelated review work. Text reads and search metadata report `unverifiedVisualItems`, and affected visual locations carry `verification: "evidence_unavailable"`. Restore the recorded evidence or publish a newly inspected mapping; do not silently rerender or discard prior readings. Restoring unchanged evidence requires no repeated semantic review. Status reads project these facts without writing; an explicit readiness refresh may publish them.
