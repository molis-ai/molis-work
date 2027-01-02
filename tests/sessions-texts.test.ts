import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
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

test("P2-3(2) pagination cursor never skips past deferred slow/held sessions", async t => {
  const { service, ports, write, linked, alpha, beta } = await setup(t);
  await write("gamma", linked, 30, "Padding third");
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();
  const gamma = (await service.list({ view: "all" }, PERSON)).sessions.find(row => "identity" in row && row.identity.native_id === "gamma")!.session_key;
  const files = ports.files as { open: typeof ports.files.open }, open = files.open.bind(files);
  let stuck = true;
  files.open = async (root, relative, signal) => {
    if (stuck && relative.includes("gamma")) {
      await new Promise((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }); });
    }
    return open(root, relative, signal);
  };

  // First search: newest session gamma times out and gets recorded in `slow`, while beta and alpha are cached.
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = () => timeout(250);
  try {
    const first = await service.texts.search({ query: "padding" }, PERSON);
    assert.deepEqual(first.hits.map(hit => hit.session_key), [beta, alpha]);
    assert.equal(first.unread, 1);
  } finally { AbortSignal.timeout = timeout; }

  // Second search with limit=1 after gamma becomes readable: gamma is deferred to `held`, then searched in `rest()`.
  // Pagination must yield gamma -> beta -> alpha in order without skipping gamma or beta.
  stuck = false;
  const pages: string[][] = [];
  for (let cursor: string | null = null; ;) {
    const page = await service.texts.search({ query: "padding", limit: 1, ...(cursor ? { cursor } : {}) }, PERSON);
    pages.push(page.hits.map(hit => hit.session_key));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  assert.deepEqual(pages, [[gamma], [beta], [alpha]]);
});

test("P2-3(3) SessionTexts matches non-ASCII European letters case-insensitively and computes Unicode-safe excerpts", async t => {
  const { service, write, linked } = await setup(t);
  await write("unicode", linked, 40, "Über CAFÉ МОСКВА", "İ".repeat(150) + "Film");
  await service.discoveryRun({}, PERSON);
  await service.waitForDiscoveryIdle();

  for (const query of ["über", "café", "москва"]) {
    const found = await service.texts.search({ query }, PERSON);
    assert.equal(found.hits.length, 1, `should match ${query}`);
    assert.match(found.hits[0]!.excerpt, /Über CAFÉ МОСКВА/u);
  }

  const dotted = await service.texts.search({ query: "film" }, PERSON);
  assert.equal(dotted.hits.length, 1);
  assert.equal(dotted.hits[0]!.excerpt, "…" + "İ".repeat(80) + "Film");
});
