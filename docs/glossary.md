# Glossary

Terms used in [the product scope](scope/scope.md). Each entry links to the section that defines it.

## Lanes

- **Lane**: the risk class of a change, computed by code from the policy file. A PR takes the highest lane among the files it touches. [Vocabulary](scope/scope.md#vocabulary)
- **Green**: UI, copy, tests and refactors outside risk areas. When checks pass, the PR auto-merges. [Vocabulary](scope/scope.md#vocabulary)
- **Yellow**: business rules, new APIs and new dependencies. It auto-merges when checks pass and a cross-model review reports no blocking finding. [Vocabulary](scope/scope.md#vocabulary)
- **Red**: auth, billing, migrations, secrets and the factory's control surface. It always gets a human PR review. [Vocabulary](scope/scope.md#vocabulary)
- **Unmatched**: a change outside every declared area. It goes through like green, with no extra friction. [Vocabulary](scope/scope.md#vocabulary)

## Levels

- **Level (autonomy ladder)**: how much the agent may do alone, applied per lane and per repo. Promotion follows metrics from logs. [Vocabulary](scope/scope.md#vocabulary), [D7](scope/scope.md#d7-autonomy-ladder-promoted-by-metrics-from-deterministic-logs)
- **N1**: the agent opens PRs and the engineer merges. [Vocabulary](scope/scope.md#vocabulary)
- **N2**: green PRs auto-merge. [Vocabulary](scope/scope.md#vocabulary)
- **N3**: yellow PRs auto-merge too. [Vocabulary](scope/scope.md#vocabulary)
- **N4**: the agent plans its own backlog. [Vocabulary](scope/scope.md#vocabulary)

## Components

- **SOBECK**: the gate. It is a deterministic program, not an AI, that computes the lane and decides whether a PR may merge. [Vocabulary](scope/scope.md#vocabulary), [D4](scope/scope.md#d4-the-gate-is-a-program-not-an-ai-sobeck)
- **GAIA**: the orchestrator (control plane). Code in GAIA decides when the agent runs, what context it gets and whether its output advances. [Vocabulary](scope/scope.md#vocabulary), [D2](scope/scope.md#d2-deterministic-flows-wherever-possible)

## Functions

The function names are tracking labels only. They are never personas in prompts. [D9](scope/scope.md#d9-names-are-tracking-labels)

- **DEMETER**: scope. [Vocabulary](scope/scope.md#vocabulary)
- **POSEIDON**: audit. [Vocabulary](scope/scope.md#vocabulary)
- **ELEUTHIA**: architect. [Vocabulary](scope/scope.md#vocabulary)
- **HEPHAESTUS**: develop. [Vocabulary](scope/scope.md#vocabulary)
- **HADES**: check. [Vocabulary](scope/scope.md#vocabulary)
- **ARTEMIS**: test. [Vocabulary](scope/scope.md#vocabulary)
- **APOLLO**: document. [Vocabulary](scope/scope.md#vocabulary)
- **AETHER**: sync. [Vocabulary](scope/scope.md#vocabulary)
- **MINERVA**: debug. [Vocabulary](scope/scope.md#vocabulary)

## Trailers and branches

All of these are added by a commit-msg hook. [D9](scope/scope.md#d9-names-are-tracking-labels), [F1.6](scope/scope.md#slice-1-pilot-pipeline-n2-green-on-project-zero-dawn)

- **Zd-Function**: the function that made the commit.
- **Zd-Run**: the id of the run that made the commit.
- **Zd-Spec**: the spec the commit works from.
- **Zd-Lane**: the lane of the change.
- **Zd-Model**: the model that wrote the commit.
- **`zd/<function>/<slug>`**: the only allowed branch name form for agent branches.

## Policy file

- **Policy file**: the declarative file that maps path globs and content patterns to green, yellow and red. A reviewable, versioned file replaces ad hoc judgment per PR. [D3](scope/scope.md#d3-risk-is-declarative), [F1.2](scope/scope.md#slice-1-pilot-pipeline-n2-green-on-project-zero-dawn)
