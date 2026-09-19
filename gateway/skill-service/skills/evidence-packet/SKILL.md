---
name: evidence-packet
description: Cloud-managed workflow for creating a verified PDF packet from a user-approved list of original evidence pages. Use when the user asks to assemble, organize, or export an evidence packet.
---

# Evidence Packet

## 1. Select pages

1. Find candidates, then inspect canonical text, originals, and adjacent context.
2. Build immediately from a complete exact user list.
3. Otherwise present one exact reasoned list and wait for approval.

## 2. Build

1. Read [Selection schema](references/selection-schema.md). For new sectioned packets, save a schema-4 selection under `.editorlm/tmp/`, with explicit document boundaries, short titles/findings, date types, source labels and summary basis grounded in the approved evidence: exact source references or anchors in an existing working evidence index, such as the approved medical evidence index for a medical packet. The builder generates short section-level contents and document tables itself.
2. Call `editorlm_build_evidence_pdf`; never assemble a packet ad hoc.
3. Save the PDF under `work/` and the manifest under `.editorlm/knowledge/evidence/`.
4. On validation error, correct the named field and retry without changing approved pages. On an unknown failure, report its code; do not recommend an unchanged retry.

## 3. Safeguards

1. Preserve originals.
   - Keep separate rows for distinct documents sharing a page. Use overlapping document ranges, not duplicate page entries within a section.
2. Disclose omissions or uncertainty.
3. For medical material, distinguish facts from context; never infer a diagnosis.
4. Cover/index wording needs no extra prior approval; the user reviews it after generation. It never authorizes additional evidence pages or repeated occurrences.

## 4. Hand off

- If the page list needs approval, ask approval for that exact list.
- After building, open the PDF and report its name and folder.
- Report technical verification separately from visual review. Inspect every index/cover page with an available compatible renderer; otherwise ask the user to inspect the opened PDF and mark visual review pending. Never register the output as a source to view it.
- Ask the user to review the packet before sharing.
- If blocked, name the missing page decision or supported recovery action. Do not suggest an unchanged retry.
