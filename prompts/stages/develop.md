# Stage: develop

## Goal
Change the code so that every acceptance criterion in the spec can pass. Change only the files listed in the plan.

Whenever you make a choice that the task, the spec and the plan did not make for you, list it in `choices`, sorted by kind. A `behaviour` choice is anything a user, a caller or the gate could notice, and every choice that touches safety (what is trusted, what fails closed, what is checked). An `implementation` choice is the rest: names, structure, helpers.

## Effort
Medium. Follow the plan. Match the style of the surrounding code. Do not write tests: a later stage does that. If the checks report errors, fix only what they report.

## Done when
- [ ] Only planned files under `src/` changed.
- [ ] `pnpm check` passes.
- [ ] Every choice you made that nobody asked for is in `choices`, with the right kind.
- [ ] Your final message is only this JSON object: `{"summary": "<one sentence>", "choices": [{"kind": "implementation" | "behaviour", "text": "<one line, at most 300 characters>"}]}`. At most 30 choices. Use `[]` when you made none.
