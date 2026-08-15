# EditorLM Project Guide

## Project purpose

EditorLM is an AI-assisted, source-grounded document-development project environment. It brings a project-based agent workflow to research-intensive writing, including legal, academic, and professional documents.

The product begins as a VS Code extension and may later become a standalone Code - OSS-based desktop app with EditorLM branding and document-focused defaults.

## Current stage

This repository is currently in product-definition and planning mode. Preserve the core vision in `Docs/EditorLM_Project_Summary.md`; do not begin implementation, select a final technology stack, or add speculative dependencies unless the user explicitly asks.

Treat requests to review, discuss, critique, or assess a plan as read-only. Do not edit files or begin implementation unless the user explicitly asks for the requested change.

## Product principles

- Treat documents as persistent projects, not one-shot chat outputs.
- Keep source material, requirements, plans, outlines, drafts, reviews, and revisions inspectable and editable.
- Support staged work: understand, research, plan, outline, approve, draft, verify, review, and revise.
- Keep original sources available and ground substantive claims in retrievable evidence.
- Design for human control and explicit review, especially for legal or other high-stakes writing.
- Prefer a small, testable MVP over broad platform ambitions.

## Planning guidance

- When starting a genuinely new plan, use the `grill-me` skill to clarify the important decisions before producing the plan. This does not apply when correcting, adjusting, or continuing an already agreed plan.
- Separate product vision, MVP scope, architecture, roadmap, and implementation tasks into distinct documents.
- State assumptions, open questions, non-goals, and decision criteria plainly.
- Prioritize source provenance, citation/claim verification, privacy, and reliable ingestion early in planning.
- Do not present model output as verified legal, academic, or factual advice without an evidence-review workflow.

## File conventions

- Keep product documentation in `Docs/` using Markdown.
- Use clear, durable filenames such as `MVP_Scope.md`, `Architecture.md`, `Roadmap.md`, and `Open_Questions.md` when those artifacts are requested.
- Preserve user-authored text and make focused edits; do not rewrite whole documents unless asked.

## Relevant skills

Use the available skills when their task matches:

- `grill-me` for clarifying a new product or feature idea before planning or implementation.
- `ubiquitous-language` for establishing and maintaining a shared glossary of product and domain terms.
- `plan-review` for a read-only review of a product, feature, or implementation plan before approval.
- `stage-review` for a read-only review of an implemented, approved stage before human sign-off.
- `tdd-stage` for an approved behavior-changing implementation stage that can be covered by automated tests.
- `documents:documents` for creating, editing, rendering, or visually verifying Word documents.
- `pdf:pdf` for reading, creating, inspecting, rendering, or verifying PDFs.
- `presentations:Presentations` for slide decks.
- `spreadsheets:Spreadsheets` for standalone spreadsheet artifacts.
- `imagegen` for new raster visual assets, such as product imagery or mockups.
- `openai-docs` for current, authoritative information about Codex, OpenAI products, APIs, pricing, or capabilities.
- `sites:sites-building` and `sites:sites-hosting` only if the project becomes a hosted website or contains `.openai/hosting.json`.

Do not use browser automation, external connectors, or plugin-management workflows unless the requested work requires them.

## Verification

- For planning and documentation changes, check factual consistency with the project summary and ensure Markdown renders cleanly.
- For future implementation work, run the relevant formatter, tests, and build checks before reporting completion.
- For source-grounded capabilities, maintain evaluation cases that cover expected retrieval, exact source locations/citations, and deliberately unsupported claims.
- Never claim a citation, source link, or generated deliverable has been verified unless it has actually been checked.
