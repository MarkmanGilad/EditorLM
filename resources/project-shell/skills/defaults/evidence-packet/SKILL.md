---
name: evidence-packet
description: Build a verified PDF of approved original pages with provenance.
---

# Evidence Packet

Read and follow the shared language, brevity, approval, evidence, writing, and next-action rules in project `AGENTS.md`.

On **Create Evidence Packet**, clarify scope only if needed. Locate candidates with semantic/exact search, then inspect canonical text, original pages, and needed adjacent context.

**Approval — two paths:**
- If the user supplies a complete exact section/source/page list, that request approves the manifest and build after validation; do not ask again.
- For agent-chosen pages, present one complete reasoned list and wait for one approval.

Save its JSON and any generated section covers under `.editorlm/tmp/`, then run `.editorlm/tools/build-evidence-pdf.py`; never assemble it ad hoc. The PDF goes under `work/`; its provenance manifest is retained under `.editorlm/knowledge/evidence/`. Section packets use verified single-page covers and schema 2; repeat pages only across sections. Report the PDF and folder; source signatures are not preserved.

Retrieval cannot prove completeness. Preserve originals and disclose uncertainty or omissions. For medical material, never infer a diagnosis from an isolated item; distinguish documented facts from context.

