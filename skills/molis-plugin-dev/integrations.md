# Integrations, OAuth & MCP

Layer: Contract. This chapter describes what a plugin declares for services, accounts and sources, and what the Host checks and refuses.

## Services and accounts

- Use `connection_services` for services you bring to the platform. A connection lets the service owner use that account in its declared service actions. The Home keeps one registration per service ID, including its translations. Uninstall cancels pending authorizations. Connected accounts keep the service registered until the last one disconnects. Only the original plugin can resume that registration.
- Use `connections.slots` with `connections:use` to request an account by `service_id`. The person chooses the account. Reference an existing service by ID without declaring it again. If you bring the service and use it through a slot, declare both.
- For a feed, reference the service's `service_id` from a `source` entry in `integrations` and declare actions in the same Manifest. Return `{ sources: { [integration_id]: pollingSource({ manifest, createProvider }) }, actions }` from `definePlugin`’s `start`. Capture the start context there if a provider needs it. See [the sample](../../examples/plugin-sample/index.mjs).
  - When the service takes reads by POST, declare each one in `read_posts: [{ url, body }]` next to `read_methods`. Give the exact address and a closed body schema. Write a `query` document as a `const` and put the changing values in `variables`. After the account may write, a source can send no other POST. In a checkout, see [Linear](../../plugins/official-integrations/catalog/src/services/linear/spec.ts).
  - A provider whose `sync` stops at a batch limit returns `more: true` with the cursor after that batch. Feed commits the batch and calls `sync` again from that cursor in the same run, until `more` is absent or the cursor no longer moves.
- Supply a matching `web_search[integration_id].search` for each declared web search. Declare `source_presentations` and supply `presentSource` together. Extra source and search keys fail startup.
- On a `connection_services` entry, `category` describes whose work arrives (`organization` or `personal`, with `personal` implied when omitted). The separate `categories` list matches skills to services.
- Use the optional `ui_kind` for connection-card presentation. It follows the same identifier syntax as `service_id`. The catalog uses `models` for model connections and `mcp` for MCP endpoint connections. Consumers can use an ordinary card for omitted or unfamiliar kinds. Connection methods and permissions come from their own declarations.
- Set `mark: { svg_path: "assets/brand.svg" }` on the service. Ship that file with the plugin. The packaged icon reader sanitizes it for an isolated image. Omit it for the standard placeholder.
- An OAuth authorization-code method with a registered return path can declare `callback: { path: "/api/settings/connectors/example-feed/oauth/callback" }`. Substitute your own service ID. An installed package cannot claim another path or a project prefix. Add `host: "localhost"` only when the provider requires that hostname. The Host checks the exact return URI saved for the attempt.
- For a desktop app use `{ kind: "mcp", loopback: "http://127.0.0.1:3827/mcp" }`. It must be a fixed local HTTP address without credentials, query or fragment. A method with both `loopback` and a remote endpoint defaults to the desktop app unless HTTPS is requested.
- A local program uses `{ kind: "mcp", endpoint, stdio: { package, entry, args, environment } }`. Templates interpolate `{client_id}`, `{client_secret}`, `{origin}` and `{access_token}`. A value can select `{ with_token, without_token }`. Without a token the Host omits variables that reference it. Installed plugins can only reuse a complete [Host-pinned launch](../../plugins/official-integrations/catalog/src/mcp-methods.ts), including the destination. The install sheet lists the program separately for consent. The Host never fetches a package.
- Declare a capability in `integrations` with its `service_id` and `kind`. A `source` or `web_search` may reference a service another plugin registered. Only one web search provider may register per service. The person chooses the account again if the provider changes. A `document_import` uses a service declared in the same Manifest and names its `document_source` and supported `connection_methods`. Read these declarations from the Home's registry.
- Implement each reader under its declared `integration_id` in the worker. Import `DocumentReader`, `RecentMailReader`, `SiteReader`, `WebSearchReader` and `WebSearchReaderResult` from [`@molis-ai/molis-work-contracts/platform/plugin-readers`](../../packages/contracts/src/platform/plugin-readers.ts). Missing and extra implementations fail startup. See [the probe](../../examples/probe-plugin/src/service.ts).
  - For `document_import`, declare `connections:use`. Return `documents[id].read({ url }, control)` producing `{ title, content, format, warnings, source_id, source_url }`. Report credential rejection with `ActionError` details `{ credential_refused: true }` so the Host can refresh OAuth once and repeat the read.
  - For `recent_mail`, declare your own service and `connections:use`. Return `recent_mail[id].read({ days }, control)` producing files with a path and either text or a reason. Use the service’s `title` and `card.provider` for the labels. Both readers call `control.account.request` for the selected account. Mail can obtain the label from `(await control.account.describe()).display_name`.
  - For `site_reader`, omit `service_id` and declare `materials:fetch` and `hosts` such as `["example.com", "*.example.com"]`. Wildcards cover subdomains only. Overlapping claims fail installation. Return `site_readers[id].read(source, response, ports)` producing material or `null` for an ordinary article. Use `ports.fetch` for follow-ups. Declare `materials:read` for `ports.extract({ file_name, blob: blobFromBytes(response.data) })`. Follow-ups retain the public address, domain and size checks. No private paste authorization crosses the boundary. Host refusals end the read even if caught.
- To check a pasted key, declare `account_reader: {}` and `connections:use`. Return `accounts[service_id].identity(control)` for your own service. Use `control.account.request` and return an `AccountIdentity`. OAuth uses its declared identity request. Only an identity-only service needs `account_reader.origin`. Keep the handle inside that call. An unsaved key and a saved account have separate handles. The Host attaches credentials and checks the approved origins and form on each use.
- In a composite `card.credential`, give each field its role (`site`, `username`, the extra API header or the final `secret`). The Host performs the declared `exchange` and keeps its result private. Settings and the assistant preview your own service’s first source page with a null cursor.
- Command-line sign-in follows the stdio MCP launch rule. The entire `cli` method must exactly match a declaration shipped with this build. The Host rejects a mismatch at Manifest load. Installed plugins can use keys, OAuth or remote MCP. The installation sheet lists commands, environment pairs, login variable names, the PowerShell module, API origin and paths, and account read methods. Proxy and certificate overrides are forbidden. Only the Host reads login and identity output. It extracts bounded public fields using declared JSON pointers or labelled lines. The API bridge and preview return service data after checking for echoed credentials. See [account checks](../../docs/platform/PLUGIN-DEVELOPMENT.md#account-checks-and-preview).
- **Credentials (`C-02`)**: Installed code receives neither credentials nor their references. Declare `connections:use` for account access and use the call’s `control.account`. The Host checks the person’s choice for each consumer and sends credentials only to confirmed destinations, including on redirects. Changes to request or account origins, tenant, credential format, refresh policy, OAuth or MCP endpoints pause the account. The person can review and confirm the addresses on the account card in Settings without signing in again. This also applies to accounts with no recorded confirmation.
- **Host network forwarder (`C-04`)**: Plugins granted `local:network` cannot open direct sockets (blocked by macOS Seatbelt / Linux `bwrap --unshare-net`). All outbound HTTP/HTTPS exits through the Host network forwarder with a per-worker credential that blocks private, loopback, intranet, and cloud-metadata targets and prevents DNS rebinding.
- **MCP annotations**: Honor server-declared `readOnlyHint` and `destructiveHint` directly — never guess side effects from tool names.
- **Shared accounts & Feed privacy**: Reuse existing matching connections without silently switching accounts. Same-partition `scope_default` does **not** grant access to external private-account Feed items: Feed marks those read actions with `action.explicit_plugin_permissions: ["feed:read"]`, so calling plugins must declare `"feed:read"` in their Manifest `permissions` and hold an active grant (otherwise refused with `actions.plugin_permission`).

## Sources without an account

Declare your own service with `auth_kind: "none"` and `auth: { methods: [] }`. Reference it from a `source` integration. A source that only reads local results needs no `setup`. For Host HTTPS requests and Git reads, declare `setup` and list the origins of fixed destinations on the service. For example, [the probe](../../examples/probe-plugin/src/service.ts) accepts a typed URL and offers a ready-made list.

```ts
setup: {
  fields: [{ key: "address", label: { key: "probe.address" }, editable: true }],
  presets: [{ id: "notes", label: { key: "probe.public" }, values: { address: "https://probe.example.org/notes" } }],
  target: { transport: "https", url_field: "address" },
}
```

Use `pollingSource({ manifest, normalize, createProvider })`. The optional `normalize(values)` derives canonical field values. Feed keeps the typed input separately. A field can supply a `default` for the form and a safe `pattern` for the normalized value. To refuse an input, throw your own coded error with a key of your dictionary, and the person reads that sentence. A fixed `url_template` can place `{field}` in a path segment or query value. The Host encodes each value and checks the service's confirmed origins. A normalizer cannot change a typed destination.

A `url_field` says only that a person types the address. When the source reads any RSS or Atom feed from its address, add `reads_feeds: true` to that target and declare no other field. Feed adds a feed that is known only by its address, such as one the assistant found, through a source with this mark and never through one without it. The probe reads notes, so it has no mark.

Request `sources:pull_public_feed` and call `control.request({ etag, last_modified })` once during sync. Omit validators on the first request. Parse `body` in the worker and return `items` plus a cursor. A 304 is a successful empty pull. To keep a body, include `material: { text, content_type, provenance, published_at? }` and supply the item's title, summary and URL. Give `published_at` (ISO 8601) whenever the source states it: the time of the item itself is the time of the pull, so without it whoever reads the item is told no publication date. The Host holds each evidence reference before writing. Use `limits.source_pull` for `max_items`, `max_bytes` and `deadline_ms`.

For a repository use `target: { transport: "git", origin: "https://example.org", repository_field: "repository" }` with `sources:read_repository`. Explain that files in the repository the person enters may include private files accessible to Git on this computer. Call `const { revision, readText } = await control.snapshot()`. Read regular files by relative path at that revision. The Host fixes the remote, branch and executable and keeps credentials. Validate the publication format and hashes in the worker.

When an account's items carry files, list them on the item as `attachments: [{ attachment_id, name, media_type, byte_length }]` with ids that stay the same on every pull, and implement `attachment({ item_id, attachment_id }, control)` on the provider. It says where one file is and downloads nothing. The consumer calls `services.sourcePull.connector.saveAttachment({ slot_id, integration_id, record_key, item_id, attachment_id, file })`; the Host writes the bytes into the consumer's `owner_files` as they arrive, with no size limit. Build `file` from ids, never from the sender's name for it, and read the text only when someone asks about the file. Turn HTML into text with `htmlText` from `@molis-ai/molis-work-plugin-sdk/html-text`, never with a regular expression, and plain text into Markdown with `plainMarkdown` from the same entry. Answer `{ refused: "needs_auth" }` when the service refuses the account. Read a large account in batches (`more: true` with the cursor to go on from).

A consumer uses `services.sourcePull.connector.catalog()`, `configure` and `pull`. Pulling needs `sources:pull_connector` and the matching transport permission. An account source requires a bound slot and `connections:use`. An anonymous source receives no account handle.

The caller sets the budgets. Request fields override the caller's Manifest defaults in `limits.source_pull` (`max_items`, `max_bytes`, `deadline_ms`, all positive integers). A value set in neither place is no limit of the platform's: the Host applies only the provider's declared ceilings and the platform's safety floors (`C-01`..`C-12`) and hard limits. A provider that omits items reports `partial`. Keep usable materials when `requirement_met` is true.

## Service actions

Use [serviceAction](../../docs/platform/PLUGIN-DEVELOPMENT.md#writing-actions-for-a-service) for the plugin's own service. Add `definition` to Manifest actions and return `handler` on start. A person-only action sets `action.owner_only` to `true` in its Manifest metadata.

This minimal [Probe](../../examples/probe-plugin) package registers one service and one action. The navigator opens a stage showing the plugin name. Reading notes is a separate action. Use the [installed CLI](authoring.md#start-with-the-installed-cli) and put these three files in a new `probe` directory. Replace the UUID, service ID and origin for your own plugin. The example address serves no data.

`serviceAction` turns this read into a query, sets `scheduling: "concurrent"` and the action's `connections:use` permission, and adds an optional `account` selector to the input schema. Declare `connections:use` in the Manifest too. Keep the selector out of your own `input`. The Host uses it to choose the account and gives the handler a `request` function bound to that account.

Mark a read that looks things up by its caller's words with `finds: true`, and name what the service works on in `connection_services[].card.does` (`things`, `writes`, `watches`): the connections page composes its one line from these. Give an input field the platform has no common name for a `title_text` of your own dictionary, so the confirmation card names it in the person's language.

`index.mjs`

```js
import { definePlugin, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";

const note = objectSchema({ title: { type: "string" } });
const readNotes = serviceAction("probe.account.read", {
  title: "Read notes", description: "Read the first two notes in the selected account.",
  title_text: { key: "probe.read" }, description_text: { key: "probe.service" },
  account: { service_id: "probe", methods: ["token"] }, effect: "read",
  input: objectSchema({}), output: objectSchema({ first: note, second: note }),
}, async (_, { request }) => {
  const first = await request("/first", { response: note });
  const second = await request("/second", { response: note });
  return { first: first.data, second: second.data };
});

const plugin_uuid = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";
const pageId = plugin_uuid + ".notes";
const manifest = {
  plugin_uuid, name: "Probe", name_text: { key: "probe.name" },
  publisher: { publisher_id: "example" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [{ permission: "connections:use", reason: "Read notes", reason_text: { key: "probe.read" } }],
  connection_services: [{
    service_id: "probe", title: { key: "probe.name" }, group_id: "work", summary: { key: "probe.service" },
    auth_kind: "token", auth: { methods: [{ kind: "token", label: { key: "probe.token" } }] },
    capabilities: [{ label: { key: "probe.service" }, fulfillment: "live" }], origins: ["https://probe.example.org"],
  }],
  artifacts: { produces: [], consumes: [] },
  actions: [readNotes.definition],
  ui: {
    contributions: [pageId],
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "probe" },
    views: [
      { view_id: "directory", slot: "navigator", contribution_id: pageId, title: "Probe", icon: "book" },
      { view_id: "notes", slot: "stage", contribution_id: pageId, title: "Probe" },
    ],
  },
};
const page = {
  descriptor: { contribution_id: pageId, kind: "primary-page", label: "Probe", slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] },
};
export default definePlugin({
  manifest,
  async start() { return { actions: [readNotes.handler], views: [page] }; },
});
```

`client.mjs`

```js
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

export default function showNotes(host) {
  host.root.textContent = t.text("probe.name");
}
```

`prepare.mjs`

```js
import { mkdirSync, writeFileSync } from "node:fs";
import plugin from "./index.mjs";

writeFileSync("manifest.json", JSON.stringify(plugin.manifest));
mkdirSync("locales", { recursive: true });
for (const [locale, read, service, token] of [
  ["zh", "读取笔记", "读取所选账号的前两条笔记", "令牌"],
  ["en", "Read notes", "Read the first two notes in the selected account", "Token"],
  ["ja", "ノートを読む", "選択したアカウントの最初の2件のノートを読む", "トークン"],
]) {
  const messages = { "probe.name": "Probe", "probe.read": read, "probe.service": service, "probe.token": token };
  writeFileSync("locales/" + locale + ".json", JSON.stringify({
    format_version: 1, owner: plugin.manifest.plugin_uuid, locale, messages,
  }));
}
```

In the `probe` directory, set `archive` to the absolute path of the matching product archive. This example uses `.mjs` files and needs no `package.json`. Run `node prepare.mjs` to write `manifest.json` and the three dictionaries. Repeat that step after editing the declarations and choose a fresh output filename when repacking.

```bash
archive="/absolute/path/to/molis-work.tgz"
tar -xzf "$archive" --strip-components=1 \
  package/node_modules/@molis-ai/molis-work-contracts \
  package/node_modules/@molis-ai/molis-work-plugin-sdk
node prepare.mjs
molis-work plugin dev .
molis-work plugin pack . ../probe.json
```

Look for `surface: "workbench"` in `pages`. Probe has no polling source, so a successful `dev` run tells you it started and registered the page. It does not call `probe.account.read` or render the page.

To see the page, point `MOLIS_WORK_HOME` at an isolated Home with its resident Host running. After reviewing the requested permissions, run `molis-work plugin install ../probe.json personal` from `probe`. Open Probe in the personal space. The page shows “Probe” without connecting an account.

The `personal` argument selects one partition. For an installation that activates in every project by default, declare `runtime: { scope: "home" }` at the top level of the Manifest. Each partition runs its own instance and can switch it off independently. Home scope requires the extension process, so test it by packing and installing in an isolated Home. The in-process `dev` command refuses it. Installation alone grants no access to a specific account.

To connect the page to a real service, use an HTTPS origin you control and connect a test account through the Host. Once that account is available to the plugin, an async page handler can call `const { first, second } = await host.invokeAction({ capability_id: "probe.account.read" }, {})`. To use a specific account, pass `{ account }` with the selected opaque ID in place of `{}`. Each endpoint must return a JSON object with a string `title`. Display `first.title` and `second.title` using `textContent` while `host.scope.alive` is true. Never put a token in the page or the action input.

- Listing accounts with `connectors.accounts.list` requires both `connectors:records:read` and `connections:use`. An authorized caller passes `{ service_id: "probe", methods: ["token"] }` and displays the returned labels. The minimal example requests only `connections:use`. Only pass back the opaque `account` chosen by the person; without it, the account bound to the calling plugin is used. Lookup and reads follow `connectors.records.read` visibility. A plugin needs action permission and either a matching binding or personal-space access. On `service.account_choice` show `details.accounts` with each option's `missing_scopes` when present.
- The Host removes the selector. Use relative paths and a response schema. For a POST read declare `account.post` with a path template, `parameters` and either a constant GraphQL query or a `fixed` JSON object. Pass only named parameters to `request`. A JSON search parameter named `query` must match a required string or object input. A declared `cursor_path` takes only the current cursor. In a checkout, see [Linear](../../plugins/official-integrations/catalog/src/services/linear/actions.ts).
- An Agent needs one approval per JSON POST if the account has any `additional_scopes` grant or the service reports no scope information for a pasted token. Supply the same-named inputs in `parameters` order. Declare the cursor position as `cursor_parameter`, for example `pagination.starting_after`. The Host compares the request with the exact bytes shown for review. GET and fixed GraphQL reads do not ask.
- If `read-capability` or a fixed action tool returns `service.review_required`, nothing has been sent. The Agent calls `change-capability` with the same `provider_id`, `capability_id` and `input`. The person reviews the account, full URL, declared headers and body for one request.
- Pass the path template unchanged for both `post` and `send`. Only `send.path` accepts a query string, with fixed parameter names. Each placeholder fills one whole path segment or query value from a required string or integer input. The Host encodes each value separately and shows the complete URL for review. In a checkout, see [Vercel](../../plugins/official-integrations/catalog/src/services/vercel/actions.ts). Use `origin` on either declaration to select an exact service request origin. Only GET and HEAD actions follow redirects within confirmed origins. A change of origin strips credentials.
- Declare fixed protocol headers in `account.headers`. Keep credentials and transport headers with the Host. Use `account.response` for text, a material name or an empty answer. For `response_header` read `header`. For a Link parameter or a cursor header seal `nextCursor` using `cursor.next`. Build the next path using `cursor.read()`. Never follow a provider URL.
- Declare optional grants in `additional_scopes` with `scope_upgrade` set to `incremental` or `reconnect`. Require the exact grants on the action. When the token answer lists grants somewhere other than `scope`, set `granted_scopes` on the OAuth method to its JSON Pointer. A write can declare `scopes: []` only on a service with no scopes. Use `origins` and `card.credential.exchange` for app credentials. The Host exchanges and holds the temporary token.
- For `external_send` declare the method and path. Send the remaining fields unchanged as JSON. For `send.upload` declare the file field and content type. Supply a reference to the selected file and omit the body. Each Agent send requires approval of the account, resolved destination and content or file.
- List JSON argument headers in the service’s `parameter_headers` before using `post.json_header` or `send.upload.json_header`. The review shows these and static headers next to the destination. Routing, encoding, method override and credential headers are reserved.
- For multipart uploads declare `send.upload.metadata_part`. Use a part name for form-data or `{ filename: "name" }` for multipart/related with the selected file’s name. The Host sends metadata first and original bytes second.
- Set `card.credential.exchange.expires_in` to the response field reporting the token lifetime in seconds. The Host keeps the temporary token in memory for that connection only. Name the field and codes that say the token has ended in `exchange.expired`, so the Host drops it early. A read is then asked once more. A send is never repeated.
- For `send.encoding: "rfc5322"` supply `to`, optional `cc`, `subject` and `text`. For a reply include the original Message-ID as `in_reply_to` and the service thread identifier. Omit headers and body from the request. The Host builds the plain-text message from the reviewed fields. See [Gmail](../../plugins/official-integrations/catalog/src/services/gmail/actions.ts).
- When the service reads a text field as markup, declare `send.escape: { field, prefix, characters, before_word? }`. The Host escapes only what it sends. The review keeps the person’s exact text. See [LinkedIn](../../plugins/official-integrations/catalog/src/services/linkedin/actions.ts).
- Map only codes guaranteeing no delivery in `send.definite_failures`. Call `refuse(code)` for a negative receipt. Other failures after dispatch mean `actions.outcome_unknown`. Never replay a send after authorization, a timeout or an unknown outcome.

<!-- end-public-skill -->

## In this repository

- In the official integrations catalog package, export a service's actions and optional scope declarations from `src/services/<service_id>/actions.ts`. The build discovers that file.
