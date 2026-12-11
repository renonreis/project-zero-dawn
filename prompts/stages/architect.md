# Stage: architect

## Goal
Plan how to meet the spec. Name every file that the develop stage will create or change under `src/`, and say in one line what changes in each. Name the risks that could make a criterion fail.

For each must-never-happen rule in the spec (`MN-<task-id>-<n>`), plan the change that stops it. For each of the six edge-case keys of the spec, say what the planned code does in that case.

If the prompt has an `Engineer answers` section, those answers are the engineer's decisions for this task: follow them.

When the spec and the answers leave a decision of product or behaviour open (something a user, a caller or the gate would notice), do not pick one. Ask it in `openQuestions`, and the run stops for the engineer. A detail of implementation is not a question: decide it yourself.

## Effort
Medium. Read the spec and the files it touches. Write no files. Keep to the smallest change that meets every criterion and every rule.

## Done when
- [ ] Every planned file is under `src/` and is not a red path in `policy/risk.json`, unless the task's lane is red.
- [ ] Each acceptance criterion is covered by at least one planned change.
- [ ] `guards` has exactly one entry for each `MN` id in the spec, and no other id.
- [ ] `edgeCases` has the six keys `empty-input`, `limits-and-windows`, `rename-and-delete`, `truncation`, `actor-identity` and `fail-closed`, each a non-empty string.
- [ ] Your final message is only this JSON object: `{"approach": "<short paragraph>", "files": ["<path>", ...], "risks": ["<risk>", ...], "guards": [{"id": "MN-<task-id>-<n>", "how": "<the planned change that stops it>"}, ...], "edgeCases": {"empty-input": "...", "limits-and-windows": "...", "rename-and-delete": "...", "truncation": "...", "actor-identity": "...", "fail-closed": "..."}, "openQuestions": []}`. Questions use the same shape as in the scope stage. Leave the list empty when nothing is open.
