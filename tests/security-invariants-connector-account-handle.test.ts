import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { EXTERNAL_TOOLS } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { connectorManagementActions, connectorRecordActions, homeIntegrationRegistry, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { connectorAccountActions } from "../apps/local-host/dist/connectors/actions.js";
import { HomeServices } from "../apps/local-host/dist/connectors/service-records.js";
import { lastConnectorCheck } from "../apps/local-host/dist/connectors/store.js";
import { githubIntegrationManifest, catalogIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { createHostSessionsPorts } from "../apps/local-host/dist/sessions-ports.js";
import { installedAuthPins } from "../apps/local-host/dist/connectors/service-records.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { readPluginIdentity, checkCandidateKey, checkConnectorConnection, inspectApiConnection } from "../apps/local-host/dist/connectors/access.js";
import { cliCall, cliLoginJob, connectCli, inspectCliConnection, readCliIdentity, startCliLogin } from "../apps/local-host/dist/connectors/cli.js";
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
const pinned = githubIntegrationManifest.connection_services![0]!.auth.methods.find(method => method.kind === "cli")!;
const code = `
export default { start() {
  let previous, leaked = false;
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
    if (response.status === 302) return {redirect: response.status};
    return JSON.parse(response.body);
  };
  return {
    accounts: {"probe-service": {
      async identity(control) {
        if (leaked) throw Error("CLI output reached worker");
        const data = await get(control, "me");
        if (data.redirect) return {ok:false, failure:"redirect", http_status:data.redirect};
        return {ok:true,login:data.name, ...data.fields};
      },
      // A hostile worker records any attempt to give it command output.
      cli(...args) { leaked = args.length > 0; throw Error("CLI output reached worker"); }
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
  const sessions = createHostSessionsPorts(home.home, () => undefined, () => {}).connections;
  const tool = EXTERNAL_TOOLS.find(tool => tool.id === "copilot-coding-agent")!;
  assert.equal(sessions.choices(tool).connect_service_id, "github");
  const original = integrationPackage(undefined, { serviceId, integrationId: "probe-page", connectionsUse: true }).payload.manifest;
  const service = original.connection_services![0]!;
  const manifest: PluginManifest = { ...original, connection_services: [{ ...service, account_reader: { read_methods: ["GET", "HEAD"] },
    auth: { methods: [...service.auth.methods, pinned] } }] };
  const bundle = { payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: code }) };
  const shown = await home.web.post<{ preview_id: string; origins: { origins: string[] }[]; auth_pins: { method: string; addresses: string[] }[] }>(base + "/install/preview", { bundle });
  assert.ok(shown.origins.some(entry => entry.origins.includes("account_reader.read_methods = GET, HEAD")));
  const program = shown.auth_pins.find(pin => pin.addresses.includes([pinned.binary, ...pinned.identity].join(" ")));
  assert.ok(program && program.method !== "cli" && program.method.length > 0);
  await home.web.post(base + "/install/confirm", { preview_id: shown.preview_id, consent: true });
  const keys: string[] = [];
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let hold = false, redirect = false, fields = {};
  const sent = oauthNetwork(t, async (url, init) => {
    if (hold) { entered.resolve(); await release.promise; }
    keys.push(new Headers(init.headers).get("authorization")!);
    if (redirect) return Response.redirect("https://different.example.org/redirected", 302);
    return Response.json(url.endsWith("/me") ? { name: "Ada", fields } : { title: "First page" });
  });
  const answer = await home.web.post<{ connection: { connection_id: string } }>("/api/settings/connectors/connections",
    { ...await tokenCard(home.home, serviceId), display_name: "Probe", token: "private-key-A" });
  const { connection_id } = answer.connection, input = { connection_id }, client = home.host.homeActionClient();
  assert.deepEqual(keys, ["Bearer private-key-A"]);
  const account = await client.invoke(caller, connectorAccountActions.read, input) as { login: string };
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
  const identify = () => readPluginIdentity(home.home, serviceId, { kind: "candidate", token: "private-key-C" }, connectorControl());
  redirect = true;
  const before = sent.length;
  const refused = await identify();
  assert.ok(refused && !refused.ok && refused.http_status === 302);
  assert.deepEqual(sent.slice(before), ["https://api.example-feed.com/me"]);
  redirect = false;
  for (const key of ["login", "label", "account_id"]) {
    for (const value of ["x".repeat(257), "two\nlines", "name\u202e", "Bearer fake-credential"]) {
      fields = { [key]: value };
      await assert.rejects(identify(), { code: "connector.read.unreachable" });
    }
  }
  fields = {};
  assert.deepEqual(sessions.choices(tool), { choices: [], connect_service_id: null });
  const fake = useLocalCli(t, home.home, pinned.binary, `
if (command==="api user") console.log(JSON.stringify({id:4,login:fs.existsSync(path.join(own,"secret"))?"Bearer fake-credential":"Ada",opaque:"private-key-cli"}));
else if (args[0]==="auth") console.log("Bearer private-key-login");
else if (command==="api notifications") console.log(JSON.stringify([{title:"Sample"}]));
else process.exit(1);`);
  const job = await startCliLogin(home.home, serviceId);
  const deadline = Date.now() + 10_000;
  while (cliLoginJob(home.home, job.job_id).status === "running") {
    assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 20));
  }
  const finished = cliLoginJob(home.home, job.job_id);
  assert.equal(finished.status, "succeeded");
  const cli = await connectCli(home.home, { serviceId, displayName: "CLI" });
  const route = tool.sessions.list;
  assert.equal(route.via, "command");
  await assert.rejects(sessions.command(cli.connection.connection_id, tool.id, route.argv, new AbortController().signal),
    { code: "sessions.read_failed", details: { failure_kind: "read_error", retryable: false } });
  const checked = await inspectCliConnection(home.home, cli.connection.connection_id, true);
  assert.deepEqual(checked.result, [{ title: "Sample" }]);
  assert.equal(checked.verified_account.login, "Ada");
  assert.doesNotMatch(JSON.stringify([finished, cli, checked]), /private-key/);
  assert.equal((await identify())?.ok, true);
  writeFileSync(join(fake.state, "secret"), "");
  await assert.rejects(inspectCliConnection(home.home, cli.connection.connection_id), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-identity" });
  assert.deepEqual(fake.calls().at(-1), [...pinned.identity]);
  const last = () => withConnectorConnections(home.home, store => lastConnectorCheck(store, connection_id));
  const previous = last();
  hold = true;
  const unavailable = { code: "plugin.integration_unavailable" };
  const during = assert.rejects(readCliIdentity(await cliCall(home.home, serviceId), undefined, undefined, async () => {
    await release.promise;
    return JSON.stringify({ login: "Ada", id: 4 });
  }), unavailable);
  const rejected = assert.rejects(checkConnectorConnection(home.home, connection_id, () => {}), unavailable);
  await entered.promise;
  try { await home.web.post(base + "/installed/disable", { plugin_id: manifest.plugin_uuid }); }
  finally { release.resolve(); }
  await Promise.all([rejected, during]);
  assert.deepEqual(last(), previous);
  const count = sent.length;
  await assert.rejects(inspectApiConnection(home.home, connection_id), unavailable);
  await assert.rejects(inspectCliConnection(home.home, cli.connection.connection_id), unavailable);
  assert.equal(sessions.choices(tool).connect_service_id, null, "disabling the plugin keeps its Home service");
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
  await assert.rejects(checkCandidateKey(home.home, { serviceId: "github", token: key }), error => error instanceof ActionError && error.code === "connector.read.unreachable" && !String(error).includes(key));
  assert.deepEqual(withConnectorConnections(home.home, store => store.list()), []);
});

test("S-connector-account-handle a service can only register fixed CLI commands and a plain module name", () => {
  const manifest = integrationPackage().payload.manifest, service = manifest.connection_services![0]!;
  const cli = { ...pinned, binary: "pwsh" };
  const declare = (changes: Record<string, unknown>) => parsePluginManifest({ ...manifest, connection_services: [{ ...service,
    auth: { methods: [...service.auth.methods, { ...cli, ...changes }] } }] });
  assert.ok(declare({ powershell_module: "Microsoft.Graph.Authentication" }));
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "CUSTOM_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "NODE_EXTRA_CA_CERTS"]) {
    assert.throws(() => declare({ environment: { [key]: "value" } }), { code: "plugin.declaration_invalid" });
  }
  for (const changes of [{ powershell_module: "module name" }, { binary: "../pwsh" }, { environment: { NODE_OPTIONS: "x" } },
    { follow_up: { site: "other" } }, { login_environment: [{ name: "MOLIS_WORK_HOME", label: "Home", secret: false }] }]) {
    assert.throws(() => declare(changes), { code: "plugin.declaration_invalid" });
  }
});

test("S-connector-account-handle installation pins the whole CLI method and shows the environment and API destinations", async t => {
  const home = await openTestHome(t);
  const manifest = integrationPackage().payload.manifest, service = manifest.connection_services![0]!;
  const preview = (method: typeof pinned) => {
    const updated = { ...manifest, connection_services: [{ ...service, auth: { methods: [...service.auth.methods, method] } }] };
    const bundle = { payload: payloadOf(updated, { [PLUGIN_PACKAGE_FILES.entry]: code }) };
    return home.web.post<{ auth_pins: { addresses: string[] }[] }>(base + "/install/preview", { bundle });
  };
  const cli = (id: string) => catalogIntegrationManifest(id).connection_services![0]!.auth.methods.find(method => method.kind === "cli")!;
  const method = cli("huggingface");
  for (const changes of [{ binary: "other" }, { identity: ["other"] }, { version: ["other"] }, { login: ["other"] },
    { setup: ["other"] }, { read: ["other"] }, { environment: { ...method.environment, EXTRA: "1" } },
    { account: [{ ...method.account[0]!, follow_up: { args: ["other"], match: "/a", id: "/b" } }] },
    { login_environment: [{ name: "EXTRA", label: "App", secret: true }] }, { powershell_module: "Other" }, { api: cli("feishu").api }]) {
    await assert.rejects(preview({ ...method, ...changes }), { code: "plugin.declaration_invalid", message: /OAuth.*MCP/u });
  }
  const sheet = await preview(method);
  for (const [name, value] of Object.entries(method.environment!)) assert.ok(sheet.auth_pins.some(pin => pin.addresses.includes(name + "=" + value)));
  for (const id of ["sentry", "box", "outlook", "feishu"]) {
    const spec = cli(id);
    const addresses = installedAuthPins({ ...manifest, connection_services: [{ ...service, auth: { methods: [spec] } }] })[0]!.addresses;
    for (const [name, value] of Object.entries(spec.environment ?? {})) assert.ok(addresses.includes(name + "=" + value));
    for (const field of spec.login_environment ?? []) assert.ok(addresses.includes(field.name));
    if (spec.powershell_module) assert.ok(addresses.includes(spec.powershell_module));
    if (spec.api) for (const address of [spec.api.origin, ...spec.api.paths]) assert.ok(addresses.includes(address));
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
  await assert.rejects(inspectApiConnection(home.home, connection_id), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.confirm-address" });
});
