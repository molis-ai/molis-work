# Integrations: Connecting External Services

All integration plugins (official built-in and externally installed) share one uniform contract: declare connection services, optional sources, and auth methods in the Manifest, run in the single ExtensionHost by unique `plugin_uuid` (zero runtime signing, zero official runtime privilege split), and let the platform render service cards (`card`) and setup UI from those declarations. Feed consumes emitted items; account settings mount on `workbench.settings`, while source schedules and manual pulls stay inside Feed (never in `feed.capture`).

## Plugin Shape

Use `definePollingIntegrationPlugin`:

```ts
export function createGithubIntegrationPlugin(input: { providerFor(binding: IntegrationBinding): IntegrationProviderPort; now?: () => Date }) {
  return definePollingIntegrationPlugin({
    manifest: githubIntegrationManifest,
    createProvider(context, binding) {
      context.requireGrant("network:github.com");
      context.requireGrant("secret:github");
      return input.providerFor(binding);
    },
    now: input.now,
  });
}
```

The plugin starts once; each source binding calls `createProvider(context, binding)` (`{ source_id, connection_id, credential_ref, has_account, config }`, never raw secrets; installed packages receive `null` for `connection_id` / `credential_ref` and send authenticated requests via `control.account?.request(...)`). Optional `presentAccount(cursor, currentAccountLabel, binding)` updates displayed account labels/config after a sync without Host branching.

## Declaring `connection_services` & `integrations`

- `connection_services[]`: Service title, group, `auth_kind`, `auth.methods` (`token`, `oauth`, `mcp`, `cli`), capabilities, `setup_links`, `auth_help`, and optional `card` (`purpose`, `provider`, `preferred_method`, multi-field `credential`, `own_app`, `client_note`).
- `integrations[]`: `{ integration_id, service_id, kind: "source" | "document_import", document_source?, connection_methods?, title? }` referencing a `service_id` in the same Manifest.
- IDs are first-come-first-served (`plugin.integration_declaration_conflict` on collision; platform built-in cards precede plugins). Declaring a service card never grants access to existing user connections (`services.connections` still requires explicit user binding).
- **Sharing an existing logged-in account across plugins**: Reusing a previously connected platform/built-in external account in another plugin requires the person to explicitly pick that account once in Settings (stating the target origin and read/write scope). Credentials are sent **strictly to the origin pinned when the connection was created** — never forwarded to arbitrary URLs or cross-origin redirects (`C-02`). Connections created for a package's own off-table `connection_services` remain pinned to that declaring installation (`S-104`) and are refused to other plugins.
- **Explicit Feed read permission for private-account items (`U-01`)**: Same-partition `scope_default` does **not** grant access to external private-account Feed items. Feed marks those read actions with `action.explicit_plugin_permissions: ["feed:read"]`; any calling plugin must declare `"feed:read"` in its Manifest `permissions` and hold an active grant (otherwise refused with `actions.plugin_permission`; see [capabilities.md](capabilities.md)).
- `IntegrationProviderPort` implements `health()` (fill `account: { login, account_id? }` only from authenticated API responses — never parse message strings, never return `status: "mock"`) and `sync({ cursor, mode: "normal" | "rebuild_cursor" }, control)`.

### Authenticated Source Reads (`control.account`)

```ts
async sync({ cursor }, control) {
  const response = await control!.account!.request({ url: "https://api.example-feed.com/items", method: "GET" });
  if (response.status !== 200) return { ok: false, mode: "live", failure: "http", message: "…" };
  const { origin, authenticated } = await control!.account!.describe();
}
```

- Sends `GET` / `HEAD` only (`plugin.connections_read_only`); Host attaches credentials without exposing tokens or allowing caller-supplied `Authorization`/`Cookie` headers.
- Allowed origins come exclusively from exact `https://host[:port]` entries declared in `connection_services[].origins` of the installing integration Manifest (confirmed once at install; cross-origin redirects strip credentials). Declare `connections:use` in Manifest (`connections.slots` may be omitted when accounts bind on sources).
- Call aborts immediately on cancel, disable, uninstall, account switch, or disconnect (`C-09`).

## Permissions

- `network:<host>`: Concrete external hosts (public RSS / YouTube channels need only `network:*`).
- `secret:<name>`: Non-exportable credential reference; never store exportable tokens in private storage.

## Declarative OAuth (`PluginOAuthMethodDeclaration`)

Define OAuth flows purely as data in `auth.methods` (`{ kind: "oauth", grant: "authorization_code" | "device", ... }`, `packages/contracts/src/platform/plugin-integrations.ts`, validated by `oauth-declarations.ts`, executed by one shared interpreter and `/api/settings/connectors/methods/oauth/callback` matching pending records by `state`, with Gmail/Notion registered aliases):

- **Endpoints**: Full `https://` URLs (or `{tenant}/path`); optional `issuer` enforces RFC 9207 `iss` on callback.
- **Options**: `scopes`, `pkce: "S256"`, `client_auth` (`basic` | `post` | `none` | `{ setting }`), `token_format` (`form` | `json`), `client_secret` (`required` | `optional`), fixed `parameters` (platform owns `client_id`, `redirect_uri`, `state`, `code_challenge*`, `response_type`), `quirks` (`refresh_redirect_uri`, `omit_token_params`, `expiry: "jwt_exp"`), `settings` (`use: "path" | "scope" | "client_auth" | "tenant"`).
- **Identity & placeholders**: Build `account_id` and `label` from `identity:/JSONPointer`, `context:key`, `literal:text` (save needed token-response fields via `keep`). Re-authorization must match the original `account_id`. Placeholders follow one shared grammar (`oauthPlaceholder` in `@molis-ai/molis-work-plugin-sdk/oauth`: `{client_id}`, `{service}`, `{tenant}`, `{gateway}`, `{account}`, `{context.<key>}`, `{setting.<key>}` — rejecting `/`, `\`, `..`, and platform headers `OAUTH_PLATFORM_HEADERS`).
- **Client credentials (`C-02`)**: Stay exclusively in Host/broker/keychain (`MOLIS_WORK_CONNECTOR_<SERVICE>_OAUTH_CLIENT_ID` / `_SECRET`); plugins never touch codes, verifiers, client secrets, or refresh tokens. Changing `apps/local-host/cloudflare/providers.ts` is a broker release requiring user sign-off.
- **Revocation (`C-09`)**: Disabling the declaring plugin, revoking grants, or mismatched endpoints refuses auth/refresh and marks the connection `reauth_required`. Account verification uses `connectors.account.read`.

## Declarative Remote MCP (`kind: "mcp"`)

Declare `{ kind: "mcp", endpoint, auth: "oauth" | "bearer" | "either" | "none", registration?: "manual", endpoint_pattern?, token_scheme?: "Sentry-Bearer" }` under `connection_services[].auth.methods`. Official and external plugins follow the exact same schema check (`plugin.declaration_invalid` on malformed fields).

- **Honor server tool annotations (never guess from names)**: External MCP tools pass through and honor the MCP server's own `readOnlyHint` and `destructiveHint` annotations — tools explicitly annotated read-only are usable directly by AI without interruption, while destructive or unannotated tools ask the person before invoking. **Never guess risk from tool names** (such as `get_*` or `delete_*`).
- **Permanent grants & instant revocation**: Connections bind to stable `plugin_uuid`, chosen URL, and auth mode, persisted as **permanent-by-default grants in `UnifiedPermissionService`** (surviving restarts, re-enabling, and reinstalls; `scope_default` within a partition; zero TTL). Disabling, disconnecting, or revoking (`C-09`) takes effect immediately via the Host's synchronous `assertCurrent` guard across waits, refreshes, tool calls, and result delivery (late bodies are never delivered).

## Official Catalog (`plugins/official-integrations/catalog`)

All official integrations (GitHub, Gmail, RSS, and catalog connectors) live in `plugins/official-integrations/catalog` (`src/plugin-uuids.ts`, `src/services/<id>/`, `providers/<id>/locales/`, `src/drivers.ts`).

## Usage Reporting & Anti-Patterns

- **Verbatim plugin refusal copy (`#117`)**: Host and MCP gateways forward a plugin's structured `ActionError` message verbatim without rewriting or replacing it.
- Never hard-code provider `if/else` in Feed, put account setup in `feed.capture`, declare hollow listener webhooks without real sync, or report `status: "mock"`.
- Modules referencing connected accounts declare read-only usage queries via `defineConnectorUsagesAction` (`molis.connector-usages.{input,output}.v1`) so `connectors.usages.read` discovers usages dynamically under caller authority.
