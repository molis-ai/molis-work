import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectorLocalActions, connectorManagementActions, connectorSetupIntentAction, holdConnectorAuthorizationsForSession, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";

const caller: ActionCallContext = { actor_id: "local-plan-person", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", "mcp:external", "connections:use"] };
function plan(home: string, secret = false) {
  writeFileSync(join(home, "tool.mjs"), (secret ? "if(process.env.SERVICE_KEY!=='fixture-page-only')process.exit(1);\n" : "") + MCP_FIXTURE);
  return { display_name: "My local tool", source: { kind: "executable", executable: realpathSync(process.execPath) },
    args: ["tool.mjs"], cwd: realpathSync(home), environment_names: secret ? ["SERVICE_KEY"] : [] };
}
test("ASC-05 ASC-14 ASC-22: prepare does not execute, execution joins the actual directory and cannot be repeated", async t => {
  const home = await openTestHome(t), input = plan(home.home), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, input) as { authorization_id: string };
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  const result = await actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }) as { status: string; connectionId: string };
  assert.equal(result.status, "connected"); assert.equal(existsSync(join(home.home, "mcp-notes.jsonl")), false);
  await actions.invoke(caller, { capability_id: `mcp.connector.${result.connectionId}.record_review_note`, provider_id: `system.connectors#mcp:${result.connectionId}`, version: 1 }, { note: "through the common directory" });
  assert.deepEqual(JSON.parse(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8")), { note: "through the common directory" });
  await assert.rejects(actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }), /已开始|已结束/);
  assert.equal(withConnectorConnections(home.home, store => store.list().length), 1);
  // ASC-20 ASC-23: the settings HTTP path must control Home connections without a selected project.
  const manage = `/api/settings/connectors/connections/${result.connectionId}/manage`;
  await home.web.post(manage, { action: "disable" });
  const ref = { capability_id: `mcp.connector.${result.connectionId}.record_review_note`, provider_id: `system.connectors#mcp:${result.connectionId}`, version: 1 };
  await assert.rejects(actions.invoke(caller, ref, { note: "must not write" }));
  assert.equal(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8").trim().split("\n").length, 1);
  await home.web.post(manage, { action: "enable" });
  await actions.invoke(caller, ref, { note: "after re-enabling" });
  assert.deepEqual(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)),
    [{ note: "through the common directory" }, { note: "after re-enabling" }]);
  await home.web.post(manage, { action: "remove" });
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  await assert.rejects(actions.invoke(caller, ref, { note: "removed connection must not write" }));
  assert.equal(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8").trim().split("\n").length, 2);
});
test("S-36 ASC-08 ASC-14: only the protected local form supplies environment values and cannot substitute a prepared launch", async t => {
  const home = await openTestHome(t), input = plan(home.home, true), actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, input) as { authorization_id: string; url: string };
  const needed = await actions.invoke(caller, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }) as { status: string };
  assert.equal(needed.status, "needs_person"); assert.equal(withConnectorConnections(home.home, store => store.list().length), 0);
  const body = { setup_id: prepared.authorization_id, environment: { SERVICE_KEY: "fixture-page-only" } };
  const refused = await fetch(home.origin + "/api/settings/connectors/methods/local/connect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(refused.status, 403);
  await assert.rejects(home.web.post("/api/settings/connectors/methods/local/connect", { ...body, executable: "/other/program" }));
  await assert.rejects(home.web.post("/api/settings/connectors/methods/local/connect", { ...body, environment: { SERVICE_KEY: "fixture-page-only", NODE_OPTIONS: "--inspect" } }));
  const result = await home.web.post<{ status: string; connectionId: string }>("/api/settings/connectors/methods/local/connect", body);
  assert.equal(result.status, "connected");
  const status = await actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id });
  assert.doesNotMatch(JSON.stringify(status), /fixture-page-only/);
  assert.doesNotMatch(await (await fetch(home.origin + prepared.url)).text(), /fixture-page-only/);
  assert.equal(existsSync(join(home.home, "mcp-notes.jsonl")), false);
});

test("S-37 ASC-34 ASC-35: local execution reports the current intent hold before and after protected submission", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), owner = { ...caller, runtime_session_id: "local-intent-work" };
  const prepared = await actions.invoke(owner, connectorLocalActions.prepare, plan(home.home, true)) as { authorization_id: string };
  holdConnectorAuthorizationsForSession(home.home, owner.runtime_session_id, owner.actor_id, "read-only-intent");
  const execute = () => actions.invoke(owner, connectorLocalActions.execute, { authorization_id: prepared.authorization_id }) as Promise<{ status: string; awaiting_intent?: boolean; intent_revision?: string }>;
  const held = await execute();
  assert.equal(held.status, "pending"); assert.equal(held.awaiting_intent, true); assert.equal(held.intent_revision, "read-only-intent");
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  const submitted = await home.web.post<{ status: string; awaiting_intent?: boolean }>("/api/settings/connectors/methods/local/connect",
    { setup_id: prepared.authorization_id, environment: { SERVICE_KEY: "fixture-page-only" } });
  assert.equal(submitted.status, "pending"); assert.equal(submitted.awaiting_intent, true);
  assert.deepEqual(await execute(), held);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  await assert.rejects(actions.invoke(owner, connectorSetupIntentAction,
    { authorization_id: prepared.authorization_id, intent_revision: "older-intent", decision: "retain" }), /已变化|已结束/);
  const accepted = await actions.invoke(owner, connectorSetupIntentAction,
    { authorization_id: prepared.authorization_id, intent_revision: held.intent_revision, decision: "retain" }) as { status: string; connection_id: string };
  assert.equal(accepted.status, "connected");
  await actions.invoke(owner, { capability_id: `mcp.connector.${accepted.connection_id}.record_review_note`, provider_id: `system.connectors#mcp:${accepted.connection_id}`, version: 1 }, { note: "only after the latest intent" });
  assert.deepEqual(JSON.parse(readFileSync(join(home.home, "mcp-notes.jsonl"), "utf8")), { note: "only after the latest intent" });
  assert.equal(withConnectorConnections(home.home, store => store.list().length), 1);
  assert.doesNotMatch(JSON.stringify([held, submitted, accepted]), /fixture-page-only/);
});

test("S-36 ASC-22 D5-04: local preparation refuses npm and python package sources without a download, a process or a file", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), base = plan(home.home);
  const bin = join(home.home, "package-tools"), marker = join(home.home, "package-tool-ran");
  mkdirSync(bin);
  for (const name of ["npm", "npx", "pnpm", "uv", "uvx", "pip", "pip3", "python", "python3"])
    writeFileSync(join(bin, name), `#!/bin/sh\necho "$0" >> '${marker}'\n`, { mode: 0o755 });
  const path = process.env.PATH, fetches: string[] = [], originalFetch = globalThis.fetch;
  process.env.PATH = `${bin}:${path ?? ""}`;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") fetches.push(url.href);
    return originalFetch(input, init);
  };
  t.after(() => { globalThis.fetch = originalFetch; if (path === undefined) delete process.env.PATH; else process.env.PATH = path; });
  const packages = {
    npm: { kind: "npm", package: "fixture", version: "1.0.0", bin: "fixture", node_version: "24.15.0", registry: "https://registry.npmjs.org" },
    python: { kind: "python", package: "fixture", version: "1.0.0", bin: "fixture", python_version: "3.12" },
  };
  for (const [kind, source] of Object.entries(packages))
    await assert.rejects(actions.invoke(caller, connectorLocalActions.prepare, { ...base, source }),
      (error: { code?: string; message?: string }) => error.code === "actions.input_invalid" && /\/source\/kind/.test(error.message ?? ""),
      `${kind}: the contract accepts only a program already on this machine`);
  assert.deepEqual(fetches, []);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(home.home, "runtime", "connectors")), false);
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
});

test("S-36 D5-04: removed install fields have no effect and removed install actions are not registered", async t => {
  const home = await openTestHome(t), actions = home.host.homeActionClient(), base = plan(home.home);
  const prepared = await actions.invoke(caller, connectorLocalActions.prepare, { ...base, installation_id: "11111111-1111-4111-8111-111111111111",
    source: { ...base.source, version: "1.0.0", runtime_version: "24.15.0", registry: "https://registry.npmjs.org" } }) as { authorization_id: string; setup: unknown };
  assert.deepEqual((prepared.setup as { local_setup: unknown }).local_setup,
    { source: base.source, args: base.args, cwd: base.cwd, environment_names: base.environment_names });
  const status = await actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id });
  assert.doesNotMatch(JSON.stringify([prepared, status]), /installation_id|runtime_version|registry/);
  for (const capability_id of ["connectors.local.cleanup", "connectors.cli.install"])
    await assert.rejects(actions.invoke(caller, { capability_id, version: 1 }, { installation_id: "11111111-1111-4111-8111-111111111111", authorization_id: prepared.authorization_id }),
      (error: { code?: string }) => error.code === "actions.missing", capability_id);
  assert.equal(existsSync(join(home.home, "runtime", "connectors")), false);
});
