import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { pagesActions, pagesContentActions } from "@molis-ai/molis-work-plugin-pages";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";
import { queryProbe, registerRelay, relay } from "./fixtures/action-query.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";

test("AQD-05 actual MCP parent-only and partial grants refuse, full exact grants read Pages, and revocation survives a held call", { timeout: 90_000 }, async t => {
  // The probe runs in the project's partition (batch 109-3), granted exactly its private storage and reading Pages.
  const probe = queryProbe("querymcp", "project"), s = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [probe.definition] } } });
  const project = await s.createProject("Query MCP", [builtinPluginUuid("pages")]);
  await startProjectPlugins(s.host, project.reference);
  await (await partitionInstallation(s.host, project, probe.id)).regrant(["storage:private", "pages:read"]);
  const page = await s.host.actionClient(project.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["pages:write"] }, pagesActions.create,
    { title: "MCP material", markdown: "Exact delegated content" }) as { document: { id: string } };
  const context = { runtime_id: "query-client", stable_work_context_id: "query-session", host_declares_stable: true }, clientId = "runtime:query-client";
  const withCatalog = s.host.configurePersonalPlanning(s.home, withMolisWorkProjectCatalog);
  await withCatalog({ homeDirectory: s.home }, catalog => catalog.bindRuntimeContext({ context, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID }));
  const sdk = new Client({ name: "query-client", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", fileURLToPath(new URL("../apps/desktop/launchers/mcp/server.ts", import.meta.url))], env: {
    ...Object.fromEntries(Object.entries(process.env).filter((row): row is [string, string] => row[1] !== undefined)),
    MOLIS_WORK_HOME: s.home, MOLIS_WORK_WEB_URL: s.origin, MOLIS_WORK_RUNTIME_ID: context.runtime_id,
    MOLIS_WORK_WORK_CONTEXT_ID: context.stable_work_context_id, MOLIS_WORK_WORK_CONTEXT_STABLE: "true",
  }, stderr: "pipe" });
  t.after(() => sdk.close());
  await sdk.connect(transport);
  await s.grant(clientId, project.project_id, [probe.action]);
  // User 12-06 「每个空间一个开关（推荐）」 (BLIND-14): turning on the space switch opens reads by default;
  // explicitly deny the nested read actions to test parent-only and partial-grant refusal.
  t.after(registerRelay(s.host, project));
  await s.revoke(clientId, project.project_id, [relay, pagesContentActions.read, pagesActions.get]);
  const call = () => sdk.callTool({ name: molisWorkActionToolName(probe.action), arguments: { item_id: page.document.id } });
  probe.target.current = relay;
  assert.equal((await call()).isError, true);
  await s.grant(clientId, project.project_id, [relay]);
  assert.equal((await call()).isError, true, "the one it goes through is still off");
  // Pages' own content reader goes through nothing else (decision 119 ⑦).
  probe.target.current = pagesContentActions.read;
  assert.equal((await call()).isError, true);
  await s.grant(clientId, project.project_id, [pagesContentActions.read]);
  assert.match(JSON.stringify(await call()), /Exact delegated content/);
  probe.contexts.at(-1)!.services!.storage!.delete("delivered");
  probe.target.current = relay;
  await s.grant(clientId, project.project_id, [pagesActions.get]);
  const result = await call(); assert.notEqual(result.isError, true, JSON.stringify(result)); assert.match(JSON.stringify(result), /Exact delegated content/);
  assert.equal(probe.seen.at(-1)!.audience, "mcp"); assert.equal(probe.seen.at(-1)!.actor_id, clientId);
  probe.contexts.at(-1)!.services!.storage!.delete("delivered");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const target = { ...pagesContentActions.read, capability_id: "query.target" };
  s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "held-query", title: "Held query", kind: "system", project_id: project.project_id },
    definitions: [target], handlers: [{ ...target, handle: async () => { entered.resolve(); await release.promise; return { title: "Held", body: "Late query result" }; } }] });
  probe.target.current = target;
  await s.grant(clientId, project.project_id, [target]);
  const pending = call();
  try { await Promise.race([entered.promise, pending.then(() => { throw new Error("Missed MCP wait"); })]); await s.revoke(clientId, project.project_id, [target]); }
  finally { release.resolve(); }
  assert.equal((await pending).isError, true); assert.equal(probe.contexts.at(-1)!.services!.storage!.get("delivered"), null);
});
