import { startService } from "./fixtures/integration-plugins.js";
import { builtinIntegrationDeclarations } from "../apps/local-host/dist/integration-registry.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkCli, cliAvailability, cliLoginJob, connectCli, CONNECTOR_RECORDS_READ, ConnectorCliError, connectorMethodsOf, connectorRecordActions,
  inspectCliConnection, startCliLogin, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { cliConnectionApi, connectorCliActions } from "@molis-ai/molis-work-service-connectors/testing";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { openTestHome } from "./fixtures/test-home.js";
import { HOST_SEARCH_PATH_ENV, hostSearchPath, hostSearchPathNow, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";

// C-06: a client on PATH gets the Host's environment without C-06's launch group, an inherited *_SECRET, the Host's own MOLIS_WORK_* settings
// or a relative PATH entry; the redirect group the person set (their gitconfig, cargo home, npmrc: user decisions 95 and 96) and the rest,
// and a variable its method declares, reach it.
test("C-06 a CLI client gets the Host's environment without C-06's launch group, an inherited *_SECRET or MOLIS_WORK_* settings; the person's redirect settings are kept", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-env-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  await startService(home, "github");
  const seen = join(home, "env.json"), names = ["PATH", "NODE_OPTIONS", "HOST_INHERITED_SECRET", "MOLIS_WORK_CLI_PROBE", "CLI_KEPT_PROBE", "GIT_CONFIG_GLOBAL",
    "CARGO_HOME", "NPM_CONFIG_USERCONFIG"] as const;
  const prior = Object.fromEntries(names.map(name => [name, process.env[name]]));
  writeFileSync(join(home, "gh"), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(seen)},JSON.stringify(process.env));process.stdout.write(JSON.stringify({id:1,login:'Alex'}));`, { mode: 0o755 });
  Object.assign(process.env, { PATH: `${home}:./relative-bin:${prior.PATH}`, NODE_OPTIONS: "--no-warnings", HOST_INHERITED_SECRET: "must-not-inherit",
    MOLIS_WORK_CLI_PROBE: "host-only", CLI_KEPT_PROBE: "kept", GIT_CONFIG_GLOBAL: "/person/.gitconfig", CARGO_HOME: "/person/.cargo",
    NPM_CONFIG_USERCONFIG: "/person/.npmrc" });
  try {
    await connectCli(home, { serviceId: "github", displayName: "Env" });
    const env = JSON.parse(readFileSync(seen, "utf8")) as Record<string, string>;
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.HOST_INHERITED_SECRET, undefined);
    assert.equal(env.MOLIS_WORK_CLI_PROBE, undefined);
    assert.equal(env.CLI_KEPT_PROBE, "kept");
    assert.equal(env.GIT_CONFIG_GLOBAL, "/person/.gitconfig");
    assert.equal(env.CARGO_HOME, "/person/.cargo");
    assert.equal(env.NPM_CONFIG_USERCONFIG, "/person/.npmrc");
    assert.equal(env.PATH?.split(":").includes("./relative-bin"), false, "a relative PATH entry does not reach the client");
    assert.equal(env.NO_COLOR, "1");
  } finally {
    for (const name of names) if (prior[name] === undefined) delete process.env[name]; else process.env[name] = prior[name];
    rmSync(home, { recursive: true, force: true });
  }
});

test("ASC-03 ASC-04: official CLI fixed commands bind separate account identities and reject a later account switch", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  await startService(home, "github");
  const prior = process.env.PATH;
  const identityFile = join(home, "identity.json"), recordsFile = join(home, "records.json"), calls = join(home, "calls.jsonl");
  const { observationBytes } = DEFAULT_ASSISTANT_BUDGETS;
  const body = "x".repeat(Math.ceil(observationBytes / 50));
  writeFileSync(recordsFile, JSON.stringify(Array.from({ length: 50 }, (_, id) => ({ id, body }))));
  writeFileSync(join(home, "gh"), `#!${process.execPath}\nconst fs=require('node:fs'); fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n'); process.stdout.write(fs.readFileSync(process.argv.includes('notifications')?${JSON.stringify(recordsFile)}:${JSON.stringify(identityFile)}));`, { mode: 0o755 });
  process.env.PATH = `${home}:${prior}`;
  try {
    const setIdentity = (id: number, name: string) => writeFileSync(identityFile, JSON.stringify({ id, login: name, access_token: "must-stay-private" }));
    setIdentity(1, "Alex");
    const a = await connectCli(home, { serviceId: "github", displayName: "First" });
    assert.equal(JSON.stringify(a).includes("must-stay-private"), false);
    setIdentity(2, "Alex");
    const b = await connectCli(home, { serviceId: "github", displayName: "Second" });
    assert.notEqual(a.connection.connection_id, b.connection.connection_id);
    await assert.rejects(inspectCliConnection(home, a.connection.connection_id), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-changed" });
    setIdentity(1, "New display name");
    const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
    try {
      const records = await host.homeActionClient().invoke({ actor_id: "assistant:cli", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_RECORDS_READ, "connections:use"] },
        connectorRecordActions.read, { connection_id: a.connection.connection_id }) as { result: { record_count: number; result: unknown[] } };
      assert.equal(records.result.record_count, 50, "ASC-30: report the full batch count before large record content");
      assert.equal(records.result.result.length, 50);
      const output = Buffer.from(JSON.stringify(records));
      assert.ok(output.length > observationBytes, "the batch exceeds the model's preview budget");
      assert.ok(output.subarray(0, observationBytes).includes('"record_count":50'), "the count remains in the visible prefix");
      assert.doesNotMatch(JSON.stringify(records), /must-stay-private/);
      assert.equal("record_count" in await inspectCliConnection(home, a.connection.connection_id), false, "identity is not a record list");
      writeFileSync(recordsFile, JSON.stringify([{ body: "Bearer fixture-credential" }]));
      await assert.rejects(inspectCliConnection(home, a.connection.connection_id, true), error => error instanceof ConnectorCliError && !error.message.includes("fixture-credential"));
      writeFileSync(recordsFile, "[]");
      assert.equal((await inspectCliConnection(home, a.connection.connection_id, true)).record_count, 0);
      writeFileSync(recordsFile, '{"details":"no list"}');
      assert.equal("record_count" in await inspectCliConnection(home, a.connection.connection_id, true), false);
    } finally { await host.close(); }
    const requests = readFileSync(calls, "utf8").trim().split("\n").map(row => JSON.parse(row));
    assert.ok(requests.some(row => JSON.stringify(row) === '["api","notifications"]'));
    assert.ok(requests.every(row => row.length === 2 && row[0] === "api" && ["user", "notifications"].includes(row[1])));
    withConnectorConnections(home, store => store.disconnect(a.connection.connection_id));
    await assert.rejects(inspectCliConnection(home, a.connection.connection_id), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.disconnected" });
    setIdentity(2, "Alex");
    await inspectCliConnection(home, b.connection.connection_id);
  } finally { process.env.PATH = prior; rmSync(home, { recursive: true, force: true }); }
});

test("ASC-19 ASC-20: an explicit CLI reconnect restores its own account, but late identity checks cannot undo removal", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-reconnect-")), prior = process.env.PATH;
  await startService(home, "github");
  const gate = join(home, "hold"), entered = join(home, "entered");
  writeFileSync(join(home, "gh"), `#!${process.execPath}\nconst fs=require('node:fs');const gate=${JSON.stringify(gate)};
const finish=()=>process.stdout.write(JSON.stringify({id:1,login:'work-account'}));
if(fs.existsSync(gate)){fs.writeFileSync(${JSON.stringify(entered)},'entered');const timer=setInterval(()=>{if(!fs.existsSync(gate)){clearInterval(timer);finish();}},20);}else finish();`, { mode: 0o755 });
  process.env.PATH = `${home}:${prior}`;
  try {
    const input = { serviceId: "github", displayName: "Work" };
    const connected = await connectCli(home, input), id = connected.connection.connection_id;
    writeFileSync(gate, "hold");
    const pending = connectCli(home, input), rejected = assert.rejects(pending, { code: "connector.connection.invalid", text_key: "workbench.connectors.error.check-changed" });
    const deadline = Date.now() + 5000;
    while (!existsSync(entered)) { assert.ok(Date.now() < deadline, "CLI identity request must reach the barrier"); await new Promise(resolve => setTimeout(resolve, 20)); }
    withConnectorConnections(home, store => store.remove(id));
    rmSync(gate); await rejected;
    assert.deepEqual(withConnectorConnections(home, store => store.list()), []);
    const restored = await connectCli(home, input);
    assert.equal(restored.connection.connection_id, id);
    assert.equal(restored.connection.state, "connected");
    await inspectCliConnection(home, id);
  } finally { process.env.PATH = prior; rmSync(home, { recursive: true, force: true }); }
});


test("ASC-16 ASC-25: cancelling or toggling a connection aborts an active CLI check before the business read", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-cancel-")), prior = process.env.PATH;
  await startService(home, "github");
  const hold = join(home, "hold"), entered = join(home, "entered"), stopped = join(home, "stopped"), reads = join(home, "reads");
  writeFileSync(join(home, "gh"), `#!${process.execPath}
const fs=require('node:fs');
if(process.argv.includes('notifications')) fs.appendFileSync(${JSON.stringify(reads)},'read');
if(fs.existsSync(${JSON.stringify(hold)})) {
  process.on('SIGTERM',()=>{fs.writeFileSync(${JSON.stringify(stopped)},'stopped');process.exit(0);});
  // The parent can cancel as soon as it sees this file.
  fs.writeFileSync(${JSON.stringify(entered)},'waiting');
  setInterval(()=>{},1000);
} else process.stdout.write(JSON.stringify({id:1,login:'same-account'}));`, { mode: 0o755 });
  process.env.PATH = `${home}:${prior}`;
  const waitFor = async (path: string) => {
    const deadline = Date.now() + 5000;
    while (!existsSync(path)) { assert.ok(Date.now() < deadline, `CLI must reach ${path}`); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  try {
    const saved = await connectCli(home, { serviceId: "github", displayName: "Work" }), id = saved.connection.connection_id;
    writeFileSync(hold, "hold");
    for (const mode of ["caller", "connection"] as const) {
      const controller = new AbortController();
      const pending = inspectCliConnection(home, id, true, controller.signal);
      const rejected = assert.rejects(pending, mode === "caller" ? (error: unknown) => error === controller.signal.reason
        : { code: "connector.request.changed", text_key: "workbench.connectors.error.request-changed" });
      await waitFor(entered);
      if (mode === "caller") controller.abort(new Error("stop-check"));
      else withConnectorConnections(home, store => { store.setEnabled(id, false); store.setEnabled(id, true); });
      await rejected; await waitFor(stopped);
      assert.equal(existsSync(reads), false, "cancelled checks never dispatch the next business read");
      rmSync(entered); rmSync(stopped);
    }
    rmSync(hold);
    await inspectCliConnection(home, id, true);
    assert.equal(readFileSync(reads, "utf8"), "read");
  } finally { process.env.PATH = prior; rmSync(home, { recursive: true, force: true }); }
});

test("CLI adapters consume the official identity shapes, reject ambiguous tenants, and pin Sentry host", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-schema-")), prior = process.env.PATH;
  const response = join(home, "response.json");
  const fixtures = [
    ["hubspot", "hubspot", "  User: jane@example.com\n  Portal: 12345678\nScopes: crm.objects.contacts.read"],
    ["jira", "acli", "✓ Authenticated\n  Site: example.atlassian.net\n  Email: jane@example.com\n  Authentication Type: oauth"],
    ["salesforce", "sf", { status: 0, result: { statusCode: 200, body: { organization_id: "00D1", user_id: "0051", preferred_username: "jane@example.com" } } }],
    ["supabase", "supabase", { id: "user-uuid", email: "jane@example.com", username: "jane" }],
    ["feishu", "lark-cli", { brand: "feishu", appId: "cli_a", identities: { user: { available: true, verified: true, openId: "ou_a", userName: "Jane" } } }],
    ["sentry", "sentry", { id: "123", email: "jane@example.com" }],
    ["cloudflare", "wrangler", { loggedIn: true, authType: "Account API Token", accounts: [{ id: "account-1", name: "Account" }] }],
  ] as const;
  try {
    process.env.PATH = `${home}:${prior}`;
    for (const [serviceId, binary, payload] of fixtures) {
      await startService(home, serviceId);
      writeFileSync(response, typeof payload === "string" ? payload : JSON.stringify(payload));
      writeFileSync(join(home, binary), `#!${process.execPath}\nif(${JSON.stringify(serviceId)}==='sentry'&&(process.env.SENTRY_HOST!=='https://sentry.io'||process.env.SENTRY_URL!=='https://sentry.io'))process.exit(2); process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(response)}));`, { mode: 0o755 });
      const connected = await connectCli(home, { serviceId, displayName: serviceId });
      assert.equal(connected.connection.state, "connected", serviceId);
      await inspectCliConnection(home, connected.connection.connection_id);
    }
    const organizations = join(home, "organizations.json");
    writeFileSync(join(home, "sentry"), `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "auth whoami --json --fresh") console.log(JSON.stringify({type:"org-auth-token",organization:"work",id:"not-the-organization"}));
else if (args === "org list --json --fresh") process.stdout.write(require("node:fs").readFileSync(${JSON.stringify(organizations)}));
else process.exit(1);`, { mode: 0o755 });
    writeFileSync(organizations, JSON.stringify([{ slug: "other", id: "1" }, { slug: "work", id: "2" }]));
    const org = await connectCli(home, { serviceId: "sentry", displayName: "Organization" });
    assert.equal(org.connection.account_label, "work");
    writeFileSync(organizations, JSON.stringify([{ slug: "work", id: "1" }]));
    await assert.rejects(inspectCliConnection(home, org.connection.connection_id), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-changed" });
    writeFileSync(organizations, "[]");
    await assert.rejects(inspectCliConnection(home, org.connection.connection_id), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-identity" });
    writeFileSync(response, JSON.stringify({ loggedIn: true, authType: "API Token", accounts: [{ id: "account-1", name: "Account" }] }));
    await assert.rejects(connectCli(home, { serviceId: "cloudflare", displayName: "Ambiguous" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.cli-identity" });
  } finally { process.env.PATH = prior; rmSync(home, { recursive: true, force: true }); }
});

// C-02: Feishu names its page cursors and document ids `*_token`. They are data; a real credential field or shape still refuses the whole response.
test("C-02 a CLI response passes page cursors and document ids, and is refused whole when it holds a credential", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-response-")), prior = process.env.PATH;
  const identity = join(home, "identity.json"), response = join(home, "response.json");
  await startService(home, "feishu");
  writeFileSync(identity, JSON.stringify({ brand: "feishu", appId: "cli_a", identities: { user: { available: true, verified: true, openId: "ou_a", userName: "Ada" } } }));
  writeFileSync(join(home, "lark-cli"), `#!/bin/sh\nif [ "$1" = api ]; then cat '${response}'; elif [ "$1" = auth ]; then cat '${identity}'; else echo '[]'; fi\n`, { mode: 0o755 });
  process.env.PATH = `${home}:${prior}`;
  try {
    const { connection } = await connectCli(home, { serviceId: "feishu", displayName: "Ada" });
    const { fetchImpl } = await cliConnectionApi(home, connection.connection_id, "feishu");
    const read = (data: unknown) => {
      writeFileSync(response, JSON.stringify({ ok: true, data: { code: 0, data } }));
      return fetchImpl("https://open.feishu.cn/open-apis/im/v1/chats");
    };
    const document = "Pi3idVfUzoqpmHxd3qLcZfmFnPc", cursor = "eVQrYzJBNDNONlk4VFZBZVlSdzlKdFJ4bVVHVQ==";
    const passes: Record<string, unknown> = {
      "a second page of chats": { items: [{ chat_id: "oc_1", name: "Team" }], has_more: true, page_token: cursor },
      "a last page": { items: [], has_more: false, page_token: "" },
      "a wiki node": { node: { space_id: "7", node_token: document, obj_token: document, obj_type: "docx", parent_node_token: "", origin_node_token: document } },
      "a drive listing": { files: [{ token: document, name: "Plan", type: "docx", parent_token: document, url: "https://example.feishu.cn/docx/x" },
        { token: document, name: "Link", type: "shortcut", shortcut_info: { target_type: "docx", target_token: document } }], has_more: true, next_page_token: "7037002132" },
      "a document with a cover": { document: { document_id: document, title: "Notes", cover: { token: document, offset_ratio_x: 0, offset_ratio_y: 0.5 } } },
      "a document image": { items: [{ block_type: 27, image: { token: document, width: 800, height: 600 } }], has_more: false },
      "file and folder ids": { file_token: document, folder_token: document },
    };
    for (const [name, data] of Object.entries(passes)) assert.deepEqual((await (await read(data)).json() as { data: unknown }).data, data, name);

    // Made-up values, put together here so that no file holds something shaped like a credential.
    const made = "fixture-value-" + "1".repeat(5), shaped = (prefix: string, length: number) => prefix + "0a1B".repeat(length).slice(0, length);
    const refused: Record<string, unknown> = {
      ...Object.fromEntries(["access_token", "refresh_token", "id_token", "tenant_access_token", "app_access_token", "user_access_token", "accessToken",
        "client_secret", "app_secret", "secret", "password", "cookie", "set-cookie", "authorization", "private_key", "api_key", "credentials", "session",
        // Not known to be a reference, so it stays refused.
        "token", "app_token", "session_token", "csrf_token", "sync_token", "next_token"].map(key => [key, { [key]: made }])),
      "a credential beside a cursor": { page_token: cursor, has_more: true, access_token: made },
      "a credential inside a listed file": { files: [{ token: document, type: "docx", extra: { refresh_token: made } }] },
      "a bearer token record": { token: made, type: "bearer" },
      "a named token": { token: made, name: "Deploy key" },
      "a cursor that holds a record": { page_token: { access_token: made } },
      "a cursor that holds JSON text": { page_token: JSON.stringify({ access_token: made }) },
      "a reference name inside a credential": { credentials: { page_token: made } },
      "a Feishu user token under a cursor's name": { page_token: shaped("u-", 30) },
      "a Feishu tenant token under a document's name": { obj_token: shaped("t-", 40) },
      "a GitHub token under a cursor's name": { page_token: shaped("ghp_", 36) },
      "a signed token under a document's name": { file_token: [shaped("eyJ", 17), shaped("eyJ", 24), shaped("", 20)].join(".") },
      "a bearer header in text": { items: [{ name: "Authorization: Bearer fixture-credential" }] },
    };
    for (const [name, data] of Object.entries(refused))
      await assert.rejects(read(data), error => error instanceof ConnectorCliError && error.message === "CLI response contains credentials", name);
  } finally { process.env.PATH = prior; rmSync(home, { recursive: true, force: true }); }
});

test("CLI login uses a real PTY and never returns echoed interactive credentials", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-pty-")), prior = process.env.PATH;
  await startService(home, "github");
  writeFileSync(join(home, "gh"), `#!${process.execPath}\nprocess.stdin.setRawMode(true); process.stdout.write('Enter value:'); process.stdin.on('data', data=>{ process.stdout.write(data); if(data.includes(13)||data.includes(10))process.exit(0); });`, { mode: 0o755 });
  process.env.PATH = `${home}:${prior}`;
  let jobId: string | undefined;
  try {
    jobId = (await startCliLogin(home, "github")).job_id;
    const submitted = "interactive-secret-for-test";
    for (let attempt = 0; attempt < 100 && !cliLoginJob(home, jobId).output.includes("Enter value:"); attempt++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(cliLoginJob(home, jobId).output, /Enter value:/u);
    cliLoginJob(home, jobId, submitted);
    let result = cliLoginJob(home, jobId);
    for (let attempt = 0; attempt < 50 && result.status === "running"; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20)); result = cliLoginJob(home, jobId);
      assert.equal(result.output.includes(submitted), false);
    }
    assert.equal(result.status, "succeeded");
  } finally { if (jobId) cliLoginJob(home, jobId, undefined, true); process.env.PATH = prior; rmSync(home, { recursive: true, force: true }); }
});

// RAC-2415: a package may declare the service id `constructor` (SDK SERVICE_ID allows it); a prototype member is not a CLI this Host
// knows. Through the public prepare action the refusal is the same one an unregistered service gets, not what the prototype answered.
// D5-04: a desktop Host opened from Finder has a short PATH; a client installed with Homebrew or only on the login PATH is still found,
// on the same search path sessions use. The pin replaces both, so a test or an isolated trial meets none of this machine's clients.
test("D5-04 a CLI the Host's own PATH misses but the Home's search path reaches counts as installed; the pin replaces both", async t => {
  const person = mkdtempSync(join(tmpdir(), "molis-cli-search-")), bin = join(person, ".local", "bin"), empty = join(person, "empty-path");
  const prior = { HOME: process.env.HOME, PATH: process.env.PATH, pin: process.env[HOST_SEARCH_PATH_ENV] };
  t.after(() => {
    for (const [key, value] of [["HOME", prior.HOME], ["PATH", prior.PATH], [HOST_SEARCH_PATH_ENV, prior.pin]] as const)
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(person, { recursive: true, force: true });
  });
  mkdirSync(bin, { recursive: true }); mkdirSync(empty);
  for (const name of ["molis-d504-only-at-home", "gh"]) writeFileSync(join(bin, name), "#!/bin/sh\n", { mode: 0o755 });
  delete process.env[HOST_SEARCH_PATH_ENV];
  process.env.HOME = person; process.env.PATH = empty;
  assert.equal(resolveLocalExecutable("molis-d504-only-at-home", hostSearchPathNow()), join(bin, "molis-d504-only-at-home"), "a status read finds it");
  assert.equal(resolveLocalExecutable("molis-d504-only-at-home", await hostSearchPath()), join(bin, "molis-d504-only-at-home"), "a check or a start finds it");
  assert.equal((await hostSearchPath("relative-bin:.")).split(":").some(entry => !entry.startsWith("/")), false, "only absolute directories are searched (C-06)");

  process.env[HOST_SEARCH_PATH_ENV] = empty;
  assert.equal(resolveLocalExecutable("molis-d504-only-at-home", await hostSearchPath()), null, "the pin replaces the Home's search path");
  assert.equal(cliAvailability(builtinIntegrationDeclarations().connectionService("github")).state, "missing_program");
  process.env[HOST_SEARCH_PATH_ENV] = bin;
  assert.equal(cliAvailability(builtinIntegrationDeclarations().connectionService("github")).state, "ready");
});

// D5-04: the person's check runs the client once per Home and client at a time; a caller that leaves stops only its own wait, and the
// client is stopped only when every caller has gone, after which the next check starts afresh.
test("D5-04 concurrent checks of one client share one run; leaving stops only the caller's wait", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-cli-once-")), bin = join(home, "bin"), calls = join(home, "calls.log");
  await startService(home, "github");
  const prior = process.env[HOST_SEARCH_PATH_ENV];
  t.after(() => { if (prior === undefined) delete process.env[HOST_SEARCH_PATH_ENV]; else process.env[HOST_SEARCH_PATH_ENV] = prior; rmSync(home, { recursive: true, force: true }); });
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(calls)},'run\\n'); setTimeout(() => process.stdout.write('gh version 2.0.0'), 200);`, { mode: 0o755 });
  process.env[HOST_SEARCH_PATH_ENV] = bin;
  const ran = () => existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean).length : 0;
  const caller = (signal?: AbortSignal): ActionCallContext => ({ actor_id: "user-1", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [],
    ...(signal ? { signal } : {}) });

  const [first, second] = await Promise.all([checkCli(home, "github", caller()), checkCli(home, "github", caller())]);
  assert.deepEqual([first.state, first.version, second.version], ["ready", "gh version 2.0.0", "gh version 2.0.0"]);
  assert.equal(ran(), 1, "two checks at once run the client once");

  const leaving = new AbortController();
  const left = checkCli(home, "github", caller(leaving.signal)), staying = checkCli(home, "github", caller());
  leaving.abort(new Error("left"));
  await assert.rejects(left, /left/u);
  assert.equal((await staying).version, "gh version 2.0.0", "the caller still waiting gets the answer");
  assert.equal(ran(), 2);

  const gone = new AbortController(), abandoned = checkCli(home, "github", caller(gone.signal));
  gone.abort(new Error("gone"));
  await assert.rejects(abandoned, /gone/u);
  assert.equal((await checkCli(home, "github", caller())).version, "gh version 2.0.0", "a check after everyone left starts afresh");
  await assert.rejects(checkCli(home, "github", caller(AbortSignal.abort(new Error("already")))), /already/u, "a caller already cancelled starts nothing");
});

test("RAC-2415 a service id that names a prototype member is no CLI this Host knows", async t => {
  const f = await openTestHome(t), actions = f.host.homeActionClient();
  const caller: ActionCallContext = { actor_id: "user-1", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: ["connectors:management:write"] };
  const refusal = async (service_id: string) => {
    const error = await actions.invoke(caller, connectorCliActions.prepare, { service_id, display_name: "Prototype", version: "1.2.3" })
      .then(() => null, (failure: unknown) => failure);
    assert.ok(error instanceof ActionError, `a refusal, not ${String(error)}`);
    return { code: error.code, text_key: error.text_key, message: error.message };
  };
  const missing = await refusal("no-such-service");
  assert.equal(missing.code, "connector.connection.invalid", "an unconfigured CLI is refused by the setup rules, not by what the prototype answered");
  assert.equal(missing.text_key, "workbench.connectors.error.cli-unavailable");
  assert.deepEqual(await refusal("constructor"), missing);
  assert.deepEqual(await refusal("__proto__"), missing);
});

// RAC-2730: the CLIs the Host knows are the table's own keys, never a name from Object.prototype; the old lookup answered `Object` for
// "constructor" and the status entry then failed with a TypeError instead of "no configured CLI".
test("RAC-2730 a service id that names a prototype member is not a configured CLI", () => {
  const refusal = (service: string): unknown => {
    try { cliAvailability(builtinIntegrationDeclarations().connectionService(service)); return null; } catch (error) { return error; }
  };
  const missing = refusal("no-such-service");
  assert.ok(missing instanceof ConnectorCliError, "an unregistered service is refused by the CLI table");
  assert.equal(missing.code, "connector.connection.invalid");
  assert.equal(missing.text_key, "workbench.connectors.error.cli-unavailable");
  for (const service of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const error = refusal(service);
    assert.ok(error instanceof ConnectorCliError,
      `${service} is refused as a missing CLI, not ${error instanceof Error ? error.constructor.name : String(error)}`);
    assert.equal(error.code, missing.code);
    assert.equal(error.text_key, missing.text_key);
    assert.equal(error.message, missing.message, `${service} gets the same answer as a service that is not configured`);
  }
});

// BL-983: the connection-methods entry asks the CLI table by its own keys too. A plugin service named after a prototype member with a
// `cli` guide is shown as the guide says, not offered an in-app CLI sign-in whose availability check then throws.
test("BL-983 a connection service named after a prototype member is offered no in-app CLI sign-in", () => {
  for (const service_id of ["constructor", "toString", "hasOwnProperty"]) {
    const methods = connectorMethodsOf({ owner: "0420c694-8c8b-4234-8a69-735df17e0c58", word: () => "Use its CLI",
      declaration: { service_id, auth: { methods: [] }, guides: [{ kind: "cli", support: "external", note: "n", links: [] }] } } as never);
    assert.deepEqual(methods.map(method => [method.kind, method.support, Object.hasOwn(method, "cli")]), [["cli", "external", false]], service_id);
  }
});
