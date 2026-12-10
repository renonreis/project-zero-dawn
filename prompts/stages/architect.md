# Stage: architect

## Goal
Plan how to meet the spec. Name every file that the develop stage will create or change under `src/`, and say in one line what changes in each. Name the risks that could make a criterion fail.

## Effort
Medium. Read the spec and the files it touches. Write no files. Keep to the smallest change that meets every criterion.

## Done when
- [ ] Every planned file is under `src/` and is not a red path in `policy/risk.json`, unless the task's lane is red.
- [ ] Each acceptance criterion is covered by at least one planned change.
- [ ] Your final message is only this JSON object: `{"approach": "<short paragraph>", "files": ["<path>", ...], "risks": ["<risk>", ...]}`.
