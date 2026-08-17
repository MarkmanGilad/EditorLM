# Stage 9 — Contextual Knowledge and Verification

**Status:** Planned; detail and approval required before implementation.

## Intended goal

Implement the AI knowledge layers specified in [Corpus Navigation and Knowledge Architecture](../Corpus_Navigation_and_Knowledge_Architecture.md): create general and context-directed summaries, enrich the existing Corpus Map with links to those generated knowledge artifacts, add evidence links, and establish the verification workflow that checks both source references and claim support.

Before initiating the plan skill, implement the Codex-led evidence-gap check defined by `skills/source-processing/SKILL.md`. It reports likely missing material and asks the user to add it, explicitly authorize a web search, or proceed without it. It does not initiate web search, download external material, or add it to the project without permission. This standing rule also applies during planning, drafting, review, and verification.
