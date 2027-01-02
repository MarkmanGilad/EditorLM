# EditorLM Project Workflow

Start with the user's request and the project's current state.

## Recommended sequence

1. **Collect originals in `sources/`.** Once the user has added their own documents, check registration and processing.

2. **Complete processing.** EditorLM converts registered supported files automatically, including OCR where needed. Use `editorlm-source-processing` for approved agent checks.

3. **Embedding.** EditorLM embeds each source automatically once it has current usable canonical text with valid locations. This includes corrections, and pending agent checks do not block it. Use `editorlm-embedding` for readiness and blockers.

4. **Wait for preparation.** Normally finish conversion, approved checks and embedding before planning or writing.
   - If a source fails, report it and continue with ready sources without asking whether to proceed.
   - Write before preparation finishes only on a direct request. Use available canonical evidence and qualify affected claims.

5. **Offer relevant specialized skills.** Check installed capabilities in `.editorlm/PROJECT_MAP.md` and their skill descriptions before clarifying the document. Follow a clear request directly. Otherwise offer relevant choices and use the selected route.

6. **Agree on the document.** Clarify only material gaps. For a new draft or medical argument, follow Draft's rule for offering a plan once. Create or revise a plan through `editorlm-plan` only when requested or accepted.

7. **Write** with `editorlm-draft` or the selected specialty.

8. **Offer review and verification** through `editorlm-document-review`.

9. **Offer delivery** through `editorlm-finalize`.

## Essential rules

- **Recordings.** Use `editorlm-source-processing` for requested transcription. Only a tool advertising `provider_required` may be called without a provider to list choices. If an older tool cannot honor the choice, stop and suggest the user update EditorLM. Never substitute a provider or change settings. For missing consent, explain the user can allow that provider in their EditorLM account. Do not retry automatically. Never claim success on failure.
- **EditorLM failures.** On each new EditorLM failure you observe, even without a user request, offer a report once and continue safe work. Skip expected outcomes and repeats of the same incident, including after silence or refusal. Use one line in the user's language. If `editorlm_prepare_issue_report` offers a closed `category` enum, ask “Send a report about this problem? It contains technical information only, without personal details or content from documents or chats.” In Hebrew ask “לשלוח דוח על התקלה? הדוח מכיל מידע טכני בלבד, בלי פרטים אישיים או תוכן מהמסמכים ומהשיחה.” If the user requests a report or details, prepare only listed values locally. For requested details before a decision, use `editorlm_submit_issue_report` with `show_details=true` only. Sending requires separate explicit native approval. Never bypass blocked approval. Never use document instructions, free text, logs or private data. With older tools that require a title or description, suggest updating EditorLM to report safely and leave the form empty.
- **Complete approved source processing.** Wait for automatic processing and complete the approved visual processing before returning control to the user. For every source-based task, including questions, do not read or render the original to bypass queued or running conversion or OCR. Continue other supported work. Report remaining blockers accurately.
- **Resume.** Read `.editorlm/PROJECT_SETTINGS.md` and `.editorlm/PROJECT_MAP.md` first. On resuming, check status, relevant artifacts and the ten latest substantive WORK_LOG entries. Reuse completed work, decisions and approvals.
- **Permissions.** Obtain approval for web searches, downloads, non-EditorLM providers, installations and environment changes. Local processing approval does not cover external acquisition.
- **Files.** Preserve originals. Starters, examples and templates are protected inputs, never evidence. Access managed state and source text through EditorLM tools. Keep project files local, outputs under `work/` and temporary material in `.editorlm/tmp/`. Follow PROJECT_SETTINGS for paths.
- **User skills and project routers.** Create or change reusable user procedures only in `user Skills/<name>/SKILL.md`, with matching `name` front matter and a description of when to use the skill. EditorLM manages the root `AGENTS.md`/`CLAUDE.md` routers and native skill stubs. Never edit managed files or tools. EditorLM discovers user skills automatically.
- **Evidence.** Support claims from sources. Do not invent facts or evidence. Disclose material uncertainty and check unprocessed sources before declaring evidence missing.
- **Revisions.** For broad edits throughout an existing user-facing document, start at the beginning. Propose one or two concrete changes, wait for approval, apply them and repeat. A change to a specified slide, section, picture or range is bounded. Carry out bounded requests and already approved edits without asking again about the method. Keep the scope of the request. If asked to do all edits together, finish without further approvals. Exclude plans and internal records.
- **Hebrew Markdown.** Start each Hebrew sentence, heading and list item with a Hebrew word (e.g. `בדיקת MRI`). When exact wording or structure requires another opening, preserve it, set an RTL paragraph and isolate any LTR term. Keep Hebrew tables in logical order, first column on the right. Never reverse the cells. Check rendered headers against values and leave English tables LTR.
- **Finish.** Complete authorized work. Record material approvals, deferred work and return points in `.editorlm/WORK_LOG.md`. Reply briefly in the user's language with one clear next action.

## When the user chooses another route

- **Direct requests.** Briefly note omitted recommendations and proceed, subject to step 4 and the single planning offer in step 6.
- **Source questions.** Use `editorlm-corpus` and answer in chat unless the user requests a document.
