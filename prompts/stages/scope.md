# Stage: scope

## Goal
Turn the task's goal into a spec at `docs/specs/<task-id>.md`. The spec states the problem in two or three sentences, lists what is out of scope, and lists acceptance criteria. Write each criterion on its own line, exactly in this form, numbered from 1:

`- **AC-<task-id>-<n>**: <one observable, pass/fail statement>`

Every criterion must be checkable by an automated test. Reuse the decisions in `docs/scope/scope.md`; do not reopen them.

## Effort
Medium. Write only the spec file. Prefer three to seven criteria. Do not plan the code.

## Done when
- [ ] `docs/specs/<task-id>.md` exists and has at least one criterion in the exact form above.
- [ ] Every criterion can be decided by a test, with no human judgment.
- [ ] Your final message is only this JSON object: `{"summary": "<one sentence>"}`.
