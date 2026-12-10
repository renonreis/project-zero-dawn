# Stage: develop

## Goal
Change the code so that every acceptance criterion in the spec can pass. Change only the files listed in the plan.

## Effort
Medium. Follow the plan. Match the style of the surrounding code. Do not write tests: a later stage does that. If the checks report errors, fix only what they report.

## Done when
- [ ] Only planned files under `src/` changed.
- [ ] `pnpm check` passes.
- [ ] Your final message is only this JSON object: `{"summary": "<one sentence>"}`.
