import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectorCliActions } from "@molis-ai/molis-work-service-connectors/testing";
import { CONNECTOR_RECORDS_READ, connectorManagementActions, connectorRecordActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { catalogIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { HOST_SEARCH_PATH_ENV } from "@molis-ai/molis-work-service-runtime-host";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { useLocalCli } from "./fixtures/connector-local-cli.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const caller: ActionCallContext = { actor_id: "graph-connector", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:management:write", CONNECTOR_RECORDS_READ, "connections:use"] };
type Availability = { state: string; binary: string; module_command?: string; version?: string };

test("S-36 ASC-07 ASC-14 ASC-22: Graph runs through the person's own PowerShell; a missing module is named with its install command and nothing is installed for them", { timeout: 30_000 }, async t => {
  const home = await openTestHome(t), modules = join(home.home, "person-modules"), broken = join(home.home, "pwsh-broken"); mkdirSync(modules);
  // Exit 3 is PowerShell's answer to the platform's "is the module there" check; with `broken`, PowerShell fails some other way.
  const client = useLocalCli(t, home.home, "pwsh", `
const installed=path.join(${JSON.stringify(modules)},'Microsoft.Graph.Authentication');
if(fs.existsSync(${JSON.stringify(broken)}))process.exit(1);
if(!fs.existsSync(installed))process.exit(3);
if(command.includes('Get-Module'))process.stdout.write('2.41.2');
else if(command.includes('-Scopes'))fs.writeFileSync(path.join(own,'identity'),'graph-account');
else if(command.includes('Invoke-MgGraphRequest')){if(!fs.existsSync(path.join(own,'identity')))process.exit(3);process.stdout.write(JSON.stringify(command.includes('me/messages')?{value:[{subject:'owned Graph message'}]}:{id:'graph-account',name:'Graph account'}));}
else process.exit(4);`);
  const downloads = oauthNetwork(t, () => { throw new Error("unexpected CLI download"); });
  const fetch = globalThis.fetch; t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async (input, init) => { assert.ok(String(input).startsWith(home.origin), "checking or connecting downloads nothing"); return fetch(input, init); };
  const status = (service_id = "outlook") => home.web.post<Availability>("/api/settings/connectors/methods/cli/status", { service_id });
  const check = () => home.web.post<Availability>("/api/settings/connectors/methods/cli/check", { service_id: "outlook" });

  // A computer without PowerShell: the Host's search path is pinned to a directory that has none.
  process.env[HOST_SEARCH_PATH_ENV] = join(home.home, "empty-path");
  try { assert.deepEqual(await check().then(({ state, binary }) => ({ state, binary })), { state: "missing_program", binary: "pwsh" }); }
  finally { delete process.env[HOST_SEARCH_PATH_ENV]; }

  // Reading what this computer has runs no program: only the person's check does.
  assert.equal((await status()).state, "unchecked"); assert.deepEqual(client.calls(), [], "a status read runs nothing");
  const missing = await check();
  assert.equal(client.calls().length, 1, "the person's check runs the client once");
  assert.equal(missing.state, "missing_module");
  assert.equal(missing.module_command, "Install-Module Microsoft.Graph.Authentication -Scope CurrentUser");
  // Any other failure of the check is not a missing module, and carries no install command.
  writeFileSync(broken, "");
  const failed = await check(); assert.equal(failed.state, "check_failed"); assert.equal(failed.module_command, undefined);
  rmSync(broken);
  assert.deepEqual(readdirSync(modules), [], "the Host never installs the module itself");
  const actions = home.host.homeActionClient();
  const prepared = await actions.invoke(caller, connectorCliActions.prepare, { service_id: "outlook", display_name: "Owned Graph" }) as { authorization_id: string };

  writeFileSync(join(modules, "Microsoft.Graph.Authentication"), "installed by the person");
  const ready = await check(); assert.equal(ready.state, "ready"); assert.equal(ready.version, "2.41.2"); assert.equal(ready.module_command, undefined);
  const ran = client.calls().length; assert.equal((await status()).state, "unchecked"); assert.equal(client.calls().length, ran, "reading again still runs nothing");
  await home.web.post("/api/settings/connectors/methods/cli/login", { service_id: "outlook", setup_id: prepared.authorization_id });
  const authorization = () => actions.invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as Promise<{ status: string; connection_id: string }>;
  const deadline = Date.now() + 10_000;
  while ((await authorization()).status !== "connected") { assert.ok(Date.now() < deadline, "the Graph login completes"); await new Promise(resolve => setTimeout(resolve, 20)); }
  const connection = (await authorization()).connection_id;
  assert.match(JSON.stringify(await actions.invoke(caller, connectorRecordActions.read, { connection_id: connection })), /owned Graph message/);
  await actions.invoke(caller, connectorManagementActions.remove, { connection_id: connection });
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
  assert.deepEqual(downloads, [], "checking or connecting downloads nothing");
  assert.equal(existsSync(client.program), true); assert.deepEqual(readdirSync(modules), ["Microsoft.Graph.Authentication"], "removing the connection leaves the person's tools alone");
});

test("S-36 a PowerShell module that is not a plain module name is refused when the Manifest is parsed", () => {
  const manifest = catalogIntegrationManifest("outlook");
  const service = manifest.connection_services![0]!;
  const declare = (powershell_module: string) => parsePluginManifest({ ...manifest, connection_services: [{
    ...service, auth: { ...service.auth, methods: service.auth.methods.map(method => method.kind === "cli" ? { ...method, powershell_module } : method) },
  }] });
  for (const name of ["X; Remove-Item ~", "X' ; exit 0 #", "$(whoami)", "Mod`ule", "-Force", "", "a b", "x".repeat(129)])
    assert.throws(() => declare(name), declarationRefusal(/declares a PowerShell module that is not a plain module name/u), JSON.stringify(name));
  assert.doesNotThrow(() => declare("Microsoft.Graph.Authentication"));
});
