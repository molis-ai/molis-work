> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# Connector permissions and web search

> [Batch 129-1](../../post-anticorruption-roadmap/reference/batches/129.md#batch-129-1-plain) replaced `host-drivers.cjs` with plugin declarations and handlers running in ExtensionHost.

The batch 113 review identified four issues still present at origin/main 1c574f3ae3. The Home integration registry already starts bundled source contributions in ExtensionHost. Its account guard still reads a frozen list. Web search lists live declarations but selects executable code from the auxiliary host bundle. The anonymous search adapter rewrites excerpts, and the search action, source pull and Feed registration refuse single-character queries.

## Behaviour

- Give an enabled bundled integration the same UPS service decision as an installed instance in the calling partition. Use the existing Home enable-consent writer for the Home-level installation. Check before dispatch and on return. A committed withdrawal ends an outstanding account request and prevents its next send. Honour a deny across restarts and keep other partitions independent.
- Use one provider directory for search settings, selection and execution. Resolve the service owner's declared search contribution in the caller's partition and pin that instance for the call. A Home call uses the personal partition for a partition-installed provider. Keep the Home-wide default and last-use contract. A provider that disappears or loses authority cannot dispatch or record success. Use the existing origin-checked host account handle for connected searches. The anonymous provider keeps its pinned public transport.
- Deliver the query and provider excerpt intact. Accept a single character through the search action, Feed registration and plugin source pulls. Feed registration stores the query with only its leading/trailing whitespace trimmed (decision 91). Keep existing source identity, Feed's field budget, provider-owned API constraints and the empty-input check.
- The remaining auxiliary bundle serves account checks, previews and credential parsing, document imports, mailbox onboarding, CLI declarations and execution, delegated repository reads, public feeds, OAuth callbacks, local MCP declarations, marks and test provider overrides. Its full retirement needs separate contracts for these paths and is deferred under the review's size rule.

## Remaining host bundle

`scripts/build-builtin-plugins.mjs` produces `integrations/host-drivers.cjs`. The only runtime loader is `apps/local-host/src/builtin-drivers.ts`. The paths below are relative to `apps/local-host/src/` unless prefixed with `tests/`.

| Bundle use | Consumers |
| --- | --- |
| Account identity, pending-token check, record preview, token parsing and preview availability | `connectors/access.ts`, `connectors/actions.ts`, `connectors/oauth.ts`, `connectors/directory.ts` |
| Document import | `artifact-document-import.ts` |
| Mailbox discovery and onboarding reads | `context-onboarding-delta.ts`, `context-onboarding-sources.ts`, `web-context-onboarding.ts`, `connectors/oauth.ts` |
| CLI command definitions | `connectors/cli.ts` |
| OAuth callback aliases and local MCP declarations | `connectors/oauth.ts` |
| Public Feed vocabulary, intent construction and transport | `plugin-source-pull-service.ts`, `source-pull-intent.ts`, `source-pull-runtime.ts` |
| Git repository reader | `plugin-source-pull-service.ts`. `plugin-platform.ts` and `plugin-executor.ts` reference only the Git type. |
| Brand marks | `workbench-renderer.ts`, `tests/connectors-settings-behaviors.test.ts` |
| Provider override factories and directory tests | `integration-registry.ts`. `index.ts` exports the directory builder exercised with explicit input by `tests/builtin-integration-providers.test.ts` and `tests/security-invariants-graph-cli.test.ts`. |
| Web search before this repair | `connectors/access.ts`. Search now resolves through the live registry. |

A full migration spans several independent interfaces. First emit static marks, CLI definitions, OAuth aliases and MCP declarations as validated data. Then introduce ExtensionHost operations for account checks, previews, documents and mailbox reads with distinct host handles for pending and saved credentials. Move public Feed, CLI and repository I/O behind narrowly scoped host operations, preserving network, subprocess, filesystem and cancellation checks. Migrate each consumer and its behavioural tests. Remove the bundle and loader after verifying all callers and test overrides use the new paths.

## Acceptance

Exercise partition withdrawal before and during account dispatch, selection and execution of an attached search integration, provider loss, and single-character and formatted-text round trips. Retain tests for account changes, credential confinement, cancellation, provider refusals, and anonymous transport. Run the workspace build, rebuild bundled plugins, run the related tests (security files twice), and the health, boundary, lint and secrets gates.
