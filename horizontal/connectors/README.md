# Service connections

The person's connections to outside services: the accounts, how a sign-in starts, waits and ends, the tokens and their refresh, the requests an account makes, MCP servers and the tools they bring, and what a plugin's Manifest declares of a service. The package is `@molis-ai/molis-work-service-connectors`. What a person and a plugin see of it is in [Service connections](../../docs/horizontal/connector-host.md).

## Integration and boundaries

The Host hands itself over once, when its entry loads (`provideConnectorHost` in `apps/local-host/src/connector-host.ts`, `ConnectorHost` in `src/connector-host.ts`): the registry of running plugins, what the release carries (its Manifests, its version, its sign-in broker), the text context, the onboarding a sign-in was started from, revoked permissions, the observation layer, what the person is told when a connection needs them, and who hears that a connection changed. Until then `connectorHost()` throws. What a single call works on is given to that call: the project's saved files (`SavedFiles`), where MCP tools are registered (`McpDirectoryHost`), the timers (`ConnectorTimers`). The package imports nothing of the Host.

**Declarations** (`integration-declarations.ts`, `service-records.ts`). What Manifests declare of services and integrations, who declared an id first, and the Home's lasting record of each service. The registry that starts plugins and answers for their running instances stays in the Host (`apps/local-host/src/integration-registry.ts`) and implements `ConnectorIntegrations`.

**Accounts** (`store.ts`, `store-connections.ts`, `store-lifecycle.ts`, `access*.ts`, `actions*.ts`, `action-account.ts`, `directory.ts`). The connection records, their bindings to plugin slots and projects, the checks around a request sent with an account, and the actions on them. A file a delivery carries is read by the Host for this caller (`SavedFiles`, `apps/local-host/src/saved-files.ts`).

**Sign-in** (`oauth*.ts`, `cli.ts`). OAuth in the browser and by device code, refresh, and sign-in through a service's own command-line tool.

**MCP** (`mcp-*.ts`, `stdio-mcp-launch.ts`, `outbound-mcp*.ts`, `agent-connector-ports.ts`). Remote and local servers, one session pool, and their tools registered as actions of the Home or of a project. The protocol itself is spoken by the machine's one MCP client, which the Host hands over (`ConnectorHost.mcp`, `packages/contracts/src/services/mcp-client.ts`, on Prologue in `horizontal/agent-host/src/adapters/mcp-client.ts`); addresses, sign-in, permissions and who shares a session stay here. Of the official SDK only its sign-in helpers and result schemas are used.

What stays with the Host: the HTTP routes and settings pages, the models' keys and the web search actions that work through a connection (`connector-actions.ts` offers them beside the connections' own), and the onboarding that waits for a mailbox (`onboarding-sign-in.ts`).

## Development requirements

- Owns: the tables `connector_*` and `outbound_mcp_state` of a Home, `web_search_*` (the chosen search source and its last use); connection records and bindings (`withConnectorConnections`, `ConnectorConnectionStore`); sign-in and refresh (`startApiOAuth`, `completeApiOAuth`, `resolveApiConnection`); requests with an account (`withAccount`, `accountSources`, `createPluginConnectionsPort`); MCP sessions and tools (`createConnectorMcpDirectory`, `createExternalMcpDirectory`); declarations (`IntegrationDeclarations`, `HomeServices`); the port to the Host (`ConnectorHost`, `ConnectorIntegrations`); whether an MCP server is switched on, for the permission service (`mcpServerEnabled`).
- Does not own: running plugins and their instances, permissions, the release's packages, pages and their words, projects and saved files (`apps/local-host`); a service's own protocol, which its integration plugin brings; the secret store (`packages/storage`).
- Public entry: `@molis-ai/molis-work-service-connectors` (`src/index.ts`) and, for tests that check one declaration, record, sign-in step or session, `@molis-ai/molis-work-service-connectors/testing` (`src/testing.ts`), both exported through `dist`; contract `@molis-ai/molis-work-contracts/services/connector-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-kernel`, `@molis-ai/molis-work-plugin-runtime`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-service-agent-host`, `@molis-ai/molis-work-service-materials`, `@molis-ai/molis-work-service-observation`, `@molis-ai/molis-work-service-permissions`, `@molis-ai/molis-work-service-runtime-host`, `@molis-ai/molis-work-service-search`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-ui-host`; `@modelcontextprotocol/sdk`, and `@larksuiteoapi/lark-mcp`, the one local MCP server a shipped declaration starts. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - A credential never leaves the package in plain text except to the service it belongs to; a plugin gets a call-scoped handle (S-12, S-connector-account-handle).
  - A plugin sends only to origins its service declares, with the account the person bound to it (S-57, S-69, S-71, S-95).
  - A sign-in that ended, was replaced or belongs to a withdrawn declaration saves nothing (S-101, S-106).
  - Refresh runs only here, once per account at a time; a refused refresh asks the person to sign in again (S-70).
  - An MCP session belongs to one identity, and ends when its connection, declaration or permission changes (S-mcp-session-pool).
  - A command-line sign-in or a local MCP server starts only as the release declares it (S-36).
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/connector-connections.test.ts tests/connector-api-oauth.test.ts tests/connector-mcp.test.ts tests/external-mcp-actions.test.ts tests/declared-connection-services.test.ts`, and when a request, a sign-in or a switch changes `tests/security-invariants-connection-refresh.test.ts tests/security-invariants-connection-switch.test.ts tests/action-service-transport.test.ts`.
- Related handbooks: [Service connections](../../docs/horizontal/connector-host.md), [Runtime Host](../../docs/horizontal/runtime-host.md) (the environment of a child process), [Plugin development](../../docs/platform/PLUGIN-DEVELOPMENT.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
