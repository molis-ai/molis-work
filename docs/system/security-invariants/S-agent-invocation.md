# S-agent-invocation

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-agent-invocation | When the Agent registration wrapper lacks a real invocation control, or the control has already refused, it refuses to run the handler and any business write; it must not patch in an empty authority check | `horizontal/agent-host/src/capability-registration.ts` | `tests/agent-start-authority.test.ts`「D0134 missing invocation and failed authority never reach Agent Host」; `tests/security-invariants-project-mcp-management.test.ts`「C-09: the MCP store rechecks the enclosing operation after the saving action's last await」 | None |

Project MCP management keeps the original call's signal, asynchronous checks and synchronous before-write check. Saving a credential, sending a transport frame, committing configuration and recording a check result each recheck the original call and the enclosing run. Ordinary saves queue per connection, and binding a credential checks the configuration version the person saw. Regressions: `tests/security-invariants-project-mcp-management.test.ts`, `tests/agent-host-actions.test.ts`.
