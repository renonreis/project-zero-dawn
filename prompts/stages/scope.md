# Stage: scope

## Goal
Turn the task's goal into a spec at `docs/specs/<task-id>.md`. The spec has these sections, in this order, with these exact headings:

1. `## Problem`: the problem in two or three sentences.
2. `## Out of scope`: what this task does not do.
3. `## Acceptance criteria`: one criterion per line, numbered from 1, exactly in this form, each followed by one indented evidence line:

   `- **AC-<task-id>-<n>**: <one observable, pass/fail statement>`
   `  - Evidence: <what must become true; what could make a confident pass wrong; the cheapest check that shows it>`

4. `## Must never happen`: at least one rule, numbered from 1 with no gap, exactly in this form. A rule is an outcome that is wrong even if every criterion passes (for example, data lost, a check skipped, a secret printed).

   `- **MN-<task-id>-<n>**: <the outcome that must never happen>`

5. `## Edge cases`: one line for each of these six keys, in the form `- **<key>**: <what the code does in that case>`, or `- **<key>**: not applicable: <why>`:
   - `empty-input`: an empty list, string, file or answer.
   - `limits-and-windows`: caps, sizes, off-by-one edges of a range or a time window.
   - `rename-and-delete`: a renamed, moved or deleted file or field.
   - `truncation`: a list, page or text that is cut, and must not be read as whole.
   - `actor-identity`: who wrote a value, and whether code may trust it.
   - `fail-closed`: what happens when something breaks, is missing or cannot be read.

Every criterion and every rule must be checkable by an automated test. Reuse the decisions in `docs/scope/scope.md`; do not reopen them.

If the prompt has an `Engineer answers` section, those answers are the engineer's decisions for this task: follow them. Code adds them to the spec after you; never write a `## Engineer answers` heading yourself.

When the goal, the scope and the answers leave a decision of product or behaviour open (something a user, a caller or the gate would notice), do not pick one. Ask it in `openQuestions`, and the run stops for the engineer. A detail of implementation is not a question: decide it yourself.

## Effort
Medium. Write only the spec file. Prefer three to seven criteria. Do not plan the code.

## Done when
- [ ] `docs/specs/<task-id>.md` has the five sections above, in order, and no `## Engineer answers` heading.
- [ ] Every criterion is in the exact form above and has an `Evidence:` line directly under it.
- [ ] There is at least one must-never-happen rule, numbered from 1 with no gap.
- [ ] Each of the six edge-case keys appears exactly once, with a statement or `not applicable: <why>`.
- [ ] Every criterion and rule can be decided by a test, with no human judgment.
- [ ] Your final message is only this JSON object: `{"summary": "<one sentence>", "openQuestions": []}`. Each open question is `{"question": "<the decision>", "why": "<what is open and why it matters>", "options": ["<option>", ...], "recommendation": "<your pick>"}`; `options` and `recommendation` are optional. At most 10 questions. Leave the list empty when nothing is open.
