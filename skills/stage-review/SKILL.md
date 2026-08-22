---
name: stage-review
description: Review an implemented stage against its approved requirements, plan, changed files, tests, and implementation log. Use after coding a stage and before human approval.
---

# Stage Review

Keep the user-facing review brief: report only actionable findings and omit routine pass details unless requested.

1. Read the project definition, implementation plan, current stage document, implementation log, changed source files, and relevant tests.
2. Compare the implementation with the approved scope, including the classes or modules allowed to change.
3. Report findings as bugs, risks, missing tests, documentation gaps, or confirmed pass items.
4. Give each finding concise evidence and a suggested correction.
5. Do not modify files during the review.

After the human approves review findings, apply only the approved fixes. Update `Review.md`, `ImplementationLog.md`, and any affected stage or plan document.
