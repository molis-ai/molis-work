import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectorCliActions, connectorManagementActions, connectorRecordActions, CONNECTOR_RECORDS_READ, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { useLocalCli } from "./fixtures/connector-local-cli.js";
import { openTestHome } from "./fixtures/test-home.js";

const caller: ActionCallContext = { actor_id: "graph-connector", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", CONNECTOR_RECORDS_READ] };
type Availability = { installed: boolean; missing?: string; binary: string; module_command?: string; version?: string };

test("S-36 ASC-07 ASC-14 ASC-22: Graph runs through the person's own PowerShell; a missing module is named with its install command and nothing is installed for them", { timeout: 30_000 }, async t => {
  const home = await openTestHome(t), modules = join(home.home, "person-modules"); mkdirSync(modules);
  const client = useLocalCli(t, home.home, "pwsh", `
const installed=path.join(${JSON.stringify(modules)},'Microsoft.Graph.Authentication');
if(!fs.existsSync(installed))process.exit(2);
if(command.includes('Get-Module'))process.stdout.write('2.41.2');
else if(command.includes('-Scopes'))fs.writeFileSync(path.join(own,'identity'),'graph-account');
else if(command.includes('Invoke-MgGraphRequest')){if(!fs.existsSync(path.join(own,'identity')))process.exit(3);process.stdout.write(JSON.stringify(command.includes('me/messages')?{value:[{subject:'owned Graph message'}]}:{id:'graph-account',name:'Graph account'}));}
else process.exit(4);`);
  const fetch = globalThis.fetch; t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async (input, init) => { assert.ok(String(input).startsWith(home.origin), "checking or connecting downloads nothing"); return fetch(input, init); };
  const check = () => home.web.post<Availability>("/api/settings/connectors/methods/cli/status", { service_id: "outlook" });

  const path = process.env.PATH; process.env.PATH = join(home.home, "empty-path");
  try { assert.deepEqual(await check().then(({ installed, missing, binary }) => ({ installed, missing, binary })), { installed: false, missing: "program", binary: "pwsh" }); }
  finally { process.env.PATH = path; }

  const missing = await check();
  assert.equal(missing.installed, false); assert.equal(missing.missing, "module");
  assert.equal(missing.module_command, "Install-Module Microsoft.Graph.Authentication -Scope CurrentUser");
  assert.deepEqual(readdirSync(modules), [], "the Host never installs the module itself");
  const actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorCliActions.prepare, { service_id: "outlook", display_name: "Owned Graph" }) as { authorization_id: string };

  writeFileSync(join(modules, "Microsoft.Graph.Authentication"), "installed by the person");
  const ready = await check(); assert.equal(ready.installed, true); assert.equal(ready.version, "2.41.2"); assert.equal(ready.module_command, undefined);
  await home.web.post("/api/settings/connectors/methods/cli/login", { service_id: "outlook", setup_id: prepared.authorization_id });
  const status = () => actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as Promise<{ status: string; connection_id: string }>;
  const deadline = Date.now() + 10_000;
  while ((await status()).status !== "connected") { assert.ok(Date.now() < deadline, "the Graph login completes"); await new Promise(resolve => setTimeout(resolve, 20)); }
  const connection = (await status()).connection_id;
  assert.match(JSON.stringify(await actions.invoke(caller, connectorRecordActions.read, { connection_id: connection })), /owned Graph message/);
  await actions.invoke(caller, connectorManagementActions.remove, { connection_id: connection });
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  assert.equal(existsSync(client.program), true); assert.deepEqual(readdirSync(modules), ["Microsoft.Graph.Authentication"], "removing the connection leaves the person's tools alone");
});
