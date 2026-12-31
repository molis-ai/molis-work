import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SessionsService } from "@molis-ai/molis-work-service-sessions";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-external-session-texts-")));
  const user = path.join(root, "user"), files = path.join(user, ".claude/projects/p"), linked = path.join(root, "linked");
  for (const dir of [path.join(root, "home"), files, linked]) await mkdir(dir, { recursive: true });
  const write = (id: string, minute: number, ...said: string[]) => writeFile(path.join(files, `${id}.jsonl`), said.map((content, index) => JSON.stringify({
    sessionId: id, cwd: linked, timestamp: `2026-12-21T06:${String(minute).padStart(2, "0")}:0${index}Z`,
    message: { role: index % 2 ? "assistant" : "user", content },
  })).join("\n") + "\n");
  await write("s1", 10, "Padding first");
  await write("s2", 20, "Padding second");
  await write("s3", 30, "Padding third");
  const now = "2026-12-21T00:00:00Z";
  const ports = createHostSessionsPorts(path.join(root, "home"), () => undefined, () => {}, { homeRoot: user, env: { HOME: user }, ports: { projects: { read: async op => op({
    projects: [{ project_id: "p1", display_name: "One" }], bindings: [],
    directories: [{ workspace_id: "w", canonical_path: linked, realpath_verified: true, display_name: "linked", project_ids: ["p1"], person_project_ids: ["p1"], created_at: now, updated_at: now }],
  }) } } });
  const service = new SessionsService(path.join(root, "home"), ports);
  t.after(async () => { service.close(); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON);
  await service.waitForDiscoveryIdle();
  const key = async (id: string) => (await service.list({ view: "all" }, PERSON)).sessions.find(row => "identity" in row && row.identity.native_id === id)!.session_key;
  return { service, ports, write, s1: await key("s1"), s2: await key("s2"), s3: await key("s3") };
}

test("P2-3(2) pagination cursor never skips past deferred slow/held sessions", async t => {
  const { service, ports, s1, s2, s3 } = await setup(t);
  const files = ports.files as { open: typeof ports.files.open }, open = files.open.bind(files);
  let stuck = true;
  files.open = async (root, relative, signal) => {
    if (stuck && relative.includes("s3")) {
      await new Promise((_, reject) => { signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }); });
    }
    return open(root, relative, signal);
  };

  // First search: newest session s3 times out and gets recorded in `slow`, while s2 and s1 are cached.
  const timeout = AbortSignal.timeout;
  AbortSignal.timeout = () => timeout(250);
  try {
    const first = await service.texts.search({ query: "padding" }, PERSON);
    assert.deepEqual(first.hits.map(hit => hit.session_key), [s2, s1]);
    assert.equal(first.unread, 1);
  } finally { AbortSignal.timeout = timeout; }

  // Second search with limit=1 after s3 becomes readable: s3 is deferred to `held`, then searched in `rest()`.
  // Pagination must yield s3 -> s2 -> s1 in order without skipping s3 or s2.
  stuck = false;
  const pages: string[][] = [];
  for (let cursor: string | null = null; ;) {
    const page = await service.texts.search({ query: "padding", limit: 1, ...(cursor ? { cursor } : {}) }, PERSON);
    pages.push(page.hits.map(hit => hit.session_key));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  assert.deepEqual(pages, [[s3], [s2], [s1]]);
});

test("P2-3(3) SessionTexts matches non-ASCII European letters case-insensitively and computes Unicode-safe excerpts", async t => {
  const { service, write } = await setup(t);
  await write("unicode", 40, "Über CAFÉ МОСКВА", "İ".repeat(150) + "Film");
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
