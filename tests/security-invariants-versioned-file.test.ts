// S-upgrade-too-new-untouched: a store or file at a version this build does not write is refused, never converted or overwritten (zero
// migration, decision 70). The SQLite half below, then the files' half: the owners that used to take a file they could not read for an empty
// one and then write over it, and the writers that did something else first and only then met the refusal. Temporary Homes only.
import {createTrialAuthPeer,trialAccountConfig} from "../examples/personal-trial-tools/mock-auth.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { BROWSER_SITES_FILE, BrowserSiteDecisions, COMPUTER_RECORD_FILE, ComputerRecords, ComputerSettings, dismissMolisWorkOnboarding, fileAccountSecrets, acquireHomeOwner, markProjectOpened, ONBOARDING_FILE, PersonalAuth, PROJECT_ARRIVAL_FILE, readMolisWorkOnboardingState, readProjectArrival, setProjectDescription } from "@molis-ai/molis-work-app-local-host";
import { acquireStorageOwner, assertVersionedFileWritable, ensureStorageSpace, homeSqlitePath, openBaselineHomeSqlite, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const place = (home: string, relative: string, value: unknown) => {
  const file = join(home, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  chmodSync(file, 0o600);
  return file;
};
const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
const temporaryFiles = (file: string) => readdirSync(dirname(file)).filter(name => name.endsWith(".tmp"));
/** The vault format this build reads (`security/secrets.json`). */
const VAULT_VERSION = 1;
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
/** A temporary Home of its own, removed when the test ends. */
function testHome(t: TestContext) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), "molis-other-version-")));
  const home = join(area, "home");
  mkdirSync(home, { mode: 0o700 });
  t.after(() => rmSync(area, { recursive: true, force: true }));
  return { home, lock: join(home, "agent-runtime") };
}

test("S-upgrade-too-new-untouched: a store one version ahead is refused with and without the Home's lock, and taking the Home leaves its file as it was", t => {
  const { home, lock } = testHome(t), file = homeSqlitePath(home, "notes");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const seed = new DatabaseSync(file);
  try { seed.exec("PRAGMA journal_mode = DELETE; CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL); INSERT INTO notes VALUES ('1', 'a'); PRAGMA user_version = 3;"); }
  finally { seed.close(); }
  ensureStorageSpace(home);
  const before = sha256(file), baseline = { version: 2, schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, tag TEXT);" };
  const refused = { code: "storage.schema_version_mismatch", details: { path: "notes/notes.db", found: 3, expected: 2 } };
  assert.throws(() => openBaselineHomeSqlite(home, "notes", baseline), refused);
  assert.equal(sha256(file), before);
  const owner = acquireHomeOwner(home);
  try { assert.throws(() => openBaselineHomeSqlite(home, "notes", baseline), refused); }
  finally { owner.release(); }
  assert.equal(sha256(file), before);
  assert.equal(existsSync(`${file}-wal`), false);
  assert.equal(existsSync(`${file}-journal`), false);
  acquireStorageOwner(lock).release();
});

test("S-upgrade-too-new-untouched: `browser/sites.json` one version ahead: fail-closed (assistant disabled and all sites blocked), saving refused, the file unchanged", t => {
  const { home } = testHome(t);
  const file = place(home, "browser/sites.json", { version: BROWSER_SITES_FILE.version + 1, assistant: false, sites: [{ scope: "https://a.example", decision: "block", at: "x" }] });
  const before = sha256(file);
  const sites = new BrowserSiteDecisions(home);
  assert.deepEqual(sites.list(), []);
  assert.equal(sites.assistantEnabled, false, "too-new sites.json must fail closed and disable assistant browser access");
  assert.equal(sites.blocked("https://a.example"), true, "too-new sites.json must block previously blocked origins");
  assert.equal(sites.blocked("https://b.example"), true, "too-new sites.json must fail closed for all origins");
  assert.throws(() => sites.set("https://b.example", "allow"), { code: "storage.schema_version_mismatch" });
  assert.throws(() => sites.setAssistantEnabled(true), { code: "storage.schema_version_mismatch" });
  assert.equal(sha256(file), before);
  assert.deepEqual(readdirSync(dirname(file)), ["sites.json"], "and no temporary file");
  // A refused save is not in force either: the browser stays fail-closed.
  assert.deepEqual(sites.list(), [], "the refused allow is not taken");
  assert.equal(sites.assistantEnabled, false, "the refused switch is not taken");
  assert.equal(sites.blocked("https://b.example"), true, "the refused allow does not lift fail-closed blocking");
});

test("S-upgrade-too-new-untouched: `config/onboarding.json` one version ahead or unreadable: no way in makes a project or the personal space", async t => {
  // A new Home first, as a first run finds it (the fixture's, removed after its Host has closed); the record is what a newer build left there.
  const { home, host, request } = await serveHomeRuntime(t), relative = join("config", "onboarding.json");
  const file = place(home, relative, { schema_version: ONBOARDING_FILE.version + 1, first_run: "pending" });
  const post = async (path: string, body: unknown) => {
    const response = await request(path, { method: "POST", body });
    return { status: response.status, body: await response.json() as { error?: string; code?: string } };
  };
  const journey = randomUUID();
  assert.equal((await post("/api/onboarding/context", { id: journey })).status, 201);
  const untouchedJourney = await (await request(`/api/onboarding/context/${journey}`)).json() as Record<string, unknown>;
  const code = "storage.schema_version_mismatch";
  for (const [contents, label] of [[null, "one version ahead"], ["{", "damaged"]] as const) {
    if (contents !== null) place(home, relative, contents);
    const before = sha256(file);
    // The context journey's adoption: refused before the accepted text is kept, so the journey is where it was.
    const adopted = await post(`/api/onboarding/context/${journey}/adopt`, { title: "不会建的项目", blank: true });
    assert.equal(adopted.status, 400, label);
    assert.match(adopted.body.error ?? "", /config\/onboarding\.json/u, `${label}: the person is told which record stopped it`);
    assert.deepEqual(await (await request(`/api/onboarding/context/${journey}`)).json(), untouchedJourney, `${label}: the journey is as it was`);
    // The blank start (the personal space).
    const personal = await post("/api/onboarding/personal", {});
    assert.deepEqual([personal.status, personal.body.code], [400, code], `${label}: personal`);
    assert.equal(sha256(file), before, label);
    assert.deepEqual(temporaryFiles(file), [], `${label}: and no temporary file`);
  }
  const projects = await host.configurePersonalPlanning(home, withMolisWorkProjectCatalog)({ homeDirectory: home }, catalog => catalog.listProjects().map(project => project.project_id));
  assert.deepEqual(projects, [], "no project was made (the personal space is the Home's own, never in this list)");
});

test("S-upgrade-too-new-untouched: `security/secrets.json` one version ahead, unreadable or holding an entry that is not sealed: a login is refused before it sends anything or spends its code", async t => {
  const relative = join("security", "secrets.json"), callback = "http://127.0.0.1:4173/account/callback";
  const config = trialAccountConfig("http://127.0.0.1:8787", "http://127.0.0.1:4173");
  // What the vault turns out to be, from the one this build wrote: a newer build's, damaged, or with another owner's entry that is not a current
  // envelope (version and structure fine: only the check `put` makes finds that one).
  const vaults = [
    ["one version ahead", (vault: Record<string, unknown>) => ({ ...vault, version: VAULT_VERSION + 1 }), { code: "storage.schema_version_mismatch" }],
    ["damaged", () => "{", { code: "storage.schema_version_mismatch" }],
    ["an entry that is not sealed", (vault: Record<string, unknown>) => ({ ...vault, entries: { ...vault.entries as object, "another-owner:entry": "not-sealed" } }), { code: "storage.secret_entry_invalid" }],
  ] as const;
  for (const [label, turn, refused] of vaults) {
    const { home } = testHome(t), sent: string[] = [];
    const peer=createTrialAuthPeer({configuration:()=>config,user:()=>"vault-person"});
    const http: typeof fetch = async (url, init) => { sent.push(new URL(String(url)).pathname); return peer.fetch(url,init); };
    const auth = runWithMolisWorkHome(home, () => new PersonalAuth(config, fileAccountSecrets(), http));
    // Someone is signed in and is switching accounts when the vault turns out to be one this build cannot write.
    await auth.begin(callback);
    const control={assertCurrent(){}};
    const first=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
    await auth.authentication.submit(first.handle,{step:'PASSWORD_LOGIN',email:'vault-person@example.test',password:'synthetic-vault-password'},control);
    await auth.authentication.submit(first.handle,{step:'COMPLETE'},control);await auth.adoptLogin(false);auth.finishLogin();
    const lease = auth.accountLease(), generation = auth.accountGeneration();
    await auth.begin(callback, false, true);
    const second=await auth.authentication.create({purpose:'LOGIN',method:'EMAIL_PASSWORD'},control);
    await auth.authentication.submit(second.handle,{step:'PASSWORD_LOGIN',email:'vault-person@example.test',password:'synthetic-vault-password'},control);
    const file = place(home, relative, turn(json(join(home, relative)))), before = sha256(file);
    sent.length = 0;
    await assert.rejects(async()=>auth.authentication.submit(second.handle,{step:'COMPLETE'},control), refused);
    assert.deepEqual(sent, [], `${label}: the code is not exchanged and no profile is read`);
    assert.equal(auth.accountGeneration(), generation, `${label}: the signed-in account is not invalidated`);
    assert.doesNotThrow(() => lease.assertCurrent(), `${label}: and its lease still holds`);
    await assert.rejects(auth.begin(callback), refused);
    assert.deepEqual(sent, [], `${label}: no new login is started either`);
    assert.equal(auth.loginPending(), false, label);
    assert.equal(sha256(file), before, label);
    assert.deepEqual(temporaryFiles(file), [], `${label}: and no temporary file`);
    // Reading is not writing: an entry of its own that is sealed is still read beside another owner's that is not.
    if (label === "an entry that is not sealed") assert.equal(auth.identity()?.userId, "vault-person", "the read finds the account's own entry");
  }
});

const refusals = (t: TestContext, relative: string, version: number, field: "version" | "schema_version", use: (home: string) => void) => {
  const { home } = testHome(t), file = place(home, relative, { [field]: version + 1 }), before = sha256(file);
  use(home);
  assert.equal(sha256(file), before, relative);
};

test("S-upgrade-too-new-untouched: the other files that used to read as empty: nothing replaces one that is too new", async t => {
  await t.test("computer/settings.json: off, and the switch refuses", t => refusals(t, "computer/settings.json", 1, "version", home => {
    const settings = new ComputerSettings(home);
    assert.equal(settings.enabled, false);
    assert.throws(() => settings.setEnabled(true), { code: "storage.schema_version_mismatch" });
  }));
  await t.test("config/onboarding.json", t => refusals(t, "config/onboarding.json", ONBOARDING_FILE.version, "schema_version", home => {
    assert.equal(readMolisWorkOnboardingState(home).first_run, "pending");
    assert.throws(() => dismissMolisWorkOnboarding(home, "first_run"), { code: "storage.schema_version_mismatch" });
  }));
  await t.test("config/project-arrival.json: remembering is best effort, and it remembers nothing", t => refusals(t, "config/project-arrival.json", PROJECT_ARRIVAL_FILE.version, "schema_version", home => {
    assert.equal(readProjectArrival(home).last_project_id, null);
    markProjectOpened(home, "project-a");
    setProjectDescription(home, "project-a", "words");
  }));
  await t.test("computer/records/<id>/record.json: not shown, not finished, not removed", t => {
    const id = "abcd1234", relative = `computer/records/${id}/record.json`;
    refusals(t, relative, COMPUTER_RECORD_FILE.version, "version", home => {
      const records = new ComputerRecords(home);
      assert.equal(records.get(id), null);
      assert.deepEqual(records.list(), []);
      assert.equal(records.finish(id, { outcome: "completed", unfinished: [] }), null);
      assert.equal(records.step(id, { kind: "note" } as never), null);
      // Removing goes by the id alone: a record this build does not show is not this build's to take away.
      assert.throws(() => records.remove(id), { code: "storage.schema_version_mismatch" });
    });
  });
});

test("S-upgrade-too-new-untouched: a damaged file is fail-closed and not replaced either, and a missing one is still written", t => {
  const { home } = testHome(t);
  const damaged = place(home, "browser/sites.json", "{");
  const before = sha256(damaged);
  const sites = new BrowserSiteDecisions(home);
  assert.equal(sites.assistantEnabled, false, "damaged sites.json must fail closed and disable assistant browser access");
  assert.equal(sites.blocked("https://a.example"), true, "damaged sites.json must block all origins");
  assert.throws(() => sites.set("https://b.example", "allow"), { code: "storage.schema_version_mismatch" });
  assert.throws(() => sites.setAssistantEnabled(true), { code: "storage.schema_version_mismatch" });
  assert.equal(sites.assistantEnabled, false);
  assert.equal(sha256(damaged), before);
  const fresh = testHome(t);
  const freshSites = new BrowserSiteDecisions(fresh.home);
  assert.equal(freshSites.assistantEnabled, true, "missing sites.json on a fresh Home stays enabled by default");
  assert.equal(freshSites.blocked("https://b.example"), false, "missing sites.json does not block origins");
  freshSites.set("https://b.example", "allow");
  assert.equal(json(join(fresh.home, "browser", "sites.json")).version, BROWSER_SITES_FILE.version);
  assert.doesNotThrow(() => assertVersionedFileWritable(BROWSER_SITES_FILE, join(fresh.home, "browser", "sites.json")));
});
