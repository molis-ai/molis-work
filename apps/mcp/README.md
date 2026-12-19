# MCP tool adapter

Gives the AI Runtime the Molis Work tools, their input schemas and response views. Use this package when you maintain tool names, parameters, context presentation or protocol errors.

Package name: `@molis-ai/molis-work-app-mcp`. An internal workspace package, used through the repository build and Host assembly.

## A typical call

The root apps/desktop/launchers/mcp/server.ts handles the process entry; the Host manages project connections and call identity. This package provides the MCP protocol (handleMcpMessage), the platform tool catalog (the connection tools and the tools of the trusted management entry), the dispatch of connection tools and management tools, and the adapter that turns every action in the action catalog into an MCP tool (`createActionMcpPorts`; the name `molis_work_v1_action_<action>` is given by `molisWorkActionToolName`, and in product code the prefix appears only there). The capabilities of Goals and of every plugin are exposed outward through action tools.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name or the subpaths declared in package.json; the links below help you locate the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/protocol.ts](src/protocol.ts) | handleMcpMessage: protocol handling |
| [src/tool-catalog.ts](src/tool-catalog.ts) | The platform tool catalog: the 7 connection tools (`RUNTIME_MCP_TOOLS`), and `platformMcpTools(declared)`, which adds the management tools declared by plugins and the platform's `review_request` and `review_decide` to the Host's `MCP_TOOLS`. `isPlatformMcpTool` recognizes only the platform's own tool names; the Host adds the ones that plugins declare |
| [src/management-tools.ts](src/management-tools.ts) | The wire of the management tools that plugins declare (`PluginManagementActionDeclaration.mcp_tool`): the transport carries its own project and database fields, while the description and the business fields come from the action's definition; the platform's two review tools |
| [src/tool-dispatch.ts](src/tool-dispatch.ts) | The wire adapter for management tools. It connects only to the management action port that the Host builds, or null. A declared tool finds its action by name and accepts only the business fields that action declares. `MANAGEMENT_REVIEW_TOOL_NAMES` lists the read/decide of the platform's `trustedReviewActions`. It names no plugin and imports no plugin contract |
| [src/launcher-validation.ts](src/launcher-validation.ts) | Launcher validation |

To see how it is assembled, read the existing caller [apps/local-host/src/mcp-server.ts](../local-host/src/mcp-server.ts).

## Integration and boundaries

Session identity comes from the Host context. Parameters the model submits must not be taken directly as identity. Tool schemas and response adaptation belong here. The Goal event facts and the completion effect belong to Goals. Trusted person decisions and project approval rules belong to the platform decision service (`horizontal/permissions`). Requirements and acceptance belong to the platform acceptance service (`modules/acceptance`), and the UI does not compute completion on its own. The outward capabilities of a plugin are the actions it declares; Local Host lists them in the catalog according to the grants, and they do not enter this package's static catalog. For how authors and the Host change this, see [Plugin development · the Molis Work MCP server](../../docs/platform/PLUGIN-DEVELOPMENT.md#the-molis-work-mcp-server).

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. For the other runtime dependencies see [package.json](package.json).

## Local development

Run these commands in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-app-mcp typecheck
pnpm --filter @molis-ai/molis-work-app-mcp build
```

Examples of existing behavior and regressions: [host-entry-consistency.test.ts](../../tests/host-entry-consistency.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/host-entry-consistency.test.ts
```

Read the inputs and assertions in the test to see how to integrate, and what the results and error branches look like.

## Development requirements

- Owns: MCP tool schemas, audience separation and capability adaptation.
- Does not own: business rules, or direct access to a Store.
- Public entry: `@molis-ai/molis-work-app-mcp` (`src/index.ts`, exported through `dist`, with no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: `@molis-ai/molis-work-contracts`. Direction: apps → composition root → public contracts ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - The Host writes the Runtime and Session identity; tool parameters cannot fill in the user, an approval or an identity themselves. The connection tools (bind, unbind, refuse a suggestion, create and bind, delete a project) also take no `actor_id`: the operator is the MCP client and Runtime session that the Host recorded (`ports.actorFor`). An identity field in the parameters is refused with `mcp.unexpected_field`, and nothing is written. Deleting a project goes to the Host's deletion service (`ports.deleteProject`); this package does not open the project catalog to delete.
  - The three management tools no longer each bind a Goals decision action. `initialize` → `goals.board.initialize` (S8: it accepts only `project_id` and `idempotency_key`, and no longer `title`). `review_request` / `review_decide` → the platform's `project.approvals.request.read` / `project.approvals.request.decide`, where the Host's protected decision service `decideProjectReview` reads or submits the original request. The Host-private management port reuses the command line's identity of the person, the management source, the action's own permission and the single authorization. This package has no Host client, no typed Goals descriptor and no second factory, and the Runtime gets only a null port.
  - The two review tools take no identity: the input schema has only the original action reference, the object waiting for review, the options, the operation key and a note (`TRUSTED_REVIEW_READ_SCHEMA` / `TRUSTED_REVIEW_COMMAND_SCHEMA`), and has no `actor_id`, `actor_kind` or `authority`. The Host injects the identity, project, install and source from the current management entry. `initialize` still picks its fields by hand and converts them to strings, and extra identity fields are ignored. The old `molis_work_v1_event_decide` / `molis_work_v1_goal_tree_decide` were removed; callers switch to the two tools above, as in the [batch 39 upgrade notice](../../docs/releases/CHANGELOG.md).
  - The Host still resolves the project path, and the parameter `database_path` takes precedence over `MOLIS_WORK_DATABASE`; there is no default path. The production management MCP first validates the wire and the identity/source, and after the same on-demand start service is ready it only forwards to the Home. It does not prepare folders in MCP, open the Catalog or a project database, or call a local management action; the resident Host checks project ownership again. The explicit embedded management entry keeps the original standalone database path and the empty pre-open. A refusal of the earlier identity, authority or an unknown field may leave no action row and no id. A call that really enters an action is settled only once, the id in the result or error finds that row, and a `_meta` id that the client brings is not read.
  - An action that can be called but is temporarily unavailable keeps its call entry and is hidden from `tools/list`. Calling it by its original name enters the same action service and keeps the reason, the code and the id that was actually recorded. Whether it can be called is asked only of the Unified Permission Service. For an external client in a space, the person must turn its switch on (`client:use`). Reads and ordinary changes pass on the space default, and outbound sends and deletions need the person's allow item by item (C-08); a single item that is turned off is a denial. It is not pinned by version, provider or permission set (batch 113 BLIND-14).
  - The only platform tools are the connection tools and the tools of the trusted management entry. All other capabilities are action tools; they do not enter this package's static catalog, and no `if` is written by name.
  - The production launcher goes through the resident service channel. When the Host is missing, it tries only the existing installed entry of the current Home. After the health signature is verified, it checks the call identity and cancellation again before forwarding, and never falls back to a local Host. When the entry is missing or start-up is otherwise unavailable, the static connection tools can still be discovered, and a real call returns the specific reason. An unknown outcome is not replayed.
  - Ordinary stdio requests are serial, and at most 32 are queued. While waiting, it still watches for cancellation of the matching request and for input EOF, and cancels the trusted AbortSignal of that request. EOF drops the requests not yet dispatched and ends the IO in flight, and does not end the resident Host. Neither tool parameters nor `_meta` can provide a cancellation signal or the right to stop the Host.
  - The Host's Runtime install verification runs only its own launcher child process. A stdin pipe failure or exit goes through the existing failure close-out, and after that close-out, stdout (including later messages in the same chunk) no longer sends requests. The pipe listener is kept until that child process closes. The whole verification takes at most 30 seconds, which covers the launcher handshake and the existing 20-second cold-start budget of the resident Host. On failure the existing install service restores the configuration and the existing receipt (batch 44 removed the `goal-advance` Skill distribution), and a later normal launcher can connect again.
  - When the explanation or recovery catalog cannot be read, it returns the real connection, sets that content to null and attaches an error field. It does not falsely report an empty project and does not rebind automatically.
The management tools of the production management audience (the platform `review_request` / `review_decide` and `initialize`) run through the same resident Host, and the real action keeps the operation number of this tool operation. The Host verifies that the target is a project registered in the current Home. The standalone database path of the explicit embedded management entry is unchanged. The Runtime audience keeps using the original action gateway. Neither treats an explicit refusal, a cancel, or an unknown outcome after sending as permission to send again.

- Run after a change: `node scripts/run-tests.mjs tests/mcp-protocol.test.ts tests/mcp-action-settings.test.ts tests/action-mcp.test.ts tests/mcp-goal-events.test.ts tests/mcp-connection-identity.test.ts tests/runtime-skill-flow.test.ts tests/management-door-identity.test.ts`; for install verification changes, run `node scripts/run-tests.mjs tests/runtime-integration.test.ts` as well.
- Extra tests for on-demand start or stdio lifecycle changes: `node scripts/run-tests.mjs tests/mcp-stdio-lifetime.test.ts tests/security-invariants-mcp-autostart.test.ts tests/mcp-resident-autostart.test.ts`; the last one uses the real install artifact and process with an isolated Home, and the security refusal files also enter `pnpm test:security`.
- Extra tests for management action port or wire adapter changes: `node scripts/run-tests.mjs tests/mcp-management-actions.test.ts tests/mcp.test.ts tests/mcp-goal-events-state.test.ts tests/proposal-entry-chain.test.ts`; in the same slice, keep S-17 and the public management refusal cases of `pnpm test:security` in step.
- Related handbooks: [docs/mcp.md](../../docs/mcp.md), [specs/action-architecture/spec.md](../../specs/action-architecture/spec.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration](../../docs/cli-and-development.md)
- [Architecture and index of the current implementation](../../docs/SSOT-MATRIX.md)


The status above tracks the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.

The attached content of the connection tools shares exact authorization with the public actions. After `context_resolve/bind/create_and_bind` accept a Catalog connection, they call the platform's `projects.guidance.read` with the same client, and the resume-summary actions (`defineResumeSummaryAction`) that each enabled plugin in the project declares, summarized in one section per plugin, with Goals no longer hardcoded. The production launcher uses the resident service channel and cannot fall back to a local typed Host read. When the explanation or recovery summary cannot be read, it still returns the real connection, sets that content to null and attaches `project_guidance_error` / `resume_error`. It does not falsely report an empty project and does not rebind automatically. If the client or the project changes while waiting, the old summary is refused.

`formatMcpToolError` turns errors into one JSON shape `{ error, code, details?, call_id? }`, and the standard actions, the context tools and the management tools share the SDK error body. details keeps the owner's data but cannot override code or forge an id; a call_id is given only for an operation that the Host really recorded. The old "error text plus a final JSON line" and the message field are retired; callers read the current fields.
