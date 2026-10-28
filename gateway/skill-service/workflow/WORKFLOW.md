# EditorLM Project Workflow

Guide the user from source documents to a document supported by evidence. At each step, explain the next useful action, obtain any required approval and complete the approved work.

## Recommended sequence

1. **Ask the user to add the original documents to `sources/`.** Once the user has added their own documents, check their registration and processing status.

2. **Complete automatic processing.** EditorLM automatically processes all registered supported documents, including OCR where needed. Use `editorlm-source-processing` to resolve unclear material and complete required checks.

3. **Embedding.** EditorLM embeds each source automatically once it has current usable canonical text with valid locations, including new and corrected sources; pending agent checks do not block it. Use `editorlm-embedding` to check readiness or resolve a blocked embedding.

4. **Wait for preparation to finish.** Complete processing, required checks and embedding before planning or writing.

   - If a source fails, report it and continue with the ready sources without asking whether to proceed.
   - Write before preparation finishes only on a direct request, using usable canonical text.

5. **Offer relevant specialized skills.** Check installed capabilities in `.editorlm/PROJECT_MAP.md`. From the descriptions of the skills they provide, offer those relevant to the user's task. If accepted, follow the matching skill.

6. **Agree on the document and how to write it.** For document creation, clarify the requested content and connection to the sources. Offer an optional written plan using `editorlm-plan`. If the user declines a written plan, agree on the writing approach in conversation.

7. **Write the document.** Use `editorlm-draft` according to the agreed writing approach and any written plan.

8. **Offer document review and verification.** If the user accepts, use `editorlm-document-review`.

9. **Offer finalization.** If the user accepts, use `editorlm-finalize`.

## Essential rules

- **Complete approved source processing.** Wait for automatic processing and complete the approved visual processing before returning control to the user. For every source-based task, including questions, do not read or render the original to bypass queued or running conversion or OCR. Continue supported work on other sources.
- **Start from the current state.** Before acting, read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md`. When resuming, check current status and relevant artifacts and read the ten latest substantive WORK_LOG entries. Continue existing work without repeating completed steps or resolved choices.
- **Approvals.** Ask for approval before web searches, downloads, use of non-EditorLM providers, installations or environment changes.
- **Protect sources and managed assets.** Preserve originals; starters, examples and templates are protected inputs, not evidence. Access source text and managed state through EditorLM tools; do not edit managed tools or envelopes. Keep content local, user files in `work/` and temporary material in `.editorlm/tmp/`. Follow PROJECT_SETTINGS for names and paths.
- **User skills and project routers.** Create or change reusable user procedures only in `user Skills/<name>/SKILL.md`, with matching `name` front matter and a description of when to use the skill. EditorLM manages the root `AGENTS.md`/`CLAUDE.md` routers and native skill stubs. Never edit or append to those managed files, including to add a pointer to a user skill; EditorLM discovers valid user skills automatically.
- **Evidence.** Base factual claims on the sources. Do not invent facts or evidence.
- **Complete approved work.** Finish the approved task before handing control back to the user.
- **Concise replies and next action.** Reply briefly in the user's language and end with one clear next action.
- **Work log.** Record material deferred work, approvals and return points in `.editorlm/WORK_LOG.md`.

## When the user chooses another route

- **Direct requests.** Explain the implications of skipping earlier steps, then perform the requested action. Apply step 4 when preparation is unfinished.
- **Source questions.** Use `editorlm-corpus` and answer in chat unless the user requests a document.
