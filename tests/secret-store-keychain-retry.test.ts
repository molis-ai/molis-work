import { judgmentModelStatus } from "@molis-ai/molis-work-service-models";
import {trialAccountConfig} from '../examples/personal-trial-tools/mock-auth.mjs';
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createFileSecretStore, createLazyFileSecretStore, openBaselineHomeSqlite, resetSecretStoreCache, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { JUDGMENT_MODEL_SETTING, type ModelChoice } from "@molis-ai/molis-work-contracts/services/models";
import { keepModelSetting } from "./fixtures/model-settings.js";
import { CONNECTORS_BASELINE } from "@molis-ai/molis-work-service-connectors/testing";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { functionsActions } from "@molis-ai/molis-work-module-judgment-rules";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { createMolisWorkWebServer } from "../apps/desktop/launchers/web/server.js";

// All Keychain calls resolve to this test executable. PATH contains no system
// directories, so these tests cannot reach the user's real `security` program.
async function withKeychainFixture(run: (fixture: { home: string; root: string; calls: () => string[]; allow: () => void }) => void | Promise<void>, mode: string, initializeHome = false) {
  const root = mkdtempSync(join(tmpdir(), "molis-keychain-retry-"));
  const home = join(root, "home"), bin = join(root, "bin"), calls = join(root, "calls");
  const old = { PATH: process.env.PATH, MOLIS_WORK_SECRET_BACKEND: process.env.MOLIS_WORK_SECRET_BACKEND,
    MOLIS_WORK_ENCRYPTION_KEY: process.env.MOLIS_WORK_ENCRYPTION_KEY };
  const fixtureKey = Buffer.alloc(32, 19).toString("base64");
  const installFake = (behavior: string) => writeFileSync(join(bin, "security"),
    `#!/bin/sh\nprintf '%s\\n' "$1" >> '${calls}'\n${behavior}\n`, { mode: 0o700 });
  mkdirSync(bin);
  try {
    process.env.PATH = bin;
    process.env.MOLIS_WORK_SECRET_BACKEND = "env";
    process.env.MOLIS_WORK_ENCRYPTION_KEY = fixtureKey;
    resetSecretStoreCache();
    if (initializeHome) {
      // This scenario creates a current Home before adding locked credentials; it is not an unadopted old Home.
      const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, functions: {} });
      await host.close();
    }
    runWithMolisWorkHome(home, () => createFileSecretStore().put("fixture", "original credential"));
    const file = join(home, "security", "secrets.json");
    const persisted = JSON.parse(readFileSync(file, "utf8"));
    persisted.backend = "keychain+aes-gcm";
    writeFileSync(file, JSON.stringify(persisted));
    resetSecretStoreCache();
    process.env.MOLIS_WORK_ENCRYPTION_KEY = "";
    process.env.MOLIS_WORK_SECRET_BACKEND = "keychain";
    installFake(mode);
    await run({ root, home, calls: () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [],
      allow: () => installFake(`printf '%s\\n' '${fixtureKey}'`) });
  } finally {
    resetSecretStoreCache();
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

for (const [reason, behavior] of [
  ["denied", "exit 36"],
  ["cancelled", "exit 128"],
  ["invalid key", "printf '%s\\n' 'not-a-master-key'"],
] as const) {
  test(`Keychain ${reason} stops repeated access without modifying credentials and recovers in a fresh process`,
    { skip: process.platform !== "darwin" }, () => withKeychainFixture(({ home, calls, allow }) => {
      const file = join(home, "security", "secrets.json"), before = readFileSync(file);
      for (let i = 0; i < 8; i++) {
        assert.throws(() => runWithMolisWorkHome(home, createFileSecretStore), /Automatic retries are stopped.*restart Molis Work/u);
      }
      assert.deepEqual(calls(), ["find-generic-password"]);
      assert.deepEqual(readFileSync(file), before);
      assert.equal(existsSync(join(home, "security", "secrets.key")), false);
      allow();
      assert.throws(() => runWithMolisWorkHome(home, createFileSecretStore), /Automatic retries are stopped/u,
        "even later requests do not silently reopen an authorization dialog");
      assert.equal(calls().length, 1);
      const storage = new URL("../packages/storage/dist/index.js", import.meta.url).href;
      const output = execFileSync(process.execPath, ["--input-type=module", "-e",
        `import { createFileSecretStore, runWithMolisWorkHome } from ${JSON.stringify(storage)};
         const store = runWithMolisWorkHome(${JSON.stringify(home)}, createFileSecretStore);
         console.log(JSON.stringify({backend:store.backend().kind, readable:store.get('fixture') === 'original credential'}));`],
      { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] });
      assert.deepEqual(JSON.parse(output), { backend: "keychain+aes-gcm", readable: true });
      assert.deepEqual(calls(), ["find-generic-password", "find-generic-password"]);
      assert.deepEqual(readFileSync(file), before);
    }, behavior));
}

test("S-12 RAC-104-B2b-01: an empty Keychain vault keeps its original backend for normal reopening",
  { skip: process.platform !== "darwin" }, () => withKeychainFixture(({ home, root, allow }) => {
    allow();
    runWithMolisWorkHome(home, () => createFileSecretStore().delete("fixture"));
    const file = join(home, "security", "secrets.json"), before = readFileSync(file);
    assert.deepEqual(JSON.parse(before.toString()).entries, {});
    process.env.MOLIS_WORK_SECRET_BACKEND = "file";
    resetSecretStoreCache();
    assert.equal(runWithMolisWorkHome(home, () => createFileSecretStore().backend().kind), "keychain+aes-gcm");
    assert.deepEqual(readFileSync(file), before); assert.equal(existsSync(join(home, "security", "secrets.key")), false);
    // The only PATH directory now has no security executable: neither a system lookup nor a replacement key is possible.
    rmSync(join(root, "bin", "security")); resetSecretStoreCache();
    // S-12 RAC-104-B2b-07: a fresh environment value cannot replace the vault's recorded Keychain backend.
    process.env.MOLIS_WORK_ENCRYPTION_KEY = Buffer.alloc(32, 31).toString("base64");
    assert.throws(() => runWithMolisWorkHome(home, createFileSecretStore), /Keychain/u);
    assert.throws(() => runWithMolisWorkHome(home, createFileSecretStore), /original Keychain item.*HOME-DATA\.md/u);
    assert.deepEqual(readFileSync(file), before); assert.equal(existsSync(join(home, "security", "secrets.key")), false);
  }, "exit 36"));

test("Keychain failure does not block another Home or cache ordinary environment-key failures", { skip: process.platform !== "darwin" }, async () => {
  await withKeychainFixture(({ root, home, calls }) => {
    assert.throws(() => runWithMolisWorkHome(home, createFileSecretStore), /Keychain/u);
    const otherHome = join(root, "other-home");
    process.env.MOLIS_WORK_SECRET_BACKEND = "file";
    const store = runWithMolisWorkHome(otherHome, createFileSecretStore);
    store.put("other", "other credential");
    assert.equal(store.get("other"), "other credential");
    assert.equal(store.backend().kind, "aes-gcm-file");
    assert.deepEqual(calls(), ["find-generic-password"]);
    const envHome = join(root, "env-home"), key = Buffer.alloc(32, 27).toString("base64");
    process.env.MOLIS_WORK_ENCRYPTION_KEY = key;
    runWithMolisWorkHome(envHome, createFileSecretStore).put("env", "env credential");
    resetSecretStoreCache();
    process.env.MOLIS_WORK_ENCRYPTION_KEY = "";
    assert.throws(() => runWithMolisWorkHome(envHome, createFileSecretStore), /encryption key is unavailable/u);
    process.env.MOLIS_WORK_ENCRYPTION_KEY = key;
    assert.equal(runWithMolisWorkHome(envHome, createFileSecretStore).get("env"), "env credential");
    assert.deepEqual(calls(), ["find-generic-password"]);
  }, "exit 36");
});

test("a new master key reaches the Keychain on standard input, never as an argument, and a refused one falls back to the key file",
  { skip: process.platform !== "darwin" }, () => withKeychainFixture(({ root }) => {
    process.env.MOLIS_WORK_ENCRYPTION_KEY = "";
    const seen = join(root, "seen"), item = join(root, "item"), bin = join(root, "bin", "security");
    // Finds the item once it is there; `-i` runs the command it reads, as add-only as the real one.
    const install = (add: string) => writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> '${seen}'
case "$1" in
  -i) read -r line; printf '%s\\n' "$line" > '${root}/line'; set -- $line; [ ! -e '${item}' ] || exit 45; ${add} ;;
  find-generic-password) [ -e '${item}' ] || exit 44; while read -r key; do printf '%s\\n' "$key"; done < '${item}' ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    install(`printf '%s\\n' "$7" > '${item}'`);
    resetSecretStoreCache();
    const home = join(root, "new-home");
    const store = runWithMolisWorkHome(home, createFileSecretStore);
    store.put("fixture", "credential");
    assert.equal(store.backend().kind, "keychain+aes-gcm");
    const key = readFileSync(item, "utf8").trim();
    assert.equal(Buffer.from(key, "base64").length, 32);
    assert.equal(readFileSync(join(root, "line"), "utf8").trim(),
      `add-generic-password -a install-master-key -s com.molis.work.feed.secretstore -w ${key} -T /usr/bin/security`);
    assert.equal(readFileSync(seen, "utf8").includes(key), false, "no argument carries the key");
    resetSecretStoreCache();
    assert.equal(runWithMolisWorkHome(home, createFileSecretStore).get("fixture"), "credential");

    rmSync(item);
    install("exit 1");
    resetSecretStoreCache();
    const other = join(root, "refused-home");
    assert.equal(runWithMolisWorkHome(other, createFileSecretStore).backend().kind, "aes-gcm-file");
  }, "exit 44"));

test("lazy credentials preserve their Home and only unlock an existing credential", { skip: process.platform !== "darwin" }, () =>
  withKeychainFixture(({ home, root, calls, allow }) => {
    const lazy = runWithMolisWorkHome(home, createLazyFileSecretStore);
    const file = join(home, "security", "secrets.json"), before = readFileSync(file);
    assert.equal(lazy.get("not-configured"), null);
    assert.deepEqual(calls(), []);
    allow();
    runWithMolisWorkHome(join(root, "wrong-home"), () => {
      assert.equal(lazy.get("fixture"), "original credential");
      assert.equal(lazy.createIfAbsent("new", "new credential"), true);
      assert.equal(lazy.createIfAbsent("new", "must not replace"), false);
      assert.equal(lazy.get("new"), "new credential");
      lazy.put("new", "updated");
      assert.equal(lazy.get("new"), "updated");
      assert.equal(lazy.deleteIfPresent("new"), true);
      assert.equal(lazy.deleteIfPresent("new"), false);
      lazy.put("delete-me", "temporary");
      lazy.delete("delete-me");
      assert.equal(lazy.get("delete-me"), null);
      assert.equal(lazy.backend().kind, "keychain+aes-gcm");
    });
    assert.equal(existsSync(join(root, "wrong-home")), false);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).entries.fixture, JSON.parse(before.toString()).entries.fixture);
    assert.deepEqual(calls(), ["find-generic-password"]);
  }, "exit 36"));

test("an automatic writer refused the Keychain neither asks for it nor waits for the credential lock", { skip: process.platform !== "darwin" }, () =>
  withKeychainFixture(({ home, root, calls, allow }) => {
    allow();
    const automatic = createLazyFileSecretStore(home, { keychain: "cached" });
    const holder = new DatabaseSync(join(home, "security", "secrets.lock.sqlite"));
    try {
      holder.exec("BEGIN IMMEDIATE");
      // With the lock held elsewhere, a refusal that took it first would say the database is locked, and only after five seconds.
      assert.throws(() => automatic.get("fixture"), /explicit credential operation/u);
      assert.throws(() => automatic.createIfAbsent("new", "value"), /explicit credential operation/u);
      const fresh = createLazyFileSecretStore(join(root, "new-home"), { keychain: "cached" });
      assert.throws(() => fresh.createIfAbsent("new", "value"), /explicit credential operation/u);
      assert.equal(existsSync(join(root, "new-home")), false, "nothing is made in a Home without credentials");
      holder.exec("ROLLBACK");
    } finally { holder.close(); }
    assert.deepEqual(calls(), []);
    assert.equal(createLazyFileSecretStore(home).get("fixture"), "original credential");
    assert.equal(automatic.get("fixture"), "original credential", "once the person's own operation has unlocked it, it is used");
  }, "exit 36"));

/** Which model judges is the person's own setting; saving it unlocks nothing. */
function pickJudge(home: string, selection: ModelChoice) {
  keepModelSetting(home, JUDGMENT_MODEL_SETTING, selection);
}

test("QEA-88 Functions local reads work with locked Keychain across Host, HTTP and fresh MCP processes; invocation still requires credentials",
  { skip: process.platform !== "darwin" }, t => withKeychainFixture(async ({ home, calls }) => {
    const file = join(home, "security", "secrets.json");
    const sealed = JSON.parse(readFileSync(file, "utf8"));
    // The two services that can judge (124-3a): the default text model and TypeSafe. Both are saved without unlocking anything: each key
    // is the sealed fixture, and each address is this listener, so a question that left the Host would be counted.
    let providerCalls = 0;
    const provider = createServer((_request, response) => { providerCalls++; response.writeHead(500); response.end(); });
    await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
    // A failed child startup also has to release the listener, before the web Host even exists.
    t.after(() => new Promise<void>(resolve => { provider.close(() => resolve()); provider.closeAllConnections(); }));
    const providerAddress = provider.address();
    assert.ok(providerAddress && typeof providerAddress === "object");
    const providerOrigin = `http://127.0.0.1:${providerAddress.port}`;
    const services = [
      { provider_id: "text", api_format: "openai-chat-completions", connection_id: "11111111-1111-4111-8111-111111111111" },
      { provider_id: "typesafe", api_format: "typesafe", connection_id: "22222222-2222-4222-8222-222222222222" },
    ] as const;
    const credentialRef = (id: string) => `connector-connection:${id}:token`;
    for (const service of services) sealed.entries[credentialRef(service.connection_id)] = sealed.entries.fixture;
    writeFileSync(file, JSON.stringify(sealed));
    // The connectors tables live in `home/home.db` (SLIM-05).
    const connectors = openBaselineHomeSqlite(home, "home", CONNECTORS_BASELINE);
    try {
      const at = new Date().toISOString();
      for (const service of services) connectors.prepare(`INSERT INTO connector_connections (connection_id,service_id,display_name,account_label,auth_method,credential_ref,
        refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at) VALUES (?,'model-api',?,NULL,'token',?,NULL,NULL,'managed',NULL,?,?,?)`)
        .run(service.connection_id, service.provider_id, credentialRef(service.connection_id), at, at, at);
    } finally { connectors.close(); }
    withConnectorConnections(home, store => { for (const service of services) store.assertTarget(service.connection_id, "model-api", providerOrigin); });
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    try {
      for (const service of services) catalog.models.upsert({ provider_id: service.provider_id, display_name: service.provider_id, api_format: service.api_format,
        base_url: `${providerOrigin}/v1`, credential_ref: credentialRef(service.connection_id), prompt_cache: "off", models: [{ model_id: `${service.provider_id}-model`, enabled: true }] });
    } finally { catalog.close(); }
    const before = readFileSync(file);
    assert.deepEqual(calls(), [], "fixture has not used Keychain");
    const live = withFunctionsService(home, service => {
      const draft = service.createChoice({ name: "无需凭据浏览的函数", function_key: "lazy_keychain" });
      return service.update(draft.id, { instructions: "Choose yes", criteria: [{ key: "yes", description: "yes" }, { key: "no", description: "no" }] });
    });
    assert.equal(withFunctionsService(home, service => service.summaries()).some(row => row.function_key === live.function_key), true);
    assert.deepEqual(calls(), [], "listing published rules must not use Keychain");
    assert.ok(withFunctionsService(home, service => service.list().length > 0));
    assert.deepEqual(calls(), [], "local rule metadata leaves the Keychain locked");

    const hostUrl = new URL("../apps/local-host/src/project-host.ts", import.meta.url).href;
    const script = `import { functionsActions } from '@molis-ai/molis-work-module-judgment-rules';
      import { MolisWorkLocalHost } from ${JSON.stringify(hostUrl)};
      import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
      const host = new MolisWorkLocalHost({homeDirectory:${JSON.stringify(home)},functions:{env:{}}});
      const actions = bindActionClient(host.homeActionClient(),
        () => ({actor_id:'keychain-child-test',project_id:null,audience:'mcp', principal: { kind: "mcp_client", client_id: 'keychain-child-test' },permissions:['functions:invoke']}));
      const listed = await actions.invoke(functionsActions.list, {});
      const described = await actions.invoke(functionsActions.describe, {function_key:'lazy_keychain'});
      console.log(JSON.stringify({listed:listed.functions.some(row=>row.function_key==='lazy_keychain'),name:described.function.name}));
      await host.close();`;

    // Each child compiles the Host from source and opens it: on a loaded CI Mac that alone has taken over 20 s.
    for (let i = 0; i < 3; i++) {
      const result = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script],
        { encoding: "utf8", timeout: 90_000, stdio: ["ignore", "pipe", "pipe"] });
      assert.deepEqual(JSON.parse(result), { listed: true, name: live.name });
    }
    // W2-10: the served Home and credential-refusal action share one execution Host.
    const actionHost = new MolisWorkLocalHost({ homeDirectory: home });
    // This already-selected Home owns the fixture credentials; the same production business core must reach its actual Keychain refusal.
    const server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: actionHost, controlToken: "keychain-fixture-control-0123456789" });
    try {
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const origin = `http://127.0.0.1:${address.port}`;
      for (const route of ["/api/functions", "/api/functions/published"]) {
        const response = await fetch(origin + route);
        assert.equal(response.status, 200, route);
        assert.match(await response.text(), /lazy_keychain/u);
      }
      const actions = bindActionClient(actionHost.homeActionClient(),
        () => ({ actor_id: "test", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "test" }, permissions: ["functions:invoke"] }));
      // BL-081 ②: the by-key HTTP describe was deleted; the same read goes through the Functions action.
      assert.match(JSON.stringify(await actions.invoke(functionsActions.describe, { function_key: live.function_key })), /lazy_keychain/u);
      assert.deepEqual(calls(), [], "HTTP and all independent MCP reads, including child Host close, must leave Keychain untouched");
      const observation = bindActionClient(actionHost.homeActionClient(),
        () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }));
      const recorded = await observation.invoke(observationActions.recordsQuery, { project_id: null, entry: "mcp", actor_id: "keychain-child-test" });
      const childReads = recorded.records.filter(row => [functionsActions.list.capability_id, functionsActions.describe.capability_id].includes(String(row.detail.action)));
      assert.equal(childReads.length, 6, "all six calls from the closed children retain their own metadata");
      assert.ok(childReads.every(row => row.evidence.length === 2 && row.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "not_obtained")));
      const coverage = await observation.invoke(observationActions.coverageGet, { project_id: null });
      assert.ok(coverage.gaps.some(gap => gap.state === "unavailable" && gap.reason === "evidence_key"));
      assert.deepEqual(calls(), [], "reading metadata and gaps does not ask to unlock evidence");
      // Whichever service judges, the Host resolves its key first: the refusal names the Keychain, asks once in all and sends nothing.
      for (const service of services) {
        pickJudge(home, { provider_id: service.provider_id, model_id: `${service.provider_id}-model` });
        assert.equal(judgmentModelStatus(home).current?.provider_id, service.provider_id);
        for (let i = 0; i < 3; i++) await assert.rejects(() => actions.invoke(functionsActions.invoke, { function_key: live.function_key, input: "needs actual credential" }), (error: unknown) => {
          assert.match(String(error), /Keychain/u, service.provider_id);
          assert.equal((error as ActionError).text_key, "workbench.model-provider-setup.error.keychain-stopped", "the person is told it is the Keychain, not that the service failed");
          return true;
        });
        assert.equal(providerCalls, 0, service.provider_id);
        assert.deepEqual(calls(), ["find-generic-password"], service.provider_id);
      }
      assert.match(JSON.stringify(await actions.invoke(functionsActions.describe, { function_key: live.function_key })), /lazy_keychain/u);
      assert.equal((await fetch(origin + "/api/functions")).status, 200, "local work remains available after authentication fails");
      assert.deepEqual(readFileSync(file), before);
      assert.equal(existsSync(join(home, "security", "secrets.key")), false);
    } finally {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await actionHost.close();
      assert.deepEqual(calls(), ["find-generic-password"], "automatic flush does not add an unlock attempt after the real invocation refused");
    }
  }, "exit 36", true));

// ASR-02's refusal is the shared account-service error (common.error.account-service-unavailable), whichever shipped language the Host speaks.
const accountServiceUnavailable = ["zh", "en", "ja"].map(locale =>
  JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")).messages["common.error.account-service-unavailable"] as string);

test("ASR-02 installation first login refuses locked Keychain without anonymous fallback or repeated unlock prompts",
  { skip: process.platform !== "darwin" }, () => withKeychainFixture(async ({ home, calls }) => {
    const file=join(home,"security","secrets.json"),before=readFileSync(file),token="keychain-first-login-control-0123456789";
    const previous={MOLIS_WORK_ACCOUNT_CONFIG:process.env.MOLIS_WORK_ACCOUNT_CONFIG};
    const server=createMolisWorkWebServer({homeDirectory:home,controlToken:token});
    try{
      await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const address=server.address();assert.ok(address&&typeof address==="object");const origin=`http://127.0.0.1:${address.port}`;
      // The login callback is pinned to the configured product origin (#3136), so configure this server's own origin to reach the Keychain.
      process.env.MOLIS_WORK_ACCOUNT_CONFIG=JSON.stringify({...trialAccountConfig("https://auth.example.test",origin),environmentKind:"TEST"});
      for(let attempt=0;attempt<3;attempt++){
        const response=await fetch(origin+"/api/personal/login",{method:"POST",headers:{Origin:origin,"content-type":"application/json","x-molis-work-control-token":token,"x-molis-work-idempotency-key":"locked-first-login-"+attempt},body:"{}"});
        assert.equal(response.status,503,"credential failure remains a failed real installation login");assert.ok(accountServiceUnavailable.includes((await response.json()).error),"the refusal is the account-service-unavailable word, in the Host's language");
      }
      assert.equal((await fetch(origin+"/api/functions")).status,401,"credential failure never selects an anonymous editable Home");
      assert.deepEqual(calls(),["find-generic-password"]);assert.deepEqual(readFileSync(file),before);assert.equal(existsSync(join(home,"security","secrets.key")),false);
    }finally{
      if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));for(const[key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  },"exit 36",true));

// The Keychain item is shared by every Home on this machine, so a Home without Keychain ciphertext never deletes
// or replaces it: another Home's secrets may depend on the key it holds.
async function withFreshHomeKeychain(behavior: string, run: (fixture: { home: string; calls: () => string[] }) => void | Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "molis-keychain-fresh-"));
  const home = join(root, "home"), bin = join(root, "bin"), calls = join(root, "calls");
  const old = { PATH: process.env.PATH, MOLIS_WORK_SECRET_BACKEND: process.env.MOLIS_WORK_SECRET_BACKEND,
    MOLIS_WORK_ENCRYPTION_KEY: process.env.MOLIS_WORK_ENCRYPTION_KEY };
  mkdirSync(bin);
  writeFileSync(join(bin, "security"), `#!/bin/sh\ncalls='${calls}'\nprintf '%s\\n' "$*" >> "$calls"\n${behavior}\n`, { mode: 0o700 });
  try {
    process.env.PATH = bin;
    process.env.MOLIS_WORK_SECRET_BACKEND = "keychain";
    process.env.MOLIS_WORK_ENCRYPTION_KEY = "";
    resetSecretStoreCache();
    await run({ home, calls: () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] });
  } finally {
    resetSecretStoreCache();
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}

test("a fresh Home never deletes or replaces an existing Keychain item it cannot read and uses its own key file",
  { skip: process.platform !== "darwin" }, () => withFreshHomeKeychain(
    `case "$*" in *" -w") exit 36;; find-generic-password*) exit 0;; *) exit 1;; esac`, ({ home, calls }) => {
      const store = runWithMolisWorkHome(home, createFileSecretStore);
      assert.equal(store.backend().kind, "aes-gcm-file");
      store.put("fixture", "fresh credential");
      assert.equal(store.get("fixture"), "fresh credential");
      assert.equal(existsSync(join(home, "security", "secrets.key")), true);
      assert.deepEqual(calls().map(line => line.split(" ")[0]), ["find-generic-password", "find-generic-password"]);
    }));

test("a fresh Home creates the missing Keychain item add-only and trusted for the security CLI",
  { skip: process.platform !== "darwin" }, () => withFreshHomeKeychain(
    // `security -i` runs the command on its standard input; the fixture notes it like a command of its own.
    `case "$1" in -i) read -r line; printf '%s\\n' "$line" >> "$calls";; *) exit 44;; esac`, ({ home, calls }) => {
      const store = runWithMolisWorkHome(home, createFileSecretStore);
      assert.equal(store.backend().kind, "keychain+aes-gcm");
      const added = calls().filter(line => line.startsWith("add-generic-password"));
      assert.equal(added.length, 1);
      assert.match(added[0]!, / -T \/usr\/bin\/security$/);
      assert.doesNotMatch(added[0]!, / -U\b/, "an existing item is never overwritten");
      assert.equal(calls().some(line => line.startsWith("delete-generic-password")), false);
      assert.equal(existsSync(join(home, "security", "secrets.key")), false);
    }));

test("QEA-89 passive Keychain access uses the original cache and does not poison a later explicit unlock", { skip: process.platform !== "darwin" }, () => withKeychainFixture(({ home, root, calls, allow }) => {
  const file = join(home, "security", "secrets.json"), before = readFileSync(file);
  const passive = createLazyFileSecretStore(home, { keychain: "cached" }), explicit = createLazyFileSecretStore(home);
  assert.throws(() => passive.get("fixture"), /explicit credential operation/u);
  assert.throws(() => passive.createIfAbsent("observation-test", "automatic record"), /explicit credential operation/u);
  assert.deepEqual(calls(), []); assert.deepEqual(readFileSync(file), before);
  assert.equal(existsSync(join(home, "security", "secrets.key")), false);
  const fresh = join(root, "fresh-passive-home"), freshStore = createLazyFileSecretStore(fresh, { keychain: "cached" });
  assert.throws(() => freshStore.createIfAbsent("automatic", "body"), /explicit credential operation/u);
  assert.equal(existsSync(join(fresh, "security", "secrets.json")), false);
  assert.equal(existsSync(join(fresh, "security", "secrets.key")), false, "passive access never changes a new Home's backend selection");
  assert.deepEqual(calls(), []);
  allow();
  assert.equal(explicit.get("fixture"), "original credential", "the passive refusal did not populate keychainFailures");
  assert.deepEqual(calls(), ["find-generic-password"]);
  assert.equal(passive.get("fixture"), "original credential");
  assert.equal(passive.createIfAbsent("observation-test", "automatic record"), true);
  assert.equal(passive.get("observation-test"), "automatic record");
  assert.deepEqual(calls(), ["find-generic-password"], "the automatic service uses that same unlocked Home cache");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).backend, "keychain+aes-gcm");
}, "exit 36"));

test("QEA-89 Host evidence.get unlocks the original key and subsequent automatic capture resumes", { skip: process.platform !== "darwin" }, () => withKeychainFixture(async ({ home, calls, allow }) => {
  allow();
  runWithMolisWorkHome(home, () => assert.equal(createFileSecretStore().get("fixture"), "original credential"));
  const openHost = () => new MolisWorkLocalHost({ homeDirectory: home, completeText: null, functions: {} });
  const bind = (host: MolisWorkLocalHost) => bindActionClient(host.homeActionClient(),
    () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }));
  // A person's own page result is intentionally digest-only (OCL-11); use the real MCP read path for sealed result evidence.
  const read = (host: MolisWorkLocalHost) => bindActionClient(host.homeActionClient(),
    () => ({ actor_id: "evidence-mcp", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "evidence-mcp" }, permissions: ["functions:invoke"] })).invoke(functionsActions.list, {});
  const first = openHost(), initial = bind(first);
  let sealedId: string;
  let initialResult: unknown;
  try {
    initialResult = await read(first);
    const rows = await initial.invoke(observationActions.recordsQuery, { project_id: null });
    const record = rows.records.find(row => row.detail.action === "functions.list");
    assert.ok(record && record.evidence.every(item => item.ref.kind === "snapshot"));
    sealedId = record.record_id;
  } finally { await first.close(); }
  assert.deepEqual(calls(), ["find-generic-password"]);
  resetSecretStoreCache();
  const second = openHost(), actions = bind(second);
  try {
    await read(second);
    const before = await actions.invoke(observationActions.recordsQuery, { project_id: null });
    const missing = before.records.find(row => row.detail.action === "functions.list" && row.record_id !== sealedId);
    assert.ok(missing && missing.evidence.every(item => item.ref.kind === "missing" && item.ref.reason === "not_obtained"));
    assert.deepEqual(calls(), ["find-generic-password"], "a reopened Host's metadata query never initiates unlocking");
    const evidence = await actions.invoke(observationActions.evidenceGet, { record_id: sealedId, role: "result", use: "lookback" });
    assert.equal(evidence.items.length, 1);
    const item = evidence.items[0]!;
    assert.ok(item.status === "available");
    assert.deepEqual(JSON.parse(item.text), initialResult, "the public action actually decrypts the original evidence");
    assert.deepEqual(calls(), ["find-generic-password", "find-generic-password"]);
    await read(second);
    const after = await actions.invoke(observationActions.recordsQuery, { project_id: null });
    const resumed = after.records.find(row => row.detail.action === "functions.list" && ![sealedId, missing.record_id].includes(row.record_id));
    assert.ok(resumed && resumed.evidence.every(item => item.ref.kind === "snapshot"));
    const restored = await actions.invoke(observationActions.evidenceGet, { record_id: resumed.record_id, role: "result", use: "lookback" });
    assert.ok(restored.items[0]?.status === "available");
    assert.deepEqual(JSON.parse(restored.items[0].text), initialResult);
    assert.deepEqual(after.records.find(row => row.record_id === missing.record_id), missing, "unlocking does not rewrite old missing evidence");
  } finally { await second.close(); }
  assert.deepEqual(calls(), ["find-generic-password", "find-generic-password"], "subsequent capture and shutdown use the existing unlocked cache");
}, "exit 36", true));

test("a test run on its own, with no secret backend set, keeps its key in a file and never starts the security program", () => {
  const root = mkdtempSync(join(tmpdir(), "molis-keychain-direct-")), bin = join(root, "bin"), calls = join(root, "calls"), file = join(root, "direct.test.mjs");
  try {
    mkdirSync(bin);
    writeFileSync(join(bin, "security"), `#!/bin/sh\nprintf '%s\\n' "$1" >> '${calls}'\nexit 44\n`, { mode: 0o700 });
    const storage = new URL("../packages/storage/dist/index.js", import.meta.url).href;
    writeFileSync(file, `import { writeFileSync } from "node:fs";
      import test from "node:test";
      import { createFileSecretStore } from ${JSON.stringify(storage)};
      Object.defineProperty(process, "platform", { value: "darwin" }); // so CI on Linux asks the same question
      test("opens a store", () => writeFileSync(process.env.KIND_FILE, createFileSecretStore().backend().kind));`);
    // Only these variables: whatever isolates this file (NODE_ENV, CI, a backend) must not decide the answer.
    const run = (name: string, extra: Record<string, string>, args = ["--test"]) => {
      const kind = join(root, `${name}-kind`);
      rmSync(calls, { force: true });
      execFileSync(process.execPath, [...args, file], { stdio: "pipe", timeout: 30_000,
        env: { PATH: bin, HOME: root, TMPDIR: root, MOLIS_WORK_HOME: join(root, name), KIND_FILE: kind, ...extra } });
      return { kind: readFileSync(kind, "utf8"), asked: existsSync(calls), keyFile: existsSync(join(root, name, "security", "secrets.key")) };
    };
    assert.deepEqual(run("direct", {}), { kind: "aes-gcm-file", asked: false, keyFile: true });
    assert.equal(run("chosen", { MOLIS_WORK_SECRET_BACKEND: "keychain" }).asked, true, "a test that names the Keychain still gets it");
    assert.equal(run("product", {}, []).asked, true, "outside a test macOS still uses the Keychain");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const backend of ["env", "file"] as const) test(`QEA-89 passive credential access retains the original ${backend} backend across cache reset`, async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-passive-"));
  const previous = { MOLIS_WORK_SECRET_BACKEND: process.env.MOLIS_WORK_SECRET_BACKEND, MOLIS_WORK_ENCRYPTION_KEY: process.env.MOLIS_WORK_ENCRYPTION_KEY };
  try {
    process.env.MOLIS_WORK_SECRET_BACKEND = backend;
    process.env.MOLIS_WORK_ENCRYPTION_KEY = backend === "env" ? Buffer.alloc(32, 41).toString("base64") : "";
    resetSecretStoreCache();
    const store = createLazyFileSecretStore(home, { keychain: "cached" });
    assert.equal(store.createIfAbsent("sample", "original value"), true);
    const bytes = readFileSync(join(home, "security", "secrets.json"));
    resetSecretStoreCache();
    assert.equal(store.get("sample"), "original value");
    assert.equal(store.backend().kind, backend === "env" ? "env-key+aes-gcm" : "aes-gcm-file");
    assert.deepEqual(readFileSync(join(home, "security", "secrets.json")), bytes);
  } finally {
    resetSecretStoreCache();
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(home, { recursive: true, force: true });
  }
});

test("M9 macOS Keychain calls omit 3s wall-clock on -w read and add-generic-password while keeping metadata probe timeout, shell:false, -T /usr/bin/security and env sanitization",
  { skip: process.platform !== "darwin" }, () => {
    const root = mkdtempSync(join(tmpdir(), "molis-keychain-m9-"));
    const home = join(root, "home");
    const preload = join(root, "preload-security-spy.mjs");
    try {
      writeFileSync(preload, [
        'import childProcess from "node:child_process";',
        'import { syncBuiltinESMExports } from "node:module";',
        'const recorded = [];',
        'let storedKey = null;',
        'globalThis.__securityCalls = recorded;',
        'childProcess.execFileSync = (file, args = [], options = {}) => {',
        '  if (file !== "security") throw new Error(`unexpected binary: ${String(file)}`);',
        '  recorded.push({',
        '    args: [...args],',
        '    timeout: options.timeout,',
        '    shell: options.shell,',
        '    leakedProductEnv: Object.keys(options.env ?? {}).filter((k) => k.startsWith("MOLIS_WORK_")),',
        '  });',
        '  if (args[0] === "-i") {',
        '    const command = options.input.trim().split(" "), wIdx = command.indexOf("-w");',
        '    recorded.at(-1).command = command;',
        '    storedKey = wIdx >= 0 ? command[wIdx + 1] : null;',
        '    return "";',
        '  }',
        '  if (args[0] === "find-generic-password" && storedKey) {',
        '    return args.includes("-w") ? `${storedKey}\\n` : "keychain: present";',
        '  }',
        '  const err = new Error("item not found");',
        '  err.status = 44;',
        '  throw err;',
        '};',
        'syncBuiltinESMExports();',
      ].join("\n"));

      const storageUrl = new URL("../packages/storage/dist/index.js", import.meta.url).href;
      const out = execFileSync(
        process.execPath,
        [
          "--import",
          preload,
          "--input-type=module",
          "-e",
          [
            `import { createFileSecretStore, resetSecretStoreCache, runWithMolisWorkHome } from ${JSON.stringify(storageUrl)};`,
            `const home = ${JSON.stringify(home)};`,
            'runWithMolisWorkHome(home, () => createFileSecretStore().put("sample", "secret-payload"));',
            'resetSecretStoreCache();',
            'const reopened = runWithMolisWorkHome(home, () => createFileSecretStore().get("sample"));',
            'console.log(JSON.stringify({ reopened, calls: globalThis.__securityCalls }));',
          ].join("\n"),
        ],
        {
          encoding: "utf8",
          timeout: 10_000,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            MOLIS_WORK_SECRET_BACKEND: "keychain",
            MOLIS_WORK_ENCRYPTION_KEY: "",
            MOLIS_WORK_INTERNAL_CANARY: "must-not-cross",
          },
        },
      );
      const parsed = JSON.parse(out) as {
        reopened: string;
        calls: Array<{ args: string[]; command?: string[]; timeout?: number; shell?: boolean; leakedProductEnv: string[] }>;
      };
      assert.equal(parsed.reopened, "secret-payload");
      const passwordReads = parsed.calls.filter(c => c.args[0] === "find-generic-password" && c.args.includes("-w"));
      const metadataReads = parsed.calls.filter(c => c.args[0] === "find-generic-password" && !c.args.includes("-w"));
      const writes = parsed.calls.filter(c => c.command?.[0] === "add-generic-password");
      assert.equal(passwordReads.length, 2, "首次创建前探测与重开读取均带 -w");
      assert.equal(metadataReads.length, 1, "不带 -w 的 keychainItemExists 元数据探测");
      assert.equal(writes.length, 1, "首次缺失时写入钥匙串");

      for (const call of passwordReads) {
        assert.equal(call.timeout, undefined, "find-generic-password -w 不得挂 3s 墙钟");
        assert.equal(call.shell, false);
        assert.deepEqual(call.leakedProductEnv, []);
      }
      for (const call of writes) {
        assert.equal(call.timeout, undefined, "add-generic-password 不得挂 3s 墙钟");
        assert.equal(call.shell, false);
        assert.deepEqual(call.leakedProductEnv, []);
        assert.deepEqual(call.args, ["-i"], "the key is not an argument");
        assert.deepEqual(call.command!.slice(-2), ["-T", "/usr/bin/security"]);
      }
      assert.equal(metadataReads[0]!.timeout, 3000, "不带 -w 的元数据探测保留 3s 超时");
      assert.equal(metadataReads[0]!.shell, false);
      assert.deepEqual(metadataReads[0]!.leakedProductEnv, []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
