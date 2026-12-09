import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalSqliteStorage, LocalCatalogMetadata, createFileSecretStore, runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { ModelProviderStore, initializeCatalog, hostCompleteText, CATALOG_SCHEMA_VERSION, bindPrologueInference } from "@molis-ai/molis-work-app-local-host";
type Selection = { provider_id: string; model_id: string };
const completion = (home: string, selection?: Selection) => hostCompleteText({ homeDirectory: home, ...(selection ? { selection } : {}) });
import { withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { ensureStorageSpace, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { runTeamAi } from "../apps/local-host/dist/team-ai-http.js";

type InferenceRequest = { protocol: string; endpoint: string; model: string; credential_ref: string; resolveCredential(ref: string): unknown };
/** Model calls go through the Home's Prologue inference; stand in at that seam and report what reached it. */
function inferenceAt(t: test.TestContext, home: string, reply: string) {
  const seen: Array<{ protocol: string; endpoint: string; model: string; key: unknown }> = [];
  const release = bindPrologueInference(home, { completeTextResult: async (input: InferenceRequest) => {
    seen.push({ protocol: input.protocol, endpoint: input.endpoint, model: input.model, key: await input.resolveCredential(input.credential_ref) });
    return { value: reply, configuredModel: input.model, reportedModels: [], usage: [], state: "completed", run_ref: { kind: "run", id: "fixture", revision: 1 } };
  } } as never);
  t.after(release);
  return seen;
}

function modelConnection(home: string, name: string, token: string, address?: string) {
  return withConnectorConnections(home, store => {
    const connection = store.createToken({ serviceId: "model-api", displayName: name, token });
    if (address) store.assertTarget(connection.connection_id, "model-api", address);
    return connection;
  });
}

const modelEnvironments = new WeakMap<test.TestContext, NodeJS.ProcessEnv>();
function homeFor(t: test.TestContext, catalog = true): string {
  const home = mkdtempSync(join(tmpdir(), "consumer-model-"));
  const prior = modelEnvironments.get(t) ?? { ...process.env }; modelEnvironments.set(t, prior); process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  for (const key of ["MOLIS_WORK_TEXT_API_KEY", "MOLIS_WORK_TEXT_BASE_URL", "MOLIS_WORK_TEXT_MODEL", "MOLIS_WORK_TEXT_API_FORMAT", "MINIMAX_API_KEY"]) delete process.env[key];
  t.after(() => { process.env = prior; resetSecretStoreCache(); rmSync(home, { recursive: true, force: true }); });
  if (catalog) {
    mkdirSync(join(home, "projects"));
    const db = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
    try {
      createContextLedger(db.db, { initializeSchema: true, authorize: () => false });
      initializeCatalog(db);
    } finally { db.close(); }
  }
  return home;
}
function providerStore(home: string, action: (store: ModelProviderStore, storage: LocalSqliteStorage) => void): void {
  const storage = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try { const secrets = runWithMolisWorkHome(home, () => createFileSecretStore()); action(new ModelProviderStore({ db: storage.db, secrets }), storage); } finally { storage.close(); }
}

test("An empty Home's model lookup creates no catalog or secret files and sends no request", t => {
  const home = homeFor(t, false); let requests = 0; t.mock.method(globalThis, "fetch", async () => { requests++; throw new Error("unexpected network"); });
  assert.equal(completion(home), undefined); assert.equal(completion(home, { provider_id: "existing", model_id: "model" }), undefined); assert.equal(requests, 0);
  assert.equal(existsSync(join(home, "projects")), false); assert.equal(existsSync(join(home, "security")), false);
});

test("T6 BYOK uses only the initiating member's sealed local key and sends only admission checks to Work", async t => {
  const root = homeFor(t, false), signal = new AbortController().signal;
  const lease = {userId:"alice", authOrigin:"https://auth.test", applicationId:"work", signal, assertCurrent() {}, accessToken:async () => "alice-session"};
  const authority = {lease, teamId:"shared", assertCurrent:lease.assertCurrent};
  const own = personalStorageSpace(lease.authOrigin, "work", "alice");
  const team = teamStorageSpace(lease.authOrigin, "work", "shared");
  const teamHome = join(root, "teams", own.spaceId, team.spaceId);
  mkdirSync(teamHome, {recursive:true});
  ensureStorageSpace(teamHome, team);
  mkdirSync(join(root, "spaces"));
  for (const user of ["alice","bob"]) {
    const space = personalStorageSpace(lease.authOrigin, "work", user);
    const home = join(root, "spaces", space.spaceId);
    renameSync(homeFor(t), home);
    ensureStorageSpace(home, space);
    const address = "https://" + user + ".example.com/v1";
    const connection = modelConnection(home, user, user + "-secret", address);
    providerStore(home, store => store.upsert({provider_id:user, display_name:user, credential_ref:connection.credential_ref!,
      base_url:address, api_format:"openai-chat-completions", models:[{model_id:"model",enabled:true}]}));
  }
  const seen = inferenceAt(t, teamHome, "done");
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.example.com";
  let actor = "alice", admissions = 0;
  t.mock.method(globalThis, "fetch", async (url:URL, init:RequestInit) => {
    assert.equal(url.pathname, "/v1/team/ai/access");
    assert.equal(init.body, "{}");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer alice-session");
    admissions++;
    return Response.json({teamId:"shared",userId:actor,displayName:"Alice"});
  });
  const input = {track:"byok",requestId:"one",prompt:"local inference"};
  for (const field of ["actorUserId","home","credential_ref","targetDevice","tools","remoteControl"]) {
    await assert.rejects(runTeamAi({...input,[field]:"bob"},authority,root,teamHome,signal), {code:"actions.input_invalid"});
  }
  assert.equal(admissions, 0);
  assert.deepEqual(await runTeamAi(input,authority,root,teamHome,signal),
    {requestId:"one",actorUserId:"alice",teamId:"shared",text:"done",label:"AI（Alice发起）"});
  assert.deepEqual(seen.map(row => row.key), ["alice-secret"]);
  actor = "bob";
  await assert.rejects(runTeamAi(input,authority,root,teamHome,signal), {code:"actions.forbidden"});
  assert.equal(seen.length, 1);
  assert.equal(completion(teamHome), undefined, "an unbound team cannot fall through to a local model");
});

test("W1-18-MODEL-SCHEMA-01 standalone model consumers refuse old, future and invalid catalogs without changing them", t => {
  const home = homeFor(t), file = join(home, "projects", "catalog.db");
  for (const version of [CATALOG_SCHEMA_VERSION - 1, CATALOG_SCHEMA_VERSION + 1, NaN]) {
    const storage = new LocalSqliteStorage(file);
    try { new LocalCatalogMetadata(storage.db).setVersion(version); } finally { storage.close(); }
    const before = readFileSync(file);
    assert.throws(() => completion(home), /schema|版本/i);
    assert.deepEqual(readFileSync(file), before, "a rejected read does not repair or rewrite the catalog");
    const after = new LocalSqliteStorage(file);
    try { assert.ok(Object.is(new LocalCatalogMetadata(after.db).version(), version)); } finally { after.close(); }
  }
  const current = new LocalSqliteStorage(file);
  try { new LocalCatalogMetadata(current.db).setVersion(CATALOG_SCHEMA_VERSION); } finally { current.close(); }
  const before = readFileSync(file);
  assert.equal(completion(home), undefined);
  assert.deepEqual(readFileSync(file), before, "the current empty catalog can be read without mutation");
});

test("QEA-185: a call with an existing-provider selection changes no shared record or key", async t => {
  const home = homeFor(t); const shared = modelConnection(home, "已有供应商", "shared-test-key", "https://shared.example.com/v1");
  providerStore(home, store => { store.upsert({ credential_ref: shared.credential_ref!, provider_id: "shared", display_name: "已有供应商", base_url: "https://shared.example.com/v1", api_format: "openai-chat-completions", models: [{ model_id: "existing-model", enabled: true }] }); });
  let before = ""; providerStore(home, store => { before = JSON.stringify(store.get("shared")); });
  const seen = inferenceAt(t, home, "完成");
  const complete = completion(home, { provider_id: "shared", model_id: "existing-model" }); assert.ok(complete); assert.equal(await complete("用户明确请求的一次摘要"), "完成");
  assert.deepEqual(seen, [{ protocol: "openai-compatible", endpoint: "https://shared.example.com/v1/chat/completions", model: "existing-model", key: "shared-test-key" }]);
  providerStore(home, store => assert.equal(JSON.stringify(store.get("shared")), before));
});

test("An empty Home can use its environment model", async t => {
  const home = homeFor(t);
  const emptyHome = join(home, "another-home"); mkdirSync(emptyHome); process.env.MOLIS_WORK_TEXT_API_KEY = "env-test-key"; process.env.MOLIS_WORK_TEXT_API_FORMAT = "anthropic-messages"; process.env.MOLIS_WORK_TEXT_BASE_URL = "https://env.example.com"; process.env.MOLIS_WORK_TEXT_MODEL = "env-model";
  const environment = inferenceAt(t, emptyHome, "Anthropic结果");
  assert.equal(await completion(emptyHome)!("生成"), "Anthropic结果");
  assert.equal(environment.at(-1)?.key, "env-test-key"); assert.equal(environment.at(-1)?.endpoint, "https://env.example.com/v1/messages");
});
