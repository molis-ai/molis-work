import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { connectorManagementActions, connectorRecordActions, homeIntegrationRegistry, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { connectorAccountActions } from "../apps/local-host/dist/connectors/actions.js";
import { HomeServices } from "../apps/local-host/dist/connectors/service-records.js";
import { lastConnectorCheck } from "../apps/local-host/dist/connectors/store.js";
import { checkCandidateKey, checkConnectorConnection, inspectApiConnection } from "../apps/local-host/dist/connectors/access.js";
import { connectCli, inspectCliConnection } from "../apps/local-host/dist/connectors/cli.js";
import { payloadOf } from "./fixtures/code-package.js";
import { useLocalCli } from "./fixtures/connector-local-cli.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { tokenCard } from "./fixtures/integration-plugins.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const caller: ActionCallContext = { actor_id: "account-reader", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "connectors:account:read", "connectors:records:read", "connections:use"] };
const serviceId = "probe-service";
const base = `/projects/${PERSONAL_SPACE_PROJECT_ID}/api/plugin-trust`;
const code = `
export default { start() {
  let previous;
  const get = async (control, path) => {
    const {account} = control;
    if (previous) {
      let refused = false;
      try { await previous.request({ url: "https://api.example-feed.com/expired" }); } catch { refused = true; }
      if (!refused) throw Error("an expired handle still worked");
    }
    previous = account;
    for (const request of [{url:"https://different.example.org/me"}, {url:"https://api.example-feed.com/me",headers:{authorization:"forged"}}]) {
      let refused = false;
      try { await account.request(request); } catch { refused = true; }
      if (!refused) throw Error("an unapproved request worked");
    }
    const response = await account.request({url:"https://api.example-feed.com/" + path});
    const exposed = JSON.stringify([control, await account.describe(), response]);
    if (exposed.includes("private-key") || exposed.includes("credential_ref") || exposed.includes("connection_id")) throw Error("credential exposed");
    return JSON.parse(response.body);
  };
  return {
    accounts: {"probe-service": {
      async identity(control) { const {name} = await get(control, "me"); return {ok:true,login:name}; },
      cli(output, extra) {
        if (output.secret) return {refused:true};
        if (!extra) return {follow_up: output.more};
        return {label:output.name,stable:[output.id,extra.site]};
      }
    }},
    sources: {"probe-page": binding => ({connector_driver: {
      driver_id:"probe", async poll({cursor}, control) {
        if (cursor !== null || !binding.has_account || binding.connection_id || binding.credential_ref) throw Error("wrong binding");
        const payload = await get(control, "first"), at = new Date().toISOString();
        return {ok:true, mode:"live", events:[{raw_event_id:"e",provider_dedupe_id:"d",occurred_at:at,observed_at:at,payload}]};
      }
    }})}
  };
} };`;

test("S-connector-account-handle an installed service checks, previews and reads only on the current account and command", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t);
  await homeIntegrationRegistry(home.home);
  const original = integrationPackage(undefined, { serviceId, integrationId: "probe-page", connectionsUse: true }).payload.manifest;
  const service = original.connection_services![0]!;
  const manifest: PluginManifest = { ...original, connection_services: [{ ...service, account_reader: {}, auth: { methods: [...service.auth.methods,
    { kind: "cli", version: ["--version"], binary: "probe-client", install: "https://example.org/install", login: ["login"], identity: ["who"], read: ["list"], follow_up: { site: ["site"] } }] } }] };
  const bundle = { payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: code }) };
  const shown = await home.web.post<{ preview_id: string; auth_pins: { method: string; addresses: string[] }[] }>(base + "/install/preview", { bundle });
  const program = shown.auth_pins.find(pin => pin.addresses.includes("probe-client who"));
  assert.ok(program && program.method !== "cli" && program.method.length > 0);
  await home.web.post(base + "/install/confirm", { preview_id: shown.preview_id, consent: true });
  const keys: string[] = [];
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let hold = false;
  const sent = oauthNetwork(t, async (url, init) => {
    if (hold) { entered.resolve(); await release.promise; }
    keys.push(new Headers(init.headers).get("authorization")!);
    return Response.json(url.endsWith("/me") ? { name: "Ada" } : { title: "First page" });
  });
  const answer = await home.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections",
    { ...await tokenCard(home.home, serviceId), display_name: "Probe", token: "private-key-A" });
  const { connection_id } = answer.connection, input = { connection_id }, client = home.host.homeActionClient();
  assert.deepEqual(keys, ["Bearer private-key-A"]);
  const account = await client.invoke(caller, connectorAccountActions.read, input);
  assert.equal(account.login, "Ada");
  await client.invoke(caller, connectorManagementActions.check, input);
  const preview = await home.web.post<{ items: unknown[] }>(`/api/settings/connectors/connections/${connection_id}/preview`, {});
  assert.deepEqual(preview.items, [{ title: "First page" }]);
  withConnectorConnections(home.home, store => store.replaceToken(connection_id, "private-key-B"));
  const records = await client.invoke(caller, connectorRecordActions.read, input) as { result: { items: unknown[] } };
  assert.deepEqual(records.result.items, preview.items);
  assert.deepEqual(keys.slice(-2), ["Bearer private-key-B", "Bearer private-key-B"]);
  assert.ok(sent.every(url => ["https://api.example-feed.com/me", "https://api.example-feed.com/first"].includes(url)));
  assert.doesNotMatch(JSON.stringify([answer, account, preview, records]), /private-key/);
  assert.equal((await checkCandidateKey(home.home, { serviceId, token: "private-key-C" }))?.account?.login, "Ada");
  const fake = useLocalCli(t, home.home, "probe-client", `
if (command==="who") console.log(JSON.stringify({id:4,name:"Ada",more:fs.existsSync(path.join(own,"undeclared"))?"other":"site",secret:"private-key-cli"}));
else if (command==="site") console.log(JSON.stringify({site:"London"}));
else if (command==="list") console.log(JSON.stringify([{title:"Sample"}]));
else process.exit(1);`);
  const cli = await connectCli(home.home, { serviceId, displayName: "CLI" });
  const checked = await inspectCliConnection(home.home, cli.connection.connection_id, true);
  assert.deepEqual(checked.result, [{ title: "Sample" }]);
  assert.ok(fake.calls().some(args => args[0] === "site"));
  writeFileSync(join(fake.state, "undeclared"), "");
  await assert.rejects(inspectCliConnection(home.home, cli.connection.connection_id), /未声明/);
  assert.deepEqual(fake.calls().at(-1), ["who"]);
  const last = () => withConnectorConnections(home.home, store => lastConnectorCheck(store, connection_id));
  const previous = last();
  hold = true;
  const unavailable = { code: "plugin.integration_unavailable" };
  const rejected = assert.rejects(checkConnectorConnection(home.home, connection_id, () => {}), unavailable);
  await entered.promise;
  try { await home.web.post(base + "/installed/disable", { plugin_id: manifest.plugin_uuid }); }
  finally { release.resolve(); }
  await rejected;
  assert.deepEqual(last(), previous);
  const count = sent.length;
  await assert.rejects(inspectApiConnection(home.home, connection_id), unavailable);
  await assert.rejects(checkCandidateKey(home.home, { serviceId, token: "private-key-D" }), unavailable);
  assert.equal(sent.length, count);
});

test("S-connector-account-handle a cancelled check keeps no key and a reflected credential never becomes the login", async t => {
  const home = await openTestHome(t);
  await homeIntegrationRegistry(home.home);
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const key = "private-key-echo";
  let delayed = true;
  oauthNetwork(t, async () => {
    if (delayed) { entered.resolve(); await finish.promise; }
    return Response.json({ login: key, id: 12 });
  });
  const controller = new AbortController(), check = () => checkCandidateKey(home.home, { serviceId: "github", token: key }, { signal: controller.signal });
  const stopped = assert.rejects(check(), /cancelled/);
  await entered.promise;
  controller.abort(new Error("cancelled")); finish.resolve(); await stopped;
  delayed = false;
  await assert.rejects(checkCandidateKey(home.home, { serviceId: "github", token: key }), error => error.code === "connector.read.unreachable" && !String(error).includes(key));
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
});

test("S-connector-account-handle a service can only register fixed CLI commands and a plain module name", () => {
  const manifest = integrationPackage().payload.manifest, service = manifest.connection_services![0]!;
  const cli = { kind: "cli", version: ["--version"], binary: "pwsh", login: ["login"], identity: ["who"], read: ["list"], install: "https://example.org" };
  const declare = (changes: Record<string, unknown>) => parsePluginManifest({ ...manifest, connection_services: [{ ...service,
    auth: { methods: [...service.auth.methods, { ...cli, ...changes }] } }] });
  assert.ok(declare({ powershell_module: "Microsoft.Graph.Authentication" }));
  for (const changes of [{ powershell_module: "module name" }, { binary: "../pwsh" }, { environment: { NODE_OPTIONS: "x" } },
    { follow_up: { site: "other" } }, { login_environment: [{ name: "MOLIS_WORK_HOME", label: "Home", secret: false }] }]) {
    assert.throws(() => declare(changes), { code: "plugin.declaration_invalid" });
  }
});

test("S-connector-account-handle changing the credential form requires confirmation while changing a label does not", async t => {
  const home = await openTestHome(t);
  const base = integrationPackage(undefined, { serviceId }).payload.manifest;
  const services = new HomeServices(home.home);
  const register = (label: string, separator: "|" | ":") => {
    const manifest = parsePluginManifest({ ...base, connection_services: [{ ...base.connection_services![0], account_reader: {},
      request_credential: { token: "basic" }, card: { credential: { separator, fields: [
        { label, type: "text", role: "username" }, { label: "Password", type: "password", role: "secret" },
      ] } } }] });
    services.register(manifest, manifest.plugin_uuid, null);
  };
  register("User", ":");
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId, displayName: "Probe", token: "user:private-key" }));
  const pending = () => withConnectorConnections(home.home, store => Boolean(store.addressChange(store.require(connection_id))));
  register("Account", ":");
  assert.equal(pending(), false);
  register("Account", "|");
  assert.equal(pending(), true);
  await assert.rejects(inspectApiConnection(home.home, connection_id), /确认服务地址/);
});
