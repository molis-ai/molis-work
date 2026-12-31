import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { EXTERNAL_SESSION_ENTRY_MAX_BYTES, EXTERNAL_SESSION_PAGE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/sessions";
import { SessionsService } from "@molis-ai/molis-work-service-sessions";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const AGENT: ActionCallContext = { actor_id: "agent:prologue", project_id: "p1", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
const SECRET = ["sk-ant", "api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH"].join("-");

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-session-texts-"))), user = path.join(root, "user"), files = path.join(user, ".claude/projects/p");
  const linked = path.join(root, "linked"), other = path.join(root, "other");
  for (const dir of [path.join(root, "home"), files, linked, other]) await mkdir(dir, { recursive: true });
  const write = (id: string, cwd: string, minute: number, ...said: string[]) => writeFile(path.join(files, `${id}.jsonl`), said.map((content, index) => JSON.stringify({
    sessionId: id, cwd, timestamp: `2026-12-21T06:${String(minute).padStart(2, "0")}:0${index}Z`, message: { role: index % 2 ? "assistant" : "user", content } })).join("\n") + "\n");
  await write("alpha", linked, 10, "报名按钮折成两行", `Padding is 12 now. The key is ${SECRET}`, "Keep the --icon-size flag");
  await write("beta", other, 20, "Something else", "Padding again");
  const now = "2026-12-21T00:00:00Z";
  const ports = createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, { homeRoot: user, env: { HOME: user }, ports: { projects: { read: async op => op({
    projects: [{ project_id: "p1", display_name: "One" }], bindings: [],
    directories: [{ workspace_id: "w", canonical_path: linked, realpath_verified: true, display_name: "linked", project_ids: ["p1"], person_project_ids: ["p1"], created_at: now, updated_at: now }],
  }) } } });
  const service = new SessionsService(path.join(root, "home"), ports);
  t.after(async () => { service.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const allow = (allowed: boolean, mode: "all" | "linked_projects" = "all") => service.scopeSet({ sources: [{ entry_id: "claude-code", allowed, directories: { mode } }] }, PERSON);
  await allow(true);
  await service.waitForDiscoveryIdle();
  const key = async (id: string) => (await service.list({ view: "all" }, PERSON)).sessions.find(row => "identity" in row && row.identity.native_id === id)!.session_key;
  return { service, ports, allow, write, linked, alpha: await key("alpha"), beta: await key("beta") };
}

test("SRB-02: session body search uses the title's Unicode casing and opens the original line without rereading the file", async t => {
  const { service, alpha, write, linked } = await setup(t);
  const phrase = "Grâce Évolution";
  await write("alpha", linked, 36, "Überprüfung CAFÉ", phrase);
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();
  assert.deepEqual((await service.list({ view: "all", query: "überprüfung" }, PERSON)).sessions.map(row => row.session_key), [alpha]);
  const { hits, unread } = await service.texts.search({ query: "grâce évolution" }, PERSON);
  assert.deepEqual([hits.map(hit => [hit.session_key, hit.excerpt]), unread], [[[alpha, phrase]], 0]);
  const original = await service.historyRead({ session_key: alpha, from: { around: hits[0]!.position } }, PERSON);
  assert.equal(original.entries.find(entry => entry.position === hits[0]!.position)?.text, phrase);

  assert.deepEqual((await service.texts.search({ query: "grâce ÉVOLUTION" }, PERSON)).hits, hits);
  // Until the next scan the previous read supplies both searches.
  await write("alpha", linked, 37, "Changed on disk");
  assert.deepEqual((await service.texts.search({ query: "GRÂCE évolution" }, PERSON)).hits, hits);
  assert.deepEqual((await service.texts.search({ query: "grace" }, PERSON)).hits, []);
});

test("SRB-02: expanded lowercase letters do not push an ASCII match outside its excerpt or shorten a long match", async t => {
  const { service, alpha, write, linked } = await setup(t);
  const prefix = "İ".repeat(99) + "🤝".repeat(70), phrase = "English WORD", long = "i\u0307".repeat(190);
  await write("alpha", linked, 36, prefix + phrase + ".".repeat(200), "..." + long);
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();
  const [hit] = (await service.texts.search({ query: "english word" }, PERSON)).hits;
  assert.equal(hit?.excerpt, "…" + "🤝".repeat(40) + phrase + ".".repeat(80) + "…");
  const original = await service.historyRead({ session_key: alpha, from: { around: hit!.position }, query: phrase }, PERSON);
  const range = original.matches.find(item => item.position === hit!.position)?.ranges;
  assert.deepEqual(range, [[prefix.length, prefix.length + phrase.length]]);
  assert.equal((await service.texts.search({ query: "İ".repeat(190) }, PERSON)).hits[0]?.excerpt, "..." + long);
});

test("SRB-02: a search across parts and pages opens the newest matching utterance at its original position", async t => {
  const { service, alpha, write, linked } = await setup(t);
  const start = ".".repeat(EXTERNAL_SESSION_ENTRY_MAX_BYTES - 2), word = "Überprüfung";
  const line = start + word + ".".repeat(EXTERNAL_SESSION_PAGE_MAX_BYTES - EXTERNAL_SESSION_ENTRY_MAX_BYTES) + "LANGUAGE at the end";
  await write("alpha", linked, 36, "Überprüfung LANGUAGE", "Earlier", line, "After");
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();

  for (const query of ["überprüfung", "language"]) {
    const { hits, unread } = await service.texts.search({ query }, PERSON);
    assert.equal(unread, 0);
    assert.equal(hits.length, 1);
    const hit = hits[0]!;
    assert.equal(hit.session_key, alpha);
    assert.equal(hit.excerpt, "…" + ".".repeat(80) + (query === "language" ? "LANGUAGE at the end" : word + ".".repeat(80) + "…"));
    const opened = await service.historyRead({ session_key: alpha, from: { around: hit.position }, query: word }, PERSON);
    assert.ok(opened.entries.some(entry => entry.position === hit.position && entry.text === line));
    assert.deepEqual(opened.matches.find(item => item.position === hit.position)?.ranges, [[start.length, start.length + word.length]]);
  }
  assert.deepEqual((await service.texts.search({ query: "endAfter" }, PERSON)).hits, []);
});

test("SRB-02: excerpts keep both margins near a split even when the search spans several parts", async t => {
  const { service, write, linked } = await setup(t);
  const icons = "🤝".repeat(39), phrase = "Start" + "x".repeat(2 * EXTERNAL_SESSION_ENTRY_MAX_BYTES) + "End";
  await write("alpha", linked, 36, ".".repeat(EXTERNAL_SESSION_ENTRY_MAX_BYTES) + icons + phrase + ".".repeat(100));
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();
  const search = async (query: string) => (await service.texts.search({ query }, PERSON)).hits[0]?.excerpt;
  assert.equal(await search("start"), "….." + icons + "Start" + "x".repeat(80) + "…");
  assert.equal(await search(phrase), "….." + icons + phrase + ".".repeat(80) + "…");
});

test("SRB-07: words said in a session are found with where they were said, and a query may begin with a hyphen", async t => {
  const { service, alpha, beta } = await setup(t);
  const found = await service.texts.search({ query: "PADDING" }, PERSON);
  assert.deepEqual([found.hits.map(hit => hit.session_key), found.unread, found.next_cursor], [[beta, alpha], 0, null], "newest first, in either case");
  const first = await service.texts.search({ query: "padding", limit: 1 }, PERSON), rest = await service.texts.search({ query: "padding", limit: 1, cursor: first.next_cursor }, PERSON);
  assert.deepEqual([first.hits, rest.hits].map(hits => hits.map(hit => hit.session_key)), [[beta], [alpha]], "and on from there");
  const [hit] = (await service.texts.search({ query: "--icon-size" }, PERSON)).hits;
  assert.deepEqual([hit!.session_key, hit!.role, hit!.excerpt], [alpha, "you", "Keep the --icon-size flag"]);
  const read = await service.historyRead({ session_key: alpha, from: { around: hit!.position } }, PERSON);
  assert.ok(read.entries.some(entry => entry.position === hit!.position), "the position opens the original");
  assert.equal((await service.texts.search({ query: "折成两行" }, PERSON)).hits.length, 1);
});

test("S-sessions-recheck-before-return: what is searched is redacted and follows the scope and the project's permission of the moment", async t => {
  const { service, allow, alpha, beta, write, linked } = await setup(t);
  assert.equal((await service.texts.search({ query: SECRET }, PERSON)).hits.length, 0, "a key is not in the copies");
  assert.doesNotMatch((await service.texts.search({ query: "The key is" }, PERSON)).hits[0]!.excerpt, /sk-ant/u);
  await assert.rejects(service.texts.search({ query: "Padding" }, AGENT), { code: "sessions.project_ai_read_off" });
  await service.projectAiReadSet({ allowed: true }, { ...PERSON, project_id: "p1" });
  assert.deepEqual((await service.texts.search({ query: "Padding" }, AGENT)).hits.map(hit => hit.session_key), [alpha], "only what is filed in its project");
  await assert.rejects(service.texts.search({ query: "Padding", view: "all" }, AGENT), { code: "actions.forbidden" });
  // A record that grew is read again, not answered from the copy.
  await write("alpha", linked, 30, "报名按钮折成两行", "It is on one line now");
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();
  assert.deepEqual((await service.texts.search({ query: "on one line" }, PERSON)).hits.map(hit => hit.session_key), [alpha]);
  await allow(false);
  assert.deepEqual((await service.texts.search({ query: "Padding" }, PERSON)).hits, []);
  await assert.rejects(service.subjectRead({ subject_id: beta }, PERSON), { code: "sessions.not_found" });
});

test("S-sessions-recheck-before-return: a search under way tells nothing once its permission is withdrawn, and a narrower scope drops the copies it no longer covers", async t => {
  const { service, allow, alpha } = await setup(t);
  await service.projectAiReadSet({ allowed: true }, { ...PERSON, project_id: "p1" });
  assert.equal((await service.texts.search({ query: "Padding" }, AGENT)).hits.length, 1);
  const searching = service.texts.search({ query: "Padding" }, AGENT);
  const refused = assert.rejects(searching, (error: { code?: string }) => ["sessions.scope_changed", "sessions.project_ai_read_off"].includes(error.code!));
  await service.projectAiReadSet({ allowed: false }, { ...PERSON, project_id: "p1" });
  await refused;
  assert.equal((await service.texts.search({ query: "Padding" }, PERSON)).hits.length, 2);
  const meanwhile = service.texts.search({ query: "Padding" }, PERSON);
  await allow(true, "linked_projects");
  assert.deepEqual((await meanwhile.catch(() => ({ hits: [] }))).hits.filter(hit => hit.session_key !== alpha), [], "what it found before is asked for again");
  assert.deepEqual((await service.texts.search({ query: "Padding" }, PERSON)).hits.map(hit => hit.session_key), [alpha]);
});

test("D-17: mentioning a session brings its conversation, redacted, in pages that go on from the same read; its title alone reads nothing", async t => {
  const { service, alpha, write, linked } = await setup(t);
  const whole = await service.subjectRead({ subject_id: alpha }, PERSON);
  assert.match(whole.content, /报名按钮折成两行[\s\S]*Padding is 12 now[\s\S]*Keep the --icon-size flag/u);
  assert.doesNotMatch(whole.content, /sk-ant/u);
  const first = await service.subjectRead({ subject_id: alpha, page_size: 200 }, PERSON);
  await write("alpha", linked, 40, "Changed meanwhile");
  let text = first.content, cursor = first.next_cursor;
  while (cursor) { const page = await service.subjectRead({ subject_id: alpha, cursor }, PERSON); text += page.content; cursor = page.next_cursor; }
  assert.equal(text, whole.content);
  const head = await service.subjectRead({ subject_id: alpha, page_size: 1 }, PERSON);
  assert.deepEqual([head.title, head.content.length], [whole.title, 1]);
  await assert.rejects(service.subjectRead({ subject_id: alpha }, AGENT), { code: "actions.forbidden" });
});

test("SessionTexts preserves the original SQLite error when SQLite auto-rolls back a keep transaction", async t => {
  const { service, alpha, beta } = await setup(t);
  await service.subjectRead({ subject_id: alpha }, PERSON);
  const db = (service.texts as unknown as { db: DatabaseSync }).db;
  const cause = "database or disk is full";
  db.exec(`CREATE TRIGGER disk_full BEFORE INSERT ON lines BEGIN SELECT RAISE(ROLLBACK, '${cause}'); END`);
  await assert.rejects(service.subjectRead({ subject_id: beta }, PERSON), { message: cause });
  assert.equal(db.isTransaction, false);
  db.exec("DROP TRIGGER disk_full");
  const recovered = await service.subjectRead({ subject_id: beta }, PERSON);
  assert.match(recovered.content, /Padding again/u);
});

test("a session is read from its file once, however long; one that takes longer than a search has keeps neither what was found nor the next search", async t => {
  const { service, ports, write, linked, alpha, beta } = await setup(t), files = ports.files as { open: typeof ports.files.open }, open = files.open.bind(files), opened: string[] = [];
  await write("alpha", linked, 10, ...Array.from({ length: 50 }, (_, n) => `Padding ${n} ${"x".repeat(20_000)}`));
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();
  let stuck = true;
  files.open = async (root, relative, signal) => {
    opened.push(path.basename(relative, ".jsonl"));
    if (stuck && relative.includes("beta")) await new Promise((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }); });
    return open(root, relative, signal);
  };
  const timeout = AbortSignal.timeout, search = async () => { opened.length = 0; const { hits, unread, sources } = await service.texts.search({ query: "padding" }, PERSON); return [hits.map(hit => hit.session_key), unread, sources.find(one => one.entry_id === "claude-code")!.unread, [...new Set(opened)]]; };
  AbortSignal.timeout = () => timeout(500);
  try { assert.deepEqual(await search(), [[alpha], 1, 1, ["beta", "alpha"]], "the newest one is stuck: the other is found, and that one is said"); } finally { AbortSignal.timeout = timeout; }
  assert.equal(opened.filter(one => one === "alpha").length, opened.filter(one => one === "beta").length, "a megabyte is one page of its copy");
  stuck = false;
  assert.deepEqual(await search(), [[beta, alpha], 0, 0, ["beta"]], "gone on with, and in its place among the others");
});
