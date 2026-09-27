---
name: editorlm-corpus
description: Use the authoritative, generated Corpus Map to navigate registered sources, recorded corpus state, and available artifacts. The map is never edited directly.
---

# Corpus Map

## Related guidance

Load the declared `shared.source-references` before original-link lookup or cited findings; ordinary corpus navigation or state inspection does not require it. Workflow owns the question-answering procedure.

## Purpose and required rules

1. **Purpose.** Use `.editorlm/knowledge/corpus/CORPUS_MAP.md` to understand the registered corpus: which sources exist, each source's recorded state, and the available canonical text, locations, and summaries. It is the agent's authoritative corpus record for the last saved state; a map row is not a live readiness check or proof of completion.
2. **Authority.** `CORPUS_MAP.md` is the only corpus record the agent reads. The source registry is an internal implementation store; the agent never reads or edits it directly.
3. **Generated view.** The Corpus Map is a read-only view generated from the source registry. It refreshes automatically after every saved registry update.
4. **No direct update.** Never edit, annotate, or otherwise update `CORPUS_MAP.md`. Use the EditorLM tool that records the permitted change in the source registry; the map then refreshes automatically. A map-refresh retry repairs only a reported rendering failure and never changes corpus state.

If a map refresh fails, the registry save remains valid and the last valid map remains in place.

## Reading the map

The map contains one entry per registered source, including incomplete and failed sources. Its generated **Legend** defines source and selected-output states, stale artifacts, duplicates, waivers and page-scan meanings; read it with the entries. Use the map to select sources and navigate available canonical text, locations and current summaries. Choose continuation from the user's selected action and its current obligations.


## Tools for reading and updating

1. **Read the corpus and its artifacts:** read the map and selected summary sections with normal file tools. Read canonical source text and original locations through EditorLM MCP tools.
2. **Inspect the selected source:** the active Source Processing, Review, or Office skill selects the MCP visual route and its required mode.
3. **Read operation-specific state:** use `editorlm_get_source_processing_status` only when the active skill requires a current response or version. Source Processing uses its review-queue tools to identify visual items that require action.
4. **Update source state:** use the EditorLM tool owned by the active action. Processing, OCR, review, coverage, correction, and embedding tools update their own registry state. For an agent-owned record value such as a description, summary, approval, identity decision, or context summary, use `editorlm_update_source_record` according to its MCP schema. Every successful registry save refreshes the map automatically.
5. **Retry rendering:** use `editorlm_update_corpus_map` only after a reported map-refresh failure. It regenerates the view but does not change a source, the registry state, or processing state.

For source completion, summary policy, approvals, identity, recovery, and embedding selection, load the skill that owns that action and follow the current MCP result. Updating internal source state neither selects an embedding scope nor grants approval.

For a direct corpus request, report the map's recorded readiness and the next incomplete action returned by current status; do not present the map alone as completion evidence.
