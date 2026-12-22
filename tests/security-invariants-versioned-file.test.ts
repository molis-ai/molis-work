// S-upgrade-too-new-untouched: a store or file at a version this build does not write is refused, never converted or overwritten (zero
// migration, decision 70). The SQLite half below, then the files' half: the owners that used to take a file they could not read for an empty
// one and then write over it, and the writers that did something else first and only then met the refusal. Temporary Homes only.
import {createTrialAuthPeer,trialAccountConfig} from "../examples/personal-trial-tools/mock-auth.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { BrowserSiteDecisions, ComputerSettings, dismissMolisWorkOnboarding, fileAccountSecrets, acquireHomeOwner, markProjectOpened, ONBOARDING_FILE, PersonalAuth, PROJECT_ARRIVAL_FILE, readMolisWorkOnboardingState, readProjectArrival, setProjectDescription } from "@molis-ai/molis-work-app-local-host";
import { ComputerRecords } from "@molis-ai/molis-work-service-computer";
import { COMPUTER_RECORD_FILE } from "@molis-ai/molis-work-service-computer/testing";
import { acquireStorageOwner, ensureStorageSpace, homeSqlitePath, openBaselineHomeSqlite, openHomeSqliteDatabase, releaseHeldHomeSqlite, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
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

test("S-upgrade-too-new-untouched: a foreign-space store is refused with and without the Home's lock (C-11), and taking the Home leaves its file as it was", t => {
  const { home, lock } = testHome(t), file = homeSqlitePath(home, "notes");
  const foreignHome = join(dirname(home), "foreign-home");
  mkdirSync(foreignHome, { recursive: true, mode: 0o700 });
  openHomeSqliteDatabase(foreignHome, "notes").close();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, readFileSync(homeSqlitePath(foreignHome, "notes")));
  ensureStorageSpace(home);
  const before = sha256(file), baseline = { version: 1, schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, tag TEXT);" };
  assert.throws(() => openBaselineHomeSqlite(home, "notes", baseline), /SPACE_OWNERSHIP_MISMATCH/);
  assert.equal(sha256(file), before);
  const owner = acquireHomeOwner(home);
  try { assert.throws(() => openBaselineHomeSqlite(home, "notes", baseline), /SPACE_OWNERSHIP_MISMATCH/); }
  finally { owner.release(); releaseHeldHomeSqlite(home); }
  assert.equal(sha256(file), before);
  assert.equal(existsSync(`${file}-wal`), false);
  assert.equal(existsSync(`${file}-journal`), false);
  acquireStorageOwner(lock).release();
});

test("Decision 70 / D-26 / C-09: legacy `browser/sites.json` is ignored and never resurrects revoked grants across restarts", t => {
  const { home } = testHome(t);
  const file = place(home, "browser/sites.json", {
    version: 99,
    assistant: false,
    sites: [
      { scope: "https://a.example", decision: "allow", at: "x" },
      { scope: "https://blocked.example", decision: "block", at: "x" },
    ],
  });
  const before = sha256(file);
  const sites = new BrowserSiteDecisions(home);
  assert.equal(sites.assistantEnabled, true, "legacy sites.json is ignored (zero migration); switch defaults to enabled in UPS");
  assert.deepEqual(sites.list(), [], "legacy sites.json entries are never imported into UPS");
  assert.equal(sites.blocked("https://blocked.example"), false, "no format_version fail-closed or legacy import from browser/sites.json");
  assert.doesNotThrow(() => sites.set("https://a.example", "allow"));
  assert.equal(sites.list().some(row => row.scope === "https://a.example" && row.decision === "allow"), true);
  // Revoke/forget the only browser grant so UPS has 0 browser rows; restarting must NEVER resurrect the legacy allow (C-09).
  assert.doesNotThrow(() => sites.set("https://a.example", "forget"));
  assert.deepEqual(sites.list(), []);
  const afterForget = new BrowserSiteDecisions(home);
  assert.deepEqual(afterForget.list(), [], "C-09: forgetting a site stays forgotten after restart even when legacy browser/sites.json holds allow");
  assert.equal(afterForget.assistantEnabled, true, "legacy assistant=false does not override UPS default across restart");
  assert.doesNotThrow(() => afterForget.setAssistantEnabled(false));
  assert.equal(new BrowserSiteDecisions(home).assistantEnabled, false, "explicit UPS assistantEnabled=false persists across restarts");
  assert.equal(sha256(file), before, "writes go to UPS permission_grants without mutating legacy browser/sites.json");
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
  await t.test("computer/settings.json: Decision 70 / C-09 ignored as legacy file (UPS sole source of truth, revocations never resurrect)", t => {
    const { home } = testHome(t);
    const file = place(home, "computer/settings.json", {
      version: 2,
      enabled: true,
      forbidden: [{ bundle_id: "com.example.tool", name: "Tool", at: "x" }],
    });
    const before = sha256(file);
    const settings = new ComputerSettings(home);
    assert.equal(settings.enabled, false, "legacy computer/settings.json is ignored; master switch stays off by default in UPS");
    assert.deepEqual(settings.forbidden(), [], "legacy forbidden list is never imported into UPS");
    assert.doesNotThrow(() => settings.setEnabled(true));
    assert.equal(settings.enabled, true);
    assert.doesNotThrow(() => settings.forbid({ bundle_id: "com.example.tool", name: "Tool" }));
    assert.equal(settings.forbiddenIds().includes("com.example.tool"), true);
    // Revoke both master switch and forbidden entry so UPS has 0 matching rows; restart must NEVER resurrect legacy enabled=true (C-09).
    assert.doesNotThrow(() => settings.setEnabled(false));
    assert.doesNotThrow(() => settings.allow("com.example.tool"));
    const reloaded = new ComputerSettings(home);
    assert.equal(reloaded.enabled, false, "C-09: disabling operate:computer stays disabled after restart even when legacy computer/settings.json has enabled=true");
    assert.deepEqual(reloaded.forbidden(), [], "C-09: lifted forbidden app does not resurrect from legacy computer/settings.json");
    assert.equal(sha256(file), before, "writes go to UPS permission_grants without mutating legacy computer/settings.json");
  });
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

test("Decision 70 / D-26: corrupt legacy `browser/sites.json` is ignored without fail-closed, and saves go to UPS", t => {
  const { home } = testHome(t);
  const damaged = place(home, "browser/sites.json", "{");
  const before = sha256(damaged);
  const sites = new BrowserSiteDecisions(home);
  assert.equal(sites.assistantEnabled, true, "corrupt legacy sites.json is ignored and defaults to enabled");
  assert.equal(sites.blocked("https://a.example"), false, "corrupt legacy sites.json does not block origins");
  assert.doesNotThrow(() => sites.set("https://b.example", "allow"));
  assert.equal(sites.list().some(row => row.scope === "https://b.example" && row.decision === "allow"), true);
  assert.equal(sha256(damaged), before, "legacy file stays untouched while UPS holds the grant");
  const fresh = testHome(t);
  const freshSites = new BrowserSiteDecisions(fresh.home);
  assert.equal(freshSites.assistantEnabled, true, "missing sites.json on a fresh Home stays enabled by default");
  assert.equal(freshSites.blocked("https://b.example"), false, "missing sites.json does not block origins");
  freshSites.set("https://b.example", "allow");
  assert.equal(existsSync(join(fresh.home, "browser", "sites.json")), false, "no new parallel browser/sites.json is written once converged to UPS");
  assert.equal(new BrowserSiteDecisions(fresh.home).list().some(row => row.scope === "https://b.example" && row.decision === "allow"), true);
});
