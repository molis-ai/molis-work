# E line (113 docs/Skill English rewrite) — code that still contradicts AGENTS.md / decision 70 (found 12-05)

Docs were written to match current code; these are code-side gaps for the owning lines, not fixed in the docs PR.

- `PLUGIN_MODEL_LIMITS` (packages/contracts/src/platform/plugin-model.ts) still caps plugin `services.model` timeout/output tokens; `packages/plugin-runtime/src/model-service.ts` also caps images (count, per-image, total). Decision 70 says derive from the selected model, no platform business caps.
- Prompt `version` still required by `defineInstructionPrompt`; `override_policy` editable/protected still the model (127-1 planned). `tests/prompt-registration.test.ts` still has `WORDING_HISTORY` fingerprint lock.
- Agent role `version` (AgentRoleDeclaration) still required; coordinator rulings 10-19/12-04 on bumping it kept in the Skill until version fields go.
- Skills: `SkillRef` still carries `plugin_version` + `publisher_signature`; skill drafts still go draft → adopt (signs with Home publisher identity, next pack version) — decision 70 says save-is-effective, no versions, no signing.
- Plugin packages: `tooling/plugin-cli` still has `sign`/`verify`/`--allow-unsigned-development`; `packages/plugin-runtime/src/package-verification.ts` still verifies Ed25519 signatures.
- Plugin Studio has no Agent yet (horizontal/plugin-studio README: K line); old `apps/local-host/src/plugin-builder/skill.ts` chapter mounting is gone (dead link removed from PROLOGUE-AI.md).
- From the parallel-dev/prompts helper: `apps/local-host/src/home-upgrade.ts` looks like a Home upgrade/put-back engine; `apps/local-host/src/agent-sessions-project-deletion.ts:24` throws a bare Chinese message; `scripts/run-tests/strata.mjs:70` comment still mentions `pnpm studio:replay`; `development-workflow.md` §10.1 row 5 still lists "巨大单元"; `batch-runbook.md` §8/§9 still carry content-versions/studio:replay/page-asset transition notes; `.github/workflows/visual-audit.yml` still exists; `docs/system/THIRD-PARTY-PLUGINS.md` cites anti-corruption §4.6 "signing trust" (gone).
