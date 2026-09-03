---
name: evidence-packet
description: Cloud-managed workflow for creating a verified PDF packet from a user-approved list of original evidence pages. Use when the user asks to assemble, organize, or export an evidence packet.
---

# Evidence Packet

Find candidate pages with source search, then inspect canonical text, original pages, and needed adjacent context.

If the user gives a complete exact section/source/page list, validate and build it without another approval. Otherwise present one exact, reasoned list and wait for approval.

Save the selection and any covers under `.editorlm/tmp/`, then run `.editorlm/tools/build-evidence-pdf.py`; never assemble a packet ad hoc. Save the PDF under `work/` and its provenance manifest under `.editorlm/knowledge/evidence/`.

Preserve originals. Retrieval cannot prove completeness: disclose omissions or uncertainty. For medical material, distinguish documented facts from context and never infer a diagnosis from one item.
