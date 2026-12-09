# Integrations, OAuth & Remote MCP

- Build external service connectors with `definePollingIntegrationPlugin` and declarative `connection_services` (types in `packages/contracts/src/platform/plugin-source-pull.ts` and `packages/plugin-sdk`).
- **Credentials (`C-02`)**: Secrets and tokens travel by `credential_ref` only — never pass raw secrets in plugin JS, action JSON, or command args. Credentials are sent strictly to the origin pinned when the connection was created (`S-104`).
- **MCP annotations**: Honor server-declared `readOnlyHint` and `destructiveHint` directly — never guess side effects from tool names.
- **Shared accounts & Feed privacy (`U-01`)**: Reuse existing matching connections without silently switching accounts. Same-partition `scope_default` does **not** grant access to external private-account Feed items: Feed marks those read actions with `action.explicit_plugin_permissions: ["feed:read"]`, so calling plugins must declare `"feed:read"` in their Manifest `permissions` and hold an active grant (otherwise refused with `actions.plugin_permission`).
