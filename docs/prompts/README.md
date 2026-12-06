# Review prompts and task requirements

Prompts given to an AI reviewer or to a session running a repository-wide pass, and the original requirements that task specs cite. Before continuing any task, read its spec for the current state, owner and acceptance; nothing here widens the authorization of a current task.

| Material | Use |
| --- | --- |
| [Repository systematic review](repository-systematic-review.md) | How to review architecture, contracts, plugins, data, AI, front end, security, cleanup and tests. Sections 3–12 are the review surface for every pull request ([development workflow §10.1](../../specs/post-anticorruption-roadmap/reference/development-workflow.md#review-quality)). The previous round is in the [archived spec](../../specs/archive/repository-systematic-review/spec.md). |
| [Repository anti-corruption pass](repository-anti-corruption.md) | What a repository-wide anti-corruption pass must achieve and how it is accepted. The first pass is recorded in the [archived anti-corruption spec](../../specs/archive/repository-anti-corruption/spec.md); current rules are in [ARCHITECTURE.md](../system/ARCHITECTURE.md); open work is in the [backlog](../../specs/BACKLOG.md). |
| [Post-merge functional review (archived)](../archive/prompts/post-merge-functional-review.md) | One-off functional review requirements from 2026-09; results in the [post-merge review record](../../specs/archive/post-merge-review/spec.md). |
| [Soft Workbench UI upgrade (archived)](../archive/prompts/soft-workbench-ui-upgrade.md) | One-off design direction from 2026-09; current UI rules are in [DESIGN.md](../../DESIGN.md), task status in the [spec index](../../specs/README.md). |

Both live prompts follow [`AGENTS.md`](../../AGENTS.md) and [decision 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70); when a rule changes there, update these prompts in the same pull request. Older health reports and one-off handovers are in the [docs archive](../archive/README.md).
