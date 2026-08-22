---
name: tdd-stage
description: Implement an approved behavior-changing stage using red-green-refactor. Use when a stage has clear expected behavior and automated tests can describe it.
---

# TDD Stage

Keep user-facing progress and completion reports brief; include only the outcome, material exception, and next action.

1. Read the approved stage document and identify the observable behavior to add or change.
2. Write a focused test that fails for the missing behavior.
3. Run the test and confirm the failure is meaningful.
4. Make the smallest implementation change that makes the test pass.
5. Run the relevant tests.
6. Refactor only while the tests remain green.
7. Update `ImplementationLog.md` and any affected stage or plan document with the completed work and tests run.

Do not expand the scope beyond the approved stage.
