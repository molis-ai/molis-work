import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PAGE_PRESS_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { createInteractionCredentialIssuer, createInteractionCredentialWallet } from "@molis-ai/molis-work-plugin-sdk/browser";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { gitActions, type GitLocalOperation } from "@molis-ai/molis-work-plugin-git";
import { notePageCommand } from "../apps/local-host/dist/plugin-callers.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { pageTextScript } from "./fixtures/page-text.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { openTestHome } from "./fixtures/test-home.js";

test("S-50 staging and a commit the person presses for on Git's page are done at once and can be taken back; asked for by anyone else, and every push, they wait on a card", { timeout: 120_000 }, async t => {
  const f = await gitHomeHost(t), { host, reference, workspaceId: workspace_id } = f, reviews = () => f.agent.agentHost.reviews;
  for (const [key, value] of [["user.name", "Lin"], ["user.email", "lin@example.test"], ["commit.gpgsign", "false"]] as const) f.git("config", key, value);
  await startProjectPlugins(host, reference);
  const person: ActionCallContext = await host.localPersonContext(reference), as = (caller: Partial<ActionCallContext>) => bindActionClient(host.actionClient(reference), () => ({ ...person, ...caller }));
  /** A request of the person's from an open plugin page, as the route's entry makes it; `pressed` is what the shell saw there. */
  const from = (plugin: string, pressed: boolean) => { const message_ref = randomUUID(); t.after(notePageCommand(message_ref, plugin, pressed)); return as({ user_action: { source: "web", conversation_ref: "web:p", message_ref } }); };
  const GIT = builtinPluginUuid("git"), page = from(GIT, true), pending = () => reviews().list(f.projectId).filter(row => reviews().receipt(row.review_id)?.status === "pending").length;
  const revision = async () => (await page.invoke(gitActions.summary, { workspace_id })).summary!.revision;
  const stage = (client: typeof page) => client.invoke(gitActions.prepareIndex, { workspace_id, action: "stage", operation_id: randomUUID() });
  const ask = async (client: typeof page, operation: GitLocalOperation) => client.invoke(gitActions.prepareOperation, { workspace_id, operation_id: randomUUID(), revision: await revision(), operation });
  const head = () => f.git("rev-parse", "HEAD").trim(), first = head();

  await writeFile(join(f.repo, "README.md"), "changed\n");
  // Only a press on Git's own page is their word: not the page asking by itself, a press on another plugin's page, or anyone acting for them.
  const others: Record<string, Partial<ActionCallContext>> = { "an AI": { audience: "agent", principal: { kind: "assistant" } }, "a tool": { audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" } },
    "a workflow": { audience: "workflow", principal: { kind: "workflow", workflow_id: "w" } }, "no page at all": {} };
  for (const [who, client] of [["the page, unpressed", from(GIT, false)], ["another plugin's page", from(builtinPluginUuid("coding"), true)], ...Object.entries(others).map(([who, caller]) => [who, as(caller)] as const)] as const) {
    const asked = await stage(client).catch((error: { code?: string }) => error);
    // Some may not ask at all; none that may gets it done by asking.
    if (!("review_id" in asked)) { assert.match(String(asked.code), /^actions\./u, who); continue; }
    assert.deepEqual([asked.outcome, pending(), f.git("diff", "--cached", "--name-only")], [undefined, 1, ""], who);
    assert.equal((await page.invoke(gitActions.withdrawOperation, { review_id: asked.review_id })).withdrawn, true, who);
  }
  assert.equal((await stage(as({ audience: "agent", principal: { kind: "assistant" } }))).outcome, undefined, "an AI may ask");
  await assert.rejects(stage(page), { code: "actions.conflict" }, "what waits for them comes first");
  for (const row of reviews().list(f.projectId)) if (reviews().receipt(row.review_id)?.status === "pending") await page.invoke(gitActions.withdrawOperation, { review_id: row.review_id });

  const staged = await stage(page);
  assert.deepEqual([staged.outcome, pending(), f.git("diff", "--cached", "--name-only").trim()], ["succeeded", 0, "README.md"]);
  // Said as it is when it did not work, and nothing is left waiting.
  const hook = join(f.repo, ".git", "hooks", "pre-commit");
  await writeFile(hook, "#!/bin/sh\necho no >&2\nexit 1\n", { mode: 0o755 });
  const refused = await ask(page, { action: "commit", message: "work" });
  assert.deepEqual([refused.outcome, pending(), head()], ["failed", 0, first]);
  await rm(hook);

  const made = await ask(page, { action: "commit", message: "work\n\nwhy" });
  assert.deepEqual([made.outcome, f.git("log", "-1", "--format=%P|%s").trim()], ["succeeded", `${first}|work`]);
  const [record] = (await page.invoke(gitActions.operations, { workspace_id })).items;
  assert.deepEqual([record!.review_id, record!.outcome, record!.decided_by], [made.review_id, "succeeded", person.actor_id], "it is on record as decided by them");
  await assert.rejects(ask(page, { action: "commit-undo", commit: first }), { code: "git.changed", text_key: "git.error.undo.moved" }, "only the commit they saw");
  assert.equal((await ask(page, { action: "commit-undo", commit: head() })).outcome, "succeeded");
  assert.deepEqual([head(), f.git("status", "--porcelain"), await readFile(join(f.repo, "README.md"), "utf8")], [first, "M  README.md\n", "changed\n"], "the change is staged again, and the file is as it was");
  await assert.rejects(ask(page, { action: "commit-undo", commit: first }), { text_key: "git.error.undo.first-or-merge" });

  assert.equal((await ask(page, { action: "commit", message: "work" })).outcome, "succeeded");
  f.git("init", "-q", "--bare", join(f.root, "remote.git")); f.git("remote", "add", "origin", join(f.root, "remote.git"));
  const push = await page.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision: await revision(), operation: { action: "push", remote: "origin", set_upstream: true } });
  assert.deepEqual([push, pending()], [{ review_id: push.review_id }, 1], "a push leaves this computer: it waits, whoever asks");
  await page.invoke(gitActions.withdrawOperation, { review_id: push.review_id });
  f.git("push", "-q", "-u", "origin", "main");
  await assert.rejects(ask(page, { action: "commit-undo", commit: head() }), { text_key: "git.error.undo.pushed" });
});

test("postChunkedJson passes final=true only on the executing POST and preserves 1-arg callers", async () => {
  const smallSeen: Array<{ body: unknown; final: boolean }> = [];
  const smallReply = await postChunkedJson({ message: "short" }, async (body, final) => {
    smallSeen.push({ body, final });
    return { ok: true };
  });
  assert.deepEqual(smallReply, { ok: true });
  assert.deepEqual(smallSeen, [{ body: { message: "short" }, final: true }]);

  const largePayload = { message: "x".repeat(70_000) };
  const chunkSeen: Array<{ finalArg: boolean; payloadFinal: boolean }> = [];
  const largeReply = await postChunkedJson(largePayload, async (body, final) => {
    const chunk = (body as { chunked_json: { final: boolean } }).chunked_json;
    chunkSeen.push({ finalArg: final, payloadFinal: chunk.final });
    return final ? { done: true } : ({ accepted: true } as unknown as { done: true });
  });
  assert.deepEqual(largeReply, { done: true });
  assert.ok(chunkSeen.length >= 3, `expected >=3 chunks, got ${chunkSeen.length}`);
  for (let i = 0; i < chunkSeen.length; i++) {
    const expected = i === chunkSeen.length - 1;
    assert.deepEqual(chunkSeen[i], { finalArg: expected, payloadFinal: expected }, `chunk ${i}`);
  }

  // Backward compatibility: existing 1-arg callbacks compile and receive the final reply.
  let oneArgCalls = 0;
  const oneArgReply = await postChunkedJson(largePayload, async _body => {
    oneArgCalls += 1;
    return oneArgCalls;
  });
  assert.equal(oneArgReply, chunkSeen.length);
});

test("P1-14 >32k chunked local_press commit spends the single-use press credential only on the final chunk and commits immediately", { timeout: 120_000 }, async t => {
  const homeDir = await mkdtemp(join(tmpdir(), "git-chunked-press-"));
  const s = await openTestHome(t, { homeDirectory: homeDir });
  t.after(async () => {
    await s.close();
    await s.host.close();
    await rm(homeDir, { recursive: true, force: true });
  });

  const GIT = builtinPluginUuid("git");
  const project = await s.createProject("ChunkedPress", [GIT]);
  const repo = join(homeDir, "repo");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  for (const [key, value] of [["user.name", "Lin"], ["user.email", "lin@example.test"], ["commit.gpgsign", "false"]] as const) git("config", key, value);
  await writeFile(join(repo, "README.md"), "initial\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const first = git("rev-parse", "HEAD").trim();

  const { workspace_id } = await setProjectDefaultFolder(s.web, project.project_id, repo);
  await writeFile(join(repo, "README.md"), "changed\n");
  git("add", "README.md");

  const apiBase = `${s.origin}/projects/${encodeURIComponent(project.project_id)}/api`;
  const openPage = await fetch(`${apiBase}/host/plugin-pages`, {
    method: "POST",
    headers: { origin: s.origin, "content-type": "application/json", "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ plugin_id: GIT }),
  });
  assert.equal(openPage.status, 200);
  const { page_id } = await openPage.json() as { page_id: string };

  const sourceBundle = buildSync({
    stdin: { contents: 'export { ask } from "./plugins/native/git/src/browser/source.ts";', resolveDir: process.cwd() },
    platform: "browser", format: "iife", globalName: "gitSource", conditions: ["molis-work-frame"], bundle: true, write: false,
  }).outputFiles[0]!.text;
  const makeEl = (): Record<string, unknown> => {
    const node: Record<string, unknown> = {
      hidden: false, disabled: false, readOnly: false, title: "", value: "", checked: false,
      textContent: "", innerHTML: "", dataset: {},
      classList: { toggle() {} },
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      replaceChildren() {}, append() {}, setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
      hasAttribute: () => false, contains: () => false, focus() {},
      checkVisibility: () => false,
    };
    return node;
  };
  const vmContext: Record<string, unknown> = {
    document: { documentElement: {}, hasFocus: () => false, activeElement: null, createElement: () => makeEl() },
    window: {},
    crypto,
    AbortSignal,
    DOMException,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    molisWorkRequest: { show() {}, toast() {} },
  };
  runInNewContext(pageTextScript("zh", "git") + "\n" + sourceBundle, vmContext);
  const askFromBrowser = (vmContext.gitSource as { ask: (...args: unknown[]) => Promise<{ error: unknown } | null> }).ask;

  const issuer = createInteractionCredentialIssuer({ now: () => 1_000 });
  const wallet = createInteractionCredentialWallet({ now: () => 1_000 });
  const operationPosts: Array<{ pressedFlag: boolean; spent: boolean; chunkFinal: boolean | undefined }> = [];
  const hostRequest = async (path: string, method: "GET" | "POST" = "GET", body?: unknown, _signal?: AbortSignal, pressed?: boolean) => {
    let spent = false;
    const headers: Record<string, string> = {
      origin: s.origin,
      "x-molis-work-control-token": s.controlToken,
      "x-molis-plugin-page": page_id,
    };
    if (method === "POST") {
      headers["content-type"] = "application/json";
      headers["x-molis-work-idempotency-key"] = randomUUID();
      if (pressed) {
        const credential = wallet.take();
        if (credential !== undefined && issuer.consume(credential)) {
          spent = true;
          headers[PLUGIN_PAGE_PRESS_HEADER] = "1";
        }
      }
      if (path === "/operations") {
        const chunk = body && typeof body === "object" && "chunked_json" in body
          ? (body as { chunked_json: { final: boolean } }).chunked_json
          : undefined;
        operationPosts.push({ pressedFlag: Boolean(pressed), spent, chunkFinal: chunk?.final });
      }
    }
    const response = await fetch(`${apiBase}/plugins/${GIT}${path}`, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    const payload = await response.json();
    if (!response.ok) throw Object.assign(new Error(String((payload as { error?: string }).error ?? "Request failed")), { status: response.status, ...payload });
    return payload;
  };

  const elements = new Map<string, Record<string, unknown>>();
  const q = (selector: string) => {
    let found = elements.get(selector);
    if (!found) {
      found = makeEl();
      if (selector === "[data-git-branches]") found.hidden = true;
      elements.set(selector, found);
    }
    return found;
  };

  const summaryRes = await hostRequest(`/summary?workspace_id=${encodeURIComponent(workspace_id)}`, "GET") as { summary: Record<string, unknown> };
  assert.ok(summaryRes.summary);

  const longMessage = "feat: chunked local_press commit\n\n" + "保留完整提交说明 ".repeat(5_000) + "EXACT-TAIL";
  assert.ok(longMessage.length > 32_000);

  const abort = new AbortController();
  const formEntry = { key: `form:${workspace_id}`, value: { message: longMessage, prTitle: "", prBody: "", prBase: "", prDraft: false, prepared: [] as unknown[] } };
  const page: Record<string, unknown> = {
    host: { root: makeEl(), pluginId: GIT, request: hostRequest, showReviews: async () => {} },
    lifetime: { alive: true, visible: true, signal: abort.signal, assertCurrent() {} },
    q,
    hooks: {
      paintPager() {}, paintFoot() {}, paintSource() {}, refresh: async () => {}, loadSource: async () => true,
      openDiff: async () => {}, openConflict: async () => ({ kind: "list" }), openPullRequest: async () => {},
      paintPullRequest() {}, openReview: async () => {}, refreshPrepared: async () => {},
      stageFiles: async () => {}, prepare: async () => {}, clearOutcome() {}, refusedElsewhere() {},
      remember: () => false, settleFocus() {}, readPulls() {},
    },
    drafts: { write: async (_key: string, value: typeof formEntry.value) => { formEntry.value = value; }, edit() {} },
    formDraft: { workspace: workspace_id, entry: formEntry },
    conflictDraft: null,
    viewSignal: abort.signal,
    workspace: workspace_id,
    workspaceName: "repo",
    generation: 1,
    resultSelection: { kind: "list" },
    reopen: null,
    view: null,
    changeRows: [],
    changesCursor: null,
    rowsSettled: (draw: () => void) => draw(),
    picks: { staged: new Set(), changes: new Set() },
    landed: new Set(),
    unshown: new Set(),
    nextStep: null,
    committing: null,
    committed: null,
    records: [],
    operationsCursor: null,
    operationsTicket: 0,
    summary: summaryRes.summary,
    draft: "",
    handedMessage: "",
    busy: false,
    lastPrepared: null,
    afterRead: null,
    asked: null,
    waiting: null,
    inPlace: null,
    working: 0,
    whenIdle() {},
    refreshButton: makeEl(),
    status: makeEl(),
    scStatus: makeEl(),
    heard: makeEl(),
    notice: makeEl(),
    message: Object.assign(makeEl(), { value: longMessage }),
    action: makeEl(),
    conflictText: makeEl(),
    detail: makeEl(),
    home: makeEl(),
    body: makeEl(),
    operations: makeEl(),
    reviews: makeEl(),
  };

  // Issue one single-use credential for the Commit button press.
  wallet.receive(issuer.issue());
  const commitError = await askFromBrowser(page, { action: "commit", message: longMessage }, "提交", null, summaryRes.summary.revision, true);
  assert.equal(commitError, null, "chunked local_press commit should succeed without refusal");
  assert.ok(operationPosts.length >= 2, `expected multi-chunk POSTs for >32k commit, got ${operationPosts.length}`);
  for (let i = 0; i < operationPosts.length; i++) {
    const isFinal = i === operationPosts.length - 1;
    assert.deepEqual(
      operationPosts[i],
      { pressedFlag: isFinal, spent: isFinal, chunkFinal: isFinal },
      `POST chunk ${i}: press credential must be spent only on the final chunk`,
    );
  }
  const pendingAfterCommit = await s.web.get<{ reviews: unknown[] }>(`/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews?status=pending`);
  assert.equal(pendingAfterCommit.reviews.length, 0, "chunked local_press commit must run immediately without creating a pending review card");
  assert.notEqual(git("rev-parse", "HEAD").trim(), first, "HEAD must advance immediately");
  assert.equal(git("log", "-1", "--format=%B"), `${longMessage}\n`, "full >32k commit message must be preserved intact");

  // Non-pressed chunked commit (`byPress = false`) never spends the wallet credential on any chunk and waits on a review card.
  await writeFile(join(repo, "README.md"), "changed-again\n");
  git("add", "README.md");
  const nextSummary = await hostRequest(`/summary?workspace_id=${encodeURIComponent(workspace_id)}`, "GET") as { summary: Record<string, unknown> };
  page.workspace = workspace_id;
  page.summary = nextSummary.summary;
  page.formDraft = { workspace: workspace_id, entry: formEntry };
  page.waiting = null;
  page.lastPrepared = null;
  operationPosts.length = 0;
  wallet.receive(issuer.issue());
  const nonPressedError = await askFromBrowser(page, { action: "commit", message: longMessage }, "提交", null, nextSummary.summary.revision, false);
  assert.equal(nonPressedError, null);
  assert.ok(operationPosts.length >= 2);
  assert.ok(operationPosts.every(post => !post.pressedFlag && !post.spent), "byPress=false must never spend the press credential");
  assert.notEqual(wallet.take(), undefined, "unused press credential remains intact in wallet");
  const pendingAfterNonPressed = await s.web.get<{ reviews: unknown[] }>(`/projects/${encodeURIComponent(project.project_id)}/api/agent/reviews?status=pending`);
  assert.equal(pendingAfterNonPressed.reviews.length, 1, "non-pressed commit waits on a review card");
});
