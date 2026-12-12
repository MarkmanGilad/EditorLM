---
name: editorlm-corpus
description: Use the authoritative, generated Corpus Map to navigate registered sources, recorded corpus state, and available artifacts. The map is never edited directly.
---

# Corpus Map

## Related guidance

Load the declared `shared.source-references` before original-link lookup or cited findings; ordinary corpus navigation or state inspection does not require it. Answer source questions in chat. Only on request, save the question, findings, links and open points in `work/<NAME>.md`.

## Read the current state

- Read `.editorlm/knowledge/corpus/CORPUS_MAP.md` with normal file tools. This is the agent's only authoritative saved corpus record. Never access the internal registry directly or edit the generated map.
- Read its Legend for state, stale artifacts, duplicates and scan meanings. Each registered source has an entry, including incomplete and failed sources. Locate canonical text and original locations through EditorLM tools.
- A map entry alone cannot prove readiness. For a direct corpus request, report the saved state and the next incomplete action from current status. Use `editorlm_get_source_processing_status` when the active task needs a current result or version.
- Let the active skill select the required visual mode and queue. Follow its rules for approvals, identity, recovery and completion.

## Record changes

Processing, OCR, review, coverage, correction and embedding tools save their own changes. Use `editorlm_update_source_record` only for agent-owned fields such as a description, approval or identity decision. A record change grants no permission.

Each successful save refreshes the map automatically. If rendering fails, the save and last valid map stand. Retry only a reported rendering failure with `editorlm_update_corpus_map`. This regenerates the view without changing source or processing state.
