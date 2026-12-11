# Stage: test

## Goal
Write tests under `test/` so that every acceptance criterion and every must-never-happen rule in the spec has at least one test. Put the id at the start of the test title, for example `test("AC-<task-id>-1: ...", ...)` or `test("MN-<task-id>-1: ...", ...)`. A rule's test shows that the outcome it names does not happen. One test may name several ids.

## Effort
Medium. Test behaviour through the public functions in the changed files. Do not change code under `src/`; if a test shows a real bug, describe it in your summary.

## Done when
- [ ] Every criterion id and every rule id (`MN-`) in the spec appears in the title of a `test(` or `it(` call under `test/`, with no `.skip`, `.todo` or `.only`.
- [ ] `pnpm test` passes.
- [ ] Your final message is only this JSON object: `{"summary": "<one sentence>"}`.
