# PPTX Sources

- Reuse automatic extraction of the approved presentation; if it is missing or reports a recoverable failure, load `source.convertible` and use `editorlm_extract_source` under its recovery rules. Retain slide, component and speaker-note locations.
- Impress rendering has limited fidelity. Take text and table values from canonical extraction; use images to inspect visual components and relationships. Materially obscured content, conflicting labels or meaningful color differences remain unresolved.
- When inspecting candidates, follow **Slide and cell assets** in Visual Sources. Slide viewing uses `page` as the original slide number, including hidden slides; navigation sheets are navigation only. Retain the returned source hash and report limited rendering fidelity; a successful render is not verification.
- Classify every candidate, including inherited graphics, diagrams, equations and unknown objects. Reuse valid readings for identical assets, but check changed crop, transform or context. Extracted text alone does not establish visual coverage.
- Render failures, active/external content and material animation or media that static rendering cannot resolve remain explicit gaps. Never execute media, fetch links, install a renderer or request a PDF as a compulsory substitute.
- Summarize supported canonical content with its slide locations and open limitations. Complete only after current extraction, required summaries and all material visual coverage are resolved. Legacy completion reports without coverage are insufficient.
