# Integrations, OAuth & MCP

## Services and accounts

- Use `connection_services` for services you bring to the platform. A connection lets the service owner use that account in its declared service actions. The Home keeps one registration per service ID, including its translations. Uninstall cancels pending authorizations. Connected accounts keep the service registered until the last one disconnects. Only the original plugin can resume that registration.
- Use `connections.slots` with `connections:use` to request an account by `service_id`. The person chooses the account. Reference an existing service by ID without declaring it again. If you bring the service and use it through a slot, declare both.
- For a feed, reference the service's `service_id` from a `source` entry in `integrations` and declare actions in the same Manifest. Return `{ sources: { [integration_id]: pollingSource({ manifest, createProvider }) }, actions }` from `definePlugin`’s `start`. Capture the start context there if a provider needs it. See [the sample](../../examples/plugin-sample/index.mjs).
- Supply a matching `web_search[integration_id].search` for each declared web search. Declare `source_presentations` and supply `presentSource` together. Extra source and search keys fail startup.
- On a `connection_services` entry, `category` describes whose work arrives (`organization` or `personal`, with `personal` implied when omitted). The separate `categories` list matches skills to services.
- Use the optional `ui_kind` for connection-card presentation. It follows the same identifier syntax as `service_id`. The catalog uses `models` for model connections and `mcp` for MCP endpoint connections. Consumers can use an ordinary card for omitted or unfamiliar kinds. Connection methods and permissions come from their own declarations.
- Set `mark: { svg_path: "assets/brand.svg" }` on the service. Ship that file with the plugin. The packaged icon reader sanitizes it for an isolated image. Omit it for the standard placeholder.
- An OAuth authorization-code method with a registered return path can declare `callback: { path: "/api/settings/connectors/example-feed/oauth/callback" }`. Substitute your own service ID. An installed package cannot claim another path or a project prefix. Add `host: "localhost"` only when the provider requires that hostname. The Host checks the exact return URI saved for the attempt.
- For a desktop app use `{ kind: "mcp", loopback: "http://127.0.0.1:3827/mcp" }`. It must be a fixed local HTTP address without credentials, query or fragment. A method with both `loopback` and a remote endpoint defaults to the desktop app unless HTTPS is requested.
- A local program uses `{ kind: "mcp", endpoint, stdio: { package, entry, args, environment } }`. Templates interpolate `{client_id}`, `{client_secret}`, `{origin}` and `{access_token}`. A value can select `{ with_token, without_token }`. Without a token the Host omits variables that reference it. Installed plugins can only reuse a complete [Host-pinned launch](../../plugins/official-integrations/catalog/src/mcp-methods.ts), including the destination. The install sheet lists the program separately for consent. The Host never fetches a package.
- Declare a capability in `integrations` with its `service_id` and `kind`. A `source` or `web_search` may reference a service another plugin registered. Only one web search provider may register per service. The person chooses the account again if the provider changes. A `document_import` uses a service declared in the same Manifest and names its `document_source` and supported `connection_methods`. Read these declarations from the Home's registry.
- To check a pasted key, declare `account_reader: {}` and `connections:use`. Return `accounts[service_id].identity(control)` for your own service. Use `control.account.request` and return an `AccountIdentity`. OAuth uses its declared identity request. Only an identity-only service needs `account_reader.origin`. Keep the handle inside that call. An unsaved key and a saved account have separate handles. The Host attaches credentials and checks the approved origins and form on each use.
- In a composite `card.credential`, give each field its role (`site`, `username`, the extra API header or the final `secret`). The Host performs the declared `exchange` and keeps its result private. Settings and the assistant preview your own service’s first source page with a null cursor.
- A `cli` method declares its program, fixed `login`, `version` and `identity` arguments, environment and install link. Declare a real `read` command where available. Installation shows the program. Implement `accounts[id].cli(output, followUp?)` to return `{ label, stable }`, `{ refused: true }` or a single declared `{ follow_up: name }`. The Host runs commands and checks stable identity around reads. See [account checks](../../docs/platform/PLUGIN-DEVELOPMENT.md#账号检查和预览) for the form and read-only API bridge.
- **Credentials (`C-02`)**: Installed code receives neither credentials nor their references. Declare `connections:use` for account access and use the call’s `control.account`. The Host checks the person’s choice for each consumer and sends credentials only to confirmed destinations, including on redirects. Changes to request or account origins, tenant, credential format, refresh policy, OAuth or MCP endpoints pause the account. The person can review and confirm the addresses on the account card in Settings without signing in again. This also applies to accounts with no recorded confirmation (`S-104`).
- **MCP annotations**: Honor server-declared `readOnlyHint` and `destructiveHint` directly — never guess side effects from tool names.
- **Shared accounts & Feed privacy (`U-01`)**: Reuse existing matching connections without silently switching accounts. Same-partition `scope_default` does **not** grant access to external private-account Feed items: Feed marks those read actions with `action.explicit_plugin_permissions: ["feed:read"]`, so calling plugins must declare `"feed:read"` in their Manifest `permissions` and hold an active grant (otherwise refused with `actions.plugin_permission`).

## Sources without an account

Declare your own service with `auth_kind: "none"`, `auth: { methods: [] }` and the HTTPS origins used by fixed destinations. Reference it from a `source` integration. For example, [the probe](../../examples/probe-plugin/src/service.ts) accepts a typed URL and offers a ready-made list.

```ts
setup: {
  fields: [{ key: "address", label: { key: "probe.address" }, editable: true }],
  presets: [{ id: "notes", label: { key: "probe.public" }, values: { address: "https://probe.example.org/notes" } }],
  target: { transport: "https", url_field: "address" },
}
```

Use `pollingSource({ manifest, normalize, createProvider })`. The optional `normalize(values)` derives canonical field values. Feed keeps the typed input separately. A field can supply a `default` for the form and a safe `pattern` for the normalized value. A fixed `url_template` can place `{field}` in a path segment or query value. The Host encodes each value and checks the service's confirmed origins. A normalizer cannot change a typed destination.

Request `sources:pull_public_feed` and call `control.request({ etag, last_modified })` once during sync. Omit validators on the first request. Parse `body` in the worker and return `items` plus a cursor. A 304 is a successful empty pull. To keep a body, include `material: { text, content_type, provenance }` and supply the item's title, summary and URL. The Host holds each evidence reference before writing. Use `limits.source_pull` for `max_items`, `max_bytes` and `deadline_ms`.

For a repository use `target: { transport: "git", origin: "https://example.org", repository_field: "repository" }` with `sources:read_repository`. Explain that files in the repository the person enters may include private files accessible to Git on this computer. Call `const { revision, readText } = await control.snapshot()`. Read regular files by relative path at that revision. The Host fixes the remote, branch and executable and keeps credentials. Validate the publication format and hashes in the worker.

A consumer uses `services.sourcePull.connector.catalog()`, `configure` and `pull`. Pulling needs `sources:pull_connector` and the matching transport permission. An account source requires a bound slot and `connections:use`. An anonymous source receives no account handle.

## Service actions

Use [serviceAction](../../docs/platform/PLUGIN-DEVELOPMENT.md#给服务写动作) for the plugin's own service. Declare `connections:use`, add `definition` to Manifest actions and return `handler` on start. Put `owner_only: true` in action metadata for a person-only operation. In the catalog, export the actions and optional scope declarations from `src/services/<service_id>/actions.ts`. The build discovers that file.

- Pass the service ID and supported methods to `connectors.accounts.list`. Show the returned labels. Only pass back an opaque `account` chosen by the person. Other plugins also need their own slot and action permission.
- The Host removes the selector. Use the call's `request` with a relative path and response schema. Return only the requested fields. Use a cursor from the provider to build the next relative path. Never follow a provider URL.
- Declare optional grants in `additional_scopes` with `scope_upgrade` set to `incremental` or `reconnect`. Require the exact grants on the action. For `external_send`, declare a fixed method and path and send the reviewed fields as JSON. Each Agent send requires approval. Never replay a send after authorization, a timeout or an unknown outcome.
