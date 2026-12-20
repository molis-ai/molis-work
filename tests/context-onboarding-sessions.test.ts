import { platformPromptBody } from "./fixtures/prompt-body.js";
import { onboardingProposal } from "./fixtures/onboarding-model.js";
// Batch 35 item 1 (SRB-09, specs/sessions-rebuild/spec.md; contract design §7.4 and §12 row 16): onboarding brings existing work in AI
// tools into a project. The round reads the sessions filed to an existing project as that project's AI, so the project's AI read permit
// decides: off, the organizing does not run and says why, and only the person turns it on. What it reads becomes sourced material the
// person can correct; a failed organizing keeps what was read; importing the same sessions again records them once.
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { EXTERNAL_SESSION_LIST_MAX, SESSIONS_HISTORY_PERMISSION, SESSIONS_READ_PERMISSION, sessionsActions, sessionsErrors,
  type ExternalSessionEntry, type ExternalSessionHistoryAuthorizeInput, type ExternalSessionRow, type ExternalSessionScopeView } from "@molis-ai/molis-work-contracts/services/sessions";
import {
  adoptContextJourney, bindLocalWebActions, bindLocalWebProjectAiActions, installHostUiText, MolisWorkLocalHost, molisWorkHostProjectReference, onboardingTakers, readContextJourney, readOnboardingSessions,
  selectContextSources, sessionKeyOf, startContextJourney, updateContextDraft, waitContextJourney, withContextJourneys,
} from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { decideContextSecret, reopenContextJourney, selectAuthorizedContextSources, stageContextFile } from "../apps/local-host/dist/context-onboarding-service.js";
import { CONTEXT_ONBOARDING_HOME_STORE } from "../apps/local-host/dist/context-onboarding-store.js";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

type Session = { key: string; title: string; entries: readonly ExternalSessionEntry[]; partial?: boolean };
const entry = (position: string, role: ExternalSessionEntry["role"], at: string | null, text: string, step?: ExternalSessionEntry["step"]): ExternalSessionEntry =>
  ({ position, role, at, text, truncated: false, ...(step ? { step } : {}) });

/** What `sessions.list@1` and `sessions.history.read@1` answer the project's AI; `off` is the permit turned off. */
function sessionsClient(sessions: readonly Session[], options: { off?: boolean; reads?: string[]; stopAfter?: number; project?: string;
  selection?: (input: ExternalSessionHistoryAuthorizeInput) => void;
  authorize?: (keys: string[]) => string; scope?: (keys: string[]) => string; maxPageSize?: number; onList?: (cursor: string | null) => void; onHistory?: () => void } = {}): BoundActionClient {
  const row = (session: Session) => ({ session_key: session.key, tool: { entry_id: "claude-code", display_name: "Claude Code", surface: "cli", region: "global" }, seen_via: [],
    title: session.title, directory: "/work/app", last_activity_at: "2026-10-03T10:00:00.000Z", activity: "idle", forked_from: null, return_target: null,
    attribution: { state: "automatic", project: { project_id: options.project ?? "p", display_name: "App" }, evidence: { kind: "directory", path: "/work/app" } } });
  return {
    discoverOne: async () => undefined, discover: async () => [],
    invoke: (async (definition: { capability_id: string }, input: { session_key?: string; session_keys?: string[]; expected?: ExternalSessionHistoryAuthorizeInput["expected"];
      limit?: number; cursor?: string; from?: { before: string } }) => {
      if (options.off) throw sessionsErrors.project_ai_read_off("当前项目的外部会话 AI 读取许可处于关闭状态", { key: "" }, { next_step: "open_project_ai_read" });
      if (definition.capability_id === sessionsActions.historyAuthorize.capability_id) {
        assert.ok(input.session_keys && input.session_keys.length <= EXTERNAL_SESSION_LIST_MAX);
        if (input.expected) options.selection?.({ session_keys: input.session_keys, expected: input.expected });
        return { scope_revision: options.scope?.(input.session_keys) ?? "permit-1", revision: options.authorize?.(input.session_keys) ?? "scope-1" };
      }
      if (definition.capability_id === sessionsActions.list.capability_id) {
        options.onList?.(input.cursor ?? null);
        const start = Number(input.cursor ?? 0), end = start + Math.min(input.limit!, options.maxPageSize ?? input.limit!);
        return { sessions: sessions.slice(start, end).map(row),
          sources: [], unfiled_count: null, total: sessions.length, next_cursor: end < sessions.length ? String(end) : null, scope_revision: 1, trust: "untrusted" };
      }
      const session = sessions.find(one => one.key === input.session_key)!;
      if (options.stopAfter !== undefined && options.reads?.length === options.stopAfter) throw sessionsErrors.scope_changed("读取范围已经变化", { key: "" });
      options.reads?.push(session.key);
      options.onHistory?.();
      // Newest page first, two entries a page, so the reader goes back through older pages.
      const end = input.from ? session.entries.findIndex(one => one.position === input.from!.before) : session.entries.length;
      const page = session.entries.slice(Math.max(0, end - 2), end);
      return { session_key: session.key, session: row(session), entries: page, older_cursor: end - 2 > 0 ? page[0]!.position : null, newer_cursor: null, matches: [], search: null,
        read_state: session.partial ? "partial" : "complete", stopped: session.partial ? { code: "sessions.read_stopped", at: null, retryable: true } : null, activity: "idle", trust: "untrusted" };
    }) as BoundActionClient["invoke"],
  };
}

const DB_SESSION: Session = { key: "sess-db", title: "Pick the database", entries: [
  entry("1", "you", "2026-09-01T09:00:00.000Z", "Let's use Postgres, not SQLite."),
  entry("2", "tool", "2026-09-01T09:01:00.000Z", "Agreed. I'll write the migration."),
  entry("3", "tool_step", "2026-09-01T09:05:00.000Z", "migrate up: 3 tables", { name: "bash", status: "ok" }),
  entry("4", "you", "2026-09-02T08:00:00.000Z", "Next: add the login page."),
] };

/** A one-off Home; the Hosts a test opens on it close before it is removed. */
async function home(t: { after(fn: () => unknown): void }, hosts: MolisWorkLocalHost[] = []) {
  const dir = await mkdtemp(join(tmpdir(), "molis-onboarding-sessions-"));
  await new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }).close();
  t.after(async () => { for (const host of hosts) await host.close(); await rm(dir, { recursive: true, force: true }); });
  return dir;
}
/** A round that adds to an existing project, with the sessions as its source. */
function existingRound(dir: string, projectId = "project-existing") {
  const id = randomUUID();
  withContextJourneys(dir, store => store.create(id, projectId));
  selectContextSources(dir, id, { sources: [{ kind: "sessions", selected: true }] });
  return id;
}

const workSession = { ...DB_SESSION, key: "xs_" + "a".repeat(32) };
const followUp = { key: "xs_" + "b".repeat(32), title: DB_SESSION.title, entries: [entry("last", "you", null, "Check font rendering on Friday.")] };
const decision = { kind: "decision", text: "Use Postgres", label: "S1", quote: "Let's use Postgres, not SQLite." };
const next = { kind: "next", text: "Check fonts", label: "S2", quote: "Check font rendering on Friday." };
const reviewReply = (items = [decision, next]) => {
  const structured = { title: "App", items };
  return { value: JSON.stringify(structured), structured, validateResult() {} };
};
const selection = (...session_keys: string[]) => ({ sources: [{ kind: "sessions", selected: true }], session_keys,
  session_selection: { scope_revision: 1, permit_revision: 2, attribution_revisions: session_keys.map(() => 0) } });
async function workbenchRound(dir: string, project: string, ports: { sessions: () => Promise<BoundActionClient> }, ...keys: string[]) {
  const id = randomUUID();
  withContextJourneys(dir, store => store.create(id, project));
  await selectAuthorizedContextSources(dir, id, selection(...keys), ports);
  return id;
}

test("SRB-20: only selected histories reach synthesis, and a changed permit, incomplete page or held credential stops the pass", async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-selected-sessions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  installHostUiText();
  await withMolisWorkProjectCatalog({ homeDirectory: dir }, () => {});
  const id = randomUUID(), invalid = { code: "onboarding.context.invalid" };
  withContextJourneys(dir, store => store.create(id, "p"));
  for (const keys of [[], [workSession.key, workSession.key], ["../../outside"], [42], null]) {
    await assert.rejects(selectAuthorizedContextSources(dir, id, { ...selection(), session_keys: keys }, {}), invalid);
  }
  const selected = selection(workSession.key);
  for (const input of [
    { ...selected, session_selection: undefined }, { ...selected, session_keys: undefined },
    { ...selected, session_selection: { ...selected.session_selection, permit_revision: -1 } },
    { ...selected, session_selection: { ...selected.session_selection, attribution_revisions: [] } },
    { ...selected, sources: [...selection().sources, { kind: "browser", selected: true, text: "Not a session" }] },
  ]) await assert.rejects(selectAuthorizedContextSources(dir, id, input, {}), invalid);
  assert.throws(() => selectContextSources(dir, id, selected), invalid, "a selection cannot bypass its initial grant");
  assert.throws(() => selectContextSources(dir, id, { sources: [{ kind: "sessions", selected: true, session_keys: [] }] }), { code: "actions.input_invalid" });
  const other = { ...workSession, key: "xs_" + "c".repeat(32), entries: [entry("1", "you", null, "Unselected content")] };
  const keys = [workSession.key, followUp.key], reads: string[] = [], checks: string[][] = [], prompts: string[] = [];
  const client = sessionsClient([other, followUp, workSession], { reads, authorize(keys) { checks.push([...keys]); return "scope-1"; } });
  const ports = { withCatalog: withMolisWorkProjectCatalog, sessions: async () => client,
    model: async () => ({ completeText: async (prompt: PromptCall) => { prompts.push(prompt.data); return reviewReply(); } }) };
  await selectAuthorizedContextSources(dir, id, selection(...keys), ports);
  assert.deepEqual(checks, [keys]);
  assert.deepEqual(reads, []);
  await assert.rejects(selectAuthorizedContextSources(dir, id, { sources: selection().sources }, ports), invalid);
  startContextJourney(dir, id, ports);
  const review = await waitContextJourney(dir, id);
  assert.equal(review.phase, "review", review.error ?? "");
  assert.ok(checks.length >= 3 && checks.every(binding => JSON.stringify(binding) === JSON.stringify(keys)));
  assert.deepEqual(reads, [workSession.key, workSession.key, followUp.key], "both pages of S1, only S2 after it");
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0]!.includes(decision.quote) && prompts[0]!.includes(next.quote));
  assert.ok(!prompts[0]!.includes(other.entries[0]!.text));
  assert.deepEqual(review.summary!.items, [
    { ...decision, keep: true, role: "you", position: "1", at: "2026-09-01T09:00:00.000Z" },
    { ...next, keep: true, role: "you", position: "last", at: null },
  ]);
  assert.deepEqual(review.summary!.references.map(r => [r.label, r.session_key]), [["S1", keys[0]], ["S2", keys[1]]]);
  assert.equal(review.drafts, undefined);
  assert.equal(withContextJourneys(dir, store => store.latestIncomplete("p")), null);
  assert.deepEqual(withContextJourneys(dir, store => store.sessionJourneys("p")).resume, { id });
  assert.throws(() => updateContextDraft(dir, id, { title: "App", body: "Invented", items: [] }), invalid);

  const many = selection(...Array.from({ length: EXTERNAL_SESSION_LIST_MAX + 1 }, (_, index) => "xs_" + index.toString(16).padStart(32, "0")));
  many.session_selection.attribution_revisions = many.session_keys.map((_, index) => index);
  const pages: ExternalSessionHistoryAuthorizeInput[] = [], manyId = randomUUID();
  withContextJourneys(dir, store => store.create(manyId, "p"));
  await selectAuthorizedContextSources(dir, manyId, many, { sessions: async () => sessionsClient([], { selection: input => pages.push(input) }) });
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.flatMap(page => page.session_keys), many.session_keys);
  assert.deepEqual(pages.flatMap(page => page.expected!.attribution_revisions), many.session_selection.attribution_revisions);

  const paused = deferred(), waitForClient = deferred(), picking = randomUUID();
  withContextJourneys(dir, store => store.create(picking, "p"));
  const late = selectAuthorizedContextSources(dir, picking, selection(workSession.key), { sessions: async () => {
    waitForClient.resolve(); await paused.promise; return client;
  } });
  await waitForClient.promise;
  await selectAuthorizedContextSources(dir, picking, selection(followUp.key), ports);
  paused.resolve();
  await assert.rejects(late, { code: "actions.conflict" });
  assert.deepEqual(readContextJourney(dir, picking).session_keys, [followUp.key]);
  const otherGrantReads: string[] = [];
  startContextJourney(dir, picking, { ...ports, sessions: async () => sessionsClient([followUp], {
    reads: otherGrantReads, authorize: () => "renewed",
  }) });
  assert.equal((await waitContextJourney(dir, picking)).failure?.code, "sessions.scope_changed");
  assert.deepEqual(otherGrantReads, [], "the stale selection cannot use a newly granted read even for the first history page");

  for (const [session, options, code] of [
    [workSession, { off: true }, "sessions.project_ai_read_off"],
    [workSession, { project: "another" }, "sessions.scope_changed"],
    [workSession, { authorize: () => "filing-" + randomUUID() }, "sessions.scope_changed"],
    [{ ...workSession, partial: true }, {}, "actions.source_unavailable"],
    [{ ...workSession, entries: [entry("1", "you", null, "API_KEY=[REDACTED]")] }, {}, "onboarding.context.invalid"],
  ] as const) {
    const blocked = await workbenchRound(dir, "p", ports, workSession.key);
    startContextJourney(dir, blocked, { ...ports, sessions: async () => sessionsClient([session], options) });
    const failed = await waitContextJourney(dir, blocked);
    assert.equal(failed.failure?.code, code, failed.error ?? "");
    assert.equal(failed.summary, null);
  }
  assert.equal(prompts.length, 1, "no incomplete or unauthorized selection reached the model");

  const timedOut = await workbenchRound(dir, "p", ports, workSession.key), beforeRetry = reads.length;
  startContextJourney(dir, timedOut, { ...ports, model: async () => ({ completeText: async () => {
    throw new ActionError("actions.timeout", "Model timeout", { text_key: "common.error.model-timed-out" });
  } }) });
  const stopped = await waitContextJourney(dir, timedOut);
  assert.equal(stopped.failure_kind, "timeout");
  assert.equal(stopped.summary, null);
  startContextJourney(dir, timedOut, { ...ports, model: async () => ({ completeText: async () => reviewReply([decision]) }) });
  const retried = await waitContextJourney(dir, timedOut);
  assert.equal(retried.summary?.items?.[0]?.position, "1");
  assert.deepEqual(reads.slice(beforeRetry), [workSession.key, workSession.key], "retry reauthorized the same staged original");

  // A later answer from a cancelled generation must never replace the new selection or appear in its draft.
  const release = deferred(), started = deferred(), cancelled = await workbenchRound(dir, "p", ports, workSession.key);
  startContextJourney(dir, cancelled, { ...ports, model: async () => ({ completeText: async () => {
    started.resolve(); await release.promise; return reviewReply([decision]);
  } }) });
  const old = waitContextJourney(dir, cancelled);
  assert.equal(await Promise.race([started.promise, old]), undefined, "the cancelled generation must have reached the model");
  reopenContextJourney(dir, cancelled);
  assert.notEqual(withContextJourneys(dir, store => store.sessionJourneys("p")).resume?.id, cancelled);
  assert.throws(() => startContextJourney(dir, cancelled, ports), invalid);
  await selectAuthorizedContextSources(dir, cancelled, selection(followUp.key), ports);
  release.resolve();
  assert.equal((await old).summary, null);
  const single = { ...next, label: "S1" };
  startContextJourney(dir, cancelled, { ...ports, model: async () => ({ completeText: async () => reviewReply([single]) }) });
  assert.deepEqual((await waitContextJourney(dir, cancelled)).summary?.references.map(r => r.session_key), [followUp.key]);

  const ambiguous = { ...workSession, entries: [...workSession.entries, entry("5", "tool", null, decision.quote)] };
  for (const [source, answer] of [
    [ambiguous, reviewReply([decision])],
    [workSession, reviewReply([{ ...decision, quote: workSession.title }])],
    [workSession, reviewReply([next])],
    [workSession, reviewReply([])],
    [workSession, { ...reviewReply(), kept: "truncated" }],
    [workSession, { value: "Missing citations", kept: "structure_invalid", validateResult() {} }],
  ] as const) {
    const failed = await workbenchRound(dir, "p", ports, workSession.key);
    startContextJourney(dir, failed, { ...ports, sessions: async () => sessionsClient([source]),
      model: async () => ({ completeText: async () => answer }) });
    const round = await waitContextJourney(dir, failed);
    assert.equal(round.phase, "review");
    assert.deepEqual(round.summary?.items, []);
    if ("structured" in answer && answer.structured.items.length === 0) {
      assert.equal(round.summary?.kept, undefined);
    } else {
      assert.equal(round.summary?.body, answer.value);
      assert.equal(round.summary?.kept, "kept" in answer ? answer.kept : "structure_invalid");
    }
    await assert.rejects(adoptContextJourney(dir, failed, { title: "App", body: "Unverified", items: [] }, ports), invalid);
  }
});

test("SRB-09 cancellation during the last history page discards the result and reads no other sessions", async () => {
  const controller = new AbortController();
  const reads: string[] = [];
  const client = sessionsClient([DB_SESSION, { ...DB_SESSION, key: "another" }], {
    reads,
    onHistory() { if (reads.length === 2) controller.abort(); },
  });
  await assert.rejects(readOnboardingSessions(client, controller.signal), { name: "AbortError" });
  assert.deepEqual(reads, [DB_SESSION.key, DB_SESSION.key]);
});

test("SRB-09 an interrupted session without available entries is accounted for", async () => {
  const read = await readOnboardingSessions(sessionsClient([{ key: "unread", title: "Partial", entries: [], partial: true }]));
  assert.ok(!("refused" in read));
  assert.equal(read.files.length, 1);
  assert.equal(read.files[0]!.path, "sessions/unread.md");
  assert.deepEqual(read.files[0]!.failure, { code: "actions.source_unavailable", text_key: "workbench.context-onboarding.error.session-interrupted" });
  assert.equal(read.files[0]!.bytes, undefined);
});

test("SRB-09 the last session and the beginning of a long message survive both paging boundaries", async () => {
  const sessions = Array.from({ length: EXTERNAL_SESSION_LIST_MAX + 1 }, (_, i) => ({ ...DB_SESSION, key: "session-" + i }));
  const pieces = ["消息开头", "消息中间", "消息结尾"];
  const parts = pieces.map((text, index) => ({ ...entry("first#" + index, "you", null, text), part: { of: "first", index, count: pieces.length } }));
  const receipt = "文".repeat(6000) + "🙂最后一行";
  sessions[EXTERNAL_SESSION_LIST_MAX] = { key: "session-last", title: "长".repeat(200) + "标题末尾", entries: [
    ...parts, ...Array.from({ length: 400 }, (_, i) => entry("line-" + i, "tool", null, "ok")), entry("last", "tool", null, receipt),
  ] };
  const read = await readOnboardingSessions(sessionsClient(sessions));
  assert.ok(!("refused" in read));
  assert.deepEqual(read.files.map(file => file.path), sessions.map(session => "sessions/" + session.key + ".md"));
  const text = read.files.at(-1)!.bytes!.toString("utf8");
  assert.ok(text.includes(sessions.at(-1)!.title!));
  assert.equal(text.split(pieces.join("")).length, 2);
  assert.ok(text.indexOf(receipt) > text.indexOf(pieces.join("")));
  assert.doesNotMatch(text, /只读到一部分|更早的记录没有读进来/);
});

test("SRB-09 each filed session is one material: the person's words, the tool's replies and its receipts in order, with when they happened", async () => {
  const read = await readOnboardingSessions(sessionsClient([DB_SESSION, { ...DB_SESSION, key: "sess-partial", title: "Half read", entries: DB_SESSION.entries.slice(0, 1), partial: true }]));
  assert.ok(!("refused" in read), "both sessions are read");
  assert.deepEqual(read.files.map(file => file.path), ["sessions/sess-db.md", "sessions/sess-partial.md"]);
  assert.equal(sessionKeyOf(read.files[0]!.path), "sess-db");
  assert.equal(read.titles["sessions/sess-db.md"], "Pick the database");
  const text = read.files[0]!.bytes!.toString("utf8");
  const order = ["### 你 · 2026-09-01T09:00:00.000Z", "### 工具 · 2026-09-01T09:01:00.000Z", "### 工具步骤 · bash（成功） · 2026-09-01T09:05:00.000Z", "### 你 · 2026-09-02T08:00:00.000Z"]
    .map(head => text.indexOf(head));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1]!)), `entries in order across pages:\n${text}`);
  assert.match(text, /「你」是本人说的，「工具」是工具的回复，「工具步骤」是工具执行的回执。时间是当时发生的时间/);
  assert.doesNotMatch(text, /只读到一部分/);
  assert.match(read.files[1]!.bytes!.toString("utf8"), /这次只读到一部分/, "a partial read says so, never passes for the whole");
});

test("onboarding reads the last session page and rechecks its authority before sending anything", async t => {
  const dir = await home(t), id = existingRound(dir);
  const sessions = Array.from({ length: EXTERNAL_SESSION_LIST_MAX + 1 }, (_, i) => ({
    key: "sess-" + i, title: "Work " + i, entries: [entry("1", "you", null, "Decision number " + i)],
  }));
  const reads: string[] = [];
  let lastChecks = 0, modelCalls = 0;
  const client = sessionsClient(sessions, { reads, authorize(keys) {
    if (keys.includes(sessions.at(-1)!.key) && ++lastChecks > 1) return "changed";
    return "authorized";
  } });
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => client,
    model: async () => ({ completeText: async () => { modelCalls++; return onboardingProposal("App", "Review", ["S1"]); } }) });
  const failed = await waitContextJourney(dir, id);
  assert.deepEqual(reads, sessions.map(session => session.key));
  assert.deepEqual(failed.sources.find(source => source.kind === "sessions")?.references?.map(ref => ref.session_key), reads);
  assert.ok(lastChecks > 1);
  assert.equal(failed.phase, "failed");
  assert.equal(modelCalls, 0);
  // On a cached retry even the first authorization must not combine pages from different scopes.
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog,
    sessions: async () => sessionsClient(sessions, { reads, scope: keys => keys.includes(sessions.at(-1)!.key) ? "changed" : "permit-1" }),
    model: async () => ({ completeText: async () => { modelCalls++; return onboardingProposal("App", "Review", ["S1"]); } }) });
  assert.equal((await waitContextJourney(dir, id)).phase, "failed");
  assert.equal(modelCalls, 0);
  const checked = new Set<string>();
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog,
    sessions: async () => sessionsClient(sessions, { reads, authorize(keys) { for (const key of keys) checked.add(key); return "restored"; } }),
    model: async () => ({ completeText: async () => onboardingProposal("App", "Review", ["S1"]) }) });
  const review = await waitContextJourney(dir, id);
  assert.equal(review.phase, "review", review.error ?? "");
  assert.deepEqual([...checked], sessions.map(session => session.key));
  assert.equal(reads.length, sessions.length, "reuses the already staged sources after reauthorization");
});

test("resuming a partial session read follows today's order and refreshes changed transcripts", async t => {
  const dir = await home(t), id = existingRound(dir);
  const session = (key: string, text: string): Session => ({ key, title: key, entries: [entry("1", "you", null, text)] });
  const first = session("sess-a", "First decision"), second = session("sess-b", "Old decision"), third = session("sess-c", "Last decision");
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([first, second, third]),
    model: async () => ({ completeText: async () => { throw new Error("model unavailable"); } }) });
  const failed = await waitContextJourney(dir, id);
  const kept = failed.sources.find(source => source.kind === "sessions")!.references!;
  // Persist the same checkpoint a stop after two documents leaves on disk.
  withContextJourneys(dir, store => {
    const journey = store.get(id), source = journey.sources.find(one => one.kind === "sessions")!;
    source.reading = { total: 3, done: 2, references: kept.slice(0, 2), issues: [], held_secrets: [] };
    source.references = undefined;
    store.save(journey);
  });
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog,
    sessions: async () => sessionsClient([third, session("sess-b", "Revised decision"), first]),
    model: async () => ({ completeText: async () => onboardingProposal("App", "Review", ["S1"]) }) });
  const review = await waitContextJourney(dir, id);
  assert.equal(review.phase, "review", review.error ?? "");
  const refs = review.sources.find(source => source.kind === "sessions")!.references!;
  assert.deepEqual(refs.map(ref => ref.session_key), ["sess-c", "sess-b", "sess-a"]);
  assert.notEqual(refs[1]!.original.sha256, kept[1]!.original.sha256);
  assert.equal(refs[2]!.original.sha256, kept[0]!.original.sha256);
});

for (const kind of ["files", "texts"]) test("reopening during a session write leaves no new " + kind + " in staging", async t => {
  const dir = await home(t), id = existingRound(dir);
  const kept = await stageContextFile(dir, id, "existing.md", Buffer.from("Previous material"));
  const folder = join(dir, CONTEXT_ONBOARDING_HOME_STORE.path, "journeys", id, kind);
  const write = fs.writeFile;
  let reopened = false;
  // Change the selection after real I/O, while the writer still holds only its temporary file.
  const writing = t.mock.method(fs, "writeFile", async (...args: Parameters<typeof fs.writeFile>) => {
    await write(...args);
    if (!reopened && typeof args[0] === "string" && args[0].startsWith(folder + "/")) {
      reopenContextJourney(dir, id);
      reopened = true;
    }
  });
  syncBuiltinESMExports();
  try {
    startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([DB_SESSION]) });
    const round = await waitContextJourney(dir, id);
    assert.ok(reopened);
    assert.equal(round.phase, "selecting");
    assert.equal(round.sources.find(source => source.kind === "sessions")?.references, undefined);
    assert.deepEqual(await fs.readdir(folder), kind === "files" ? [kept.staged] : []);
  } finally {
    writing.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a session held for a decision rejoins the same permission check after stripping", async t => {
  const dir = await home(t), id = existingRound(dir);
  const held = { key: "sess-config", title: "Config", entries: [entry("1", "you", null, "Example settings\nAPI_KEY=[REDACTED]")] };
  const checked = new Set<string>();
  const ports = { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([DB_SESSION, held], {
    authorize(keys) { for (const key of keys) checked.add(key); return "allowed"; },
  }), model: async () => ({ completeText: async () => onboardingProposal("App", "Review", ["S1"]) }) };
  startContextJourney(dir, id, ports);
  const initial = await waitContextJourney(dir, id);
  const material = initial.sources.find(source => source.kind === "sessions")?.held_secrets?.[0];
  assert.ok(material);
  assert.deepEqual([...checked], [DB_SESSION.key]);
  checked.clear();
  await decideContextSecret(dir, id, { key: material.key, decision: "strip" }, ports, {
    beforeEffect: async () => {}, assertCurrent: () => {},
  });
  const resumed = await waitContextJourney(dir, id);
  assert.equal(resumed.phase, "review", resumed.error ?? "");
  assert.deepEqual([...checked], [DB_SESSION.key, held.key]);
  assert.deepEqual(resumed.summary?.references.map(ref => [ref.session_key, ref.secret_mode]), [
    [DB_SESSION.key, undefined], [held.key, "strip"],
  ]);
});

test("a history interruption preserves the first session and retries the complete current list", async t => {
  const dir = await home(t), id = existingRound(dir), reads: string[] = [];
  const sessions = ["a", "b", "c"].map(key => ({ key, title: key, entries: [entry("1", "you", null, "Decision " + key)] }));
  const ports = { withCatalog: withMolisWorkProjectCatalog,
    model: async () => ({ completeText: async () => onboardingProposal("App", "Review", ["S1"]) }) };
  startContextJourney(dir, id, { ...ports, sessions: async () => sessionsClient(sessions, { reads, stopAfter: 1 }) });
  const failed = await waitContextJourney(dir, id);
  assert.equal(failed.phase, "failed");
  assert.deepEqual(failed.sources.find(s => s.kind === "sessions")?.references?.map(r => r.session_key), ["a"]);
  startContextJourney(dir, id, { ...ports, sessions: async () => sessionsClient(sessions, { off: true }) });
  const stillOff = await waitContextJourney(dir, id);
  assert.equal(stillOff.phase, "failed");
  assert.deepEqual(stillOff.sources.find(s => s.kind === "sessions")?.references?.map(r => r.session_key), ["a"]);
  startContextJourney(dir, id, { ...ports, sessions: async () => sessionsClient(sessions) });
  const complete = await waitContextJourney(dir, id);
  assert.equal(complete.phase, "review", complete.error ?? "");
  assert.deepEqual(complete.summary?.references.map(ref => ref.session_key), ["a", "b", "c"]);
});

test("onboarding cancellation between session list pages stops before reading any history", async () => {
  const controller = new AbortController(), reads: string[] = [];
  let lists = 0;
  const sessions = Array.from({ length: EXTERNAL_SESSION_LIST_MAX + 1 }, () => DB_SESSION);
  const client = sessionsClient(sessions, { reads, onList() { lists++; controller.abort(); } });
  await assert.rejects(readOnboardingSessions(client, controller.signal), { name: "AbortError" });
  assert.equal(lists, 1);
  assert.deepEqual(reads, []);
});

test("decision 91: what the person said in a session goes into the material whole", async () => {
  const said = Array.from({ length: 6_000 }, (_, index) => `第${index}句🙂\n`).join("").padEnd(60_000, "说");
  const read = await readOnboardingSessions(sessionsClient([{ key: "sess-long", title: "Long", entries: [entry("1", "you", null, said), entry("2", "tool", null, "好的")] }]));
  assert.ok(!("refused" in read));
  const text = read.files[0]!.bytes!.toString("utf8");
  const mine = text.slice(text.indexOf("### 你"), text.indexOf("### 工具"));
  assert.ok(mine.includes(said), "every character the person said");
  assert.doesNotMatch(mine, /只读到一部分/, "and it does not say it was cut");
});

test("2026-12-10: a long message the round reads in parts goes into the material whole, once; two different entries are not joined", async () => {
  const said = Array.from({ length: 3_000 }, (_, index) => `第${index}句🙂\n`).join("");
  const thirds = [said.slice(0, 10_000), said.slice(10_000, 20_000), said.slice(20_000)];
  // How Sessions gives a long entry to a reader other than the person: parts with their own positions, spread over pages.
  const parts = thirds.map((text, index) => ({ ...entry(`1#${index}`, "you", null, text), part: { of: "1", index, count: thirds.length } }));
  const other = { ...entry("2#0", "you", null, "另一条"), part: { of: "2", index: 0, count: 2 } };
  const read = await readOnboardingSessions(sessionsClient([{ key: "sess-parts", title: "Parts", entries: [...parts, other, entry("3", "tool", null, "好的")] }]));
  assert.ok(!("refused" in read));
  const text = read.files[0]!.bytes!.toString("utf8");
  assert.equal(text.split(said).length - 1, 1, "the person's words are in the material whole, exactly once");
  assert.ok(text.includes("另一条"), "the other entry is in the material");
  assert.equal(text.includes(said + "另一条"), false, "and it is not joined onto the first: it names a different whole entry");
});

test("SRB-09 with the project's AI read permit off, the sessions are not read, the organizing does not run, and the round says why", async t => {
  const dir = await home(t), id = existingRound(dir);
  let modelCalls = 0;
  const refused = await readOnboardingSessions(sessionsClient([DB_SESSION], { off: true }));
  assert.ok("refused" in refused, "the reader answers why, and reads nothing");
  assert.deepEqual(refused.refused, { code: "sessions.project_ai_read_off", text_key: "workbench.context-onboarding.error.session-permit" });
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([DB_SESSION], { off: true }),
    model: async () => ({ completeText: async () => { modelCalls++; return onboardingProposal("x", "y", ["S1"]); } }) });
  const failed = await waitContextJourney(dir, id);
  assert.equal(failed.phase, "failed");
  assert.deepEqual(failed.failure, { code: "sessions.project_ai_read_off", text_key: "workbench.context-onboarding.error.session-permit" });
  assert.equal(failed.sources.find(source => source.kind === "sessions")?.references, undefined);
  assert.equal(modelCalls, 0, "nothing reached the model");
});

test("SRB-09 a new project's round leaves the sessions for the step after the project exists", async t => {
  const dir = await home(t), id = randomUUID();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: "sessions", selected: true }, { kind: "browser", selected: true, text: "The launch is on October 8." }] });
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => { throw new Error("must not read sessions before the project exists"); },
    model: async () => ({ completeText: async () => onboardingProposal("Launch", "October 8", ["S1"]) }) });
  const round = await waitContextJourney(dir, id);
  assert.equal(round.phase, "review", round.error ?? "");
  const sessions = round.sources.find(source => source.kind === "sessions")!;
  assert.equal(sessions.selected, true, "still chosen, for the next step");
  assert.equal(sessions.references, undefined);
  assert.equal(sessions.error, undefined);
});

test("SRB-09 a failed organizing keeps the sessions read, a retry reads none of them again, and the result cites them and can be corrected", async t => {
  const dir = await home(t), id = existingRound(dir), prompts: string[] = [];
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([DB_SESSION]),
    model: async () => ({ completeText: async () => { throw new Error("model unavailable"); } }) });
  const failed = await waitContextJourney(dir, id);
  assert.equal(failed.phase, "failed");
  const kept = failed.sources.find(source => source.kind === "sessions")!.references!;
  assert.equal(kept.length, 1, "what was read stays");
  assert.equal(kept[0]!.session_key, "sess-db");
  assert.equal(kept[0]!.title, "Pick the database");
  const reads: string[] = [];
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([DB_SESSION], { reads }),
    model: async () => ({ completeText: async (input: PromptCall) => { prompts.push(`${input.prompt_id}\n${input.data}`); return onboardingProposal("App", "## 决定\n用 Postgres（2026-09-01）\n## 未完成\n登录页", ["S1"]); } }) });
  const review = await waitContextJourney(dir, id);
  assert.deepEqual(reads, [], "reauthorizing cached materials does not read original history again");
  assert.equal(review.phase, "review", review.error ?? "");
  assert.deepEqual(review.summary!.references.map(reference => [reference.label, reference.title, reference.used_in_summary]), [["S1", "Pick the database", true]]);
  assert.ok(prompts.every(prompt => /^onboarding\.(?:notes|proposal)\n/.test(prompt)), "each call names one of onboarding's own prompts");
  assert.match(platformPromptBody("onboarding.notes"), /decisions already made/u, "the organizer is told to keep decisions and results with when they happened");
  assert.match(prompts.join("\n"), /Let's use Postgres, not SQLite\./);
  updateContextDraft(dir, id, { title: "App", body: "## 决定\n用 Postgres，不用 SQLite（2026-09-01）[S1]" });
  assert.match(readContextJourney(dir, id).summary!.body, /不用 SQLite/, "the person corrects the result before it is kept");
});

test("B35-R2 revoking during a history page keeps the earlier page and allows a different source to be organized", async t => {
  const dir = await home(t), id = existingRound(dir);
  selectContextSources(dir, id, { sources: [{ kind: "sessions", selected: true }, { kind: "browser", selected: true, text: "April launch" }] });
  const reads: string[] = [], prompts: string[] = [];
  startContextJourney(dir, id, { withCatalog: withMolisWorkProjectCatalog, sessions: async () => sessionsClient([DB_SESSION], { reads, stopAfter: 1 }),
    model: async () => ({ completeText: async (input: PromptCall) => { prompts.push(input.data); return onboardingProposal("Calendar", "April", ["S1"]); } }) });
  const review = await waitContextJourney(dir, id);
  assert.equal(review.phase, "review", review.error ?? "");
  assert.equal(review.sources.find(source => source.kind === "sessions")?.references?.length, 1);
  assert.deepEqual(review.sources.find(source => source.kind === "sessions")?.failure, { code: "sessions.scope_changed", text_key: "workbench.context-onboarding.error.session-changed" });
  assert.match(prompts.join("\n"), /April launch/);
  assert.doesNotMatch(prompts.join("\n"), /Postgres|Login/);
  assert.deepEqual(review.summary?.references.map(ref => ref.session_key), [undefined]);
});

/** The person's actions in an existing project, as the onboarding route gives them (Pages and Artifacts by their own grants). */
function projectPorts(dir: string, hosts: MolisWorkLocalHost[]) {
  // Once a Host runs, the catalog is its own (as on the onboarding route): the Home has one writer.
  let host: MolisWorkLocalHost | undefined;
  let runCatalog: typeof withMolisWorkProjectCatalog = withMolisWorkProjectCatalog;
  const withCatalog: typeof withMolisWorkProjectCatalog = (options, operation) => runCatalog(options, operation);
  const client = async (projectId: string, permissions: readonly string[], original_file?: { path: string; install_id: string }) => {
    const project = await withCatalog({ homeDirectory: dir }, catalog => catalog.getProject(projectId));
    if (!host) {
      host = new MolisWorkLocalHost({ homeDirectory: dir, completeText: null }); hosts.push(host);
      runCatalog = host.configurePersonalPlanning(dir, host.ensureWebCatalog(dir, openMolisWorkProjectCatalog).withCatalog);
    }
    return bindActionClient(host.actionClient(molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id })),
      () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions], ...original_file ? { original_file } : {} }));
  };
  return {
    withCatalog,
    takers: onboardingTakers,
    actions: (_home: string, projectId: string, original_file?: { path: string; install_id: string }) =>
      client(projectId, ["artifacts:read", "artifacts:write"], original_file),
    take: (_home: string, projectId: string, definition: ActionDefinition) =>
      client(projectId, definition.action.permissions),
  };
}

test("SRB-09 B35-R3 adopting the same session and summary again reuses the original page, the summary and the fixed artifacts", { timeout: 180_000 }, async t => {
  const hosts: MolisWorkLocalHost[] = [], dir = await home(t, hosts);
  const project = await withMolisWorkProjectCatalog({ homeDirectory: dir }, catalog => catalog.createProject({ display_name: "App", actor_id: LOCAL_PERSON_ACTOR_ID }));
  const ports = { ...projectPorts(dir, hosts), model: async () => ({ completeText: async () => onboardingProposal("App", "## 决定\n用 Postgres（2026-09-01）", ["S1"]) }) };
  const round = async (session: Session, body = "## 决定\n用 Postgres（2026-09-01）[S1]") => {
    const id = existingRound(dir, project.project_id);
    startContextJourney(dir, id, { ...ports, sessions: async () => sessionsClient([session]) });
    assert.equal((await waitContextJourney(dir, id)).phase, "review");
    await assert.rejects(adoptContextJourney(dir, id, { title: "App", blank: true }, ports), { code: "onboarding.context.invalid", text_key: "common.error.invalid" }, "no blank start in an existing project");
    const done = await adoptContextJourney(dir, id, { title: "App 的背景", body }, ports);
    assert.equal(done.phase, "complete", done.error ?? "");
    return { ref: done.summary!.references[0]!, summary_open: done.summary_open, artifacts: done.artifact_references };
  };
  const first = await round(DB_SESSION), again = await round(DB_SESSION);
  const projects = await ports.withCatalog({ homeDirectory: dir }, catalog => catalog.listProjects().map(one => one.project_id));
  assert.deepEqual(projects, [project.project_id], "the round made no project");
  assert.deepEqual(again, first, "both journeys point to the original source and summary records");
  const edited = await round(DB_SESSION, "人工修订的决定 [S1]");
  assert.deepEqual(edited.ref.artifact, first.ref.artifact);
  assert.deepEqual(edited.ref.parts, first.ref.parts);
  assert.notDeepEqual(edited.summary_open, first.summary_open, "a new accepted text is a separate summary");
  const grown = await round({ ...DB_SESSION, entries: [...DB_SESSION.entries, entry("5", "tool", "2026-09-03T08:00:00.000Z", "Login page done.")] });
  assert.notEqual(grown.ref.artifact!.version_uuid, first.ref.artifact!.version_uuid);
  const actions = await ports.actions(dir, project.project_id);
  const original = (await actions.invoke(artifactsActions.read, { reference: first.ref.artifact! })).selected!;
  const next = (await actions.invoke(artifactsActions.read, { reference: grown.ref.artifact! })).selected!;
  assert.equal(next.artifact_id, original.artifact_id, "a session that went on is a newer version of its one material");
  assert.equal(next.version, original.version + 1);
  assert.notDeepEqual(grown.summary_open, first.summary_open, "a new source version is a separate summary");
});

test("SRB-21: only reviewed items and their sources reach documents; a lost receipt, restart and onboarding reuse the same results", { timeout: 120_000 }, async t => {
  const hosts: MolisWorkLocalHost[] = [], dir = await home(t, hosts);
  const { project_id } = await withMolisWorkProjectCatalog({ homeDirectory: dir }, catalog => catalog.createProject({ display_name: "App", actor_id: LOCAL_PERSON_ACTOR_ID }));
  const base = projectPorts(dir, hosts);
  let revision = "initial";
  const ports = { ...base, sessions: async () => sessionsClient([workSession, followUp], { project: project_id, authorize: () => revision }),
    model: async () => ({ completeText: async () => reviewReply() }) };
  const start = async () => {
    const id = await workbenchRound(dir, project_id, ports, workSession.key, followUp.key);
    startContextJourney(dir, id, ports);
    const review = await waitContextJourney(dir, id);
    assert.equal(review.phase, "review", review.error ?? "");
    assert.equal(review.drafts, undefined);
    return id;
  };
  const accepted = "人工核对后的结论，保留  两个空格。";
  const input = { title: "App", body: "Injected body", items: [
    { text: accepted, keep: true, kind: "next", label: "S2", quote: next.quote },
    { text: "Discarded follow-up", keep: false },
  ] };
  const stale = await start();
  revision = "revoked and granted again";
  assert.equal((await adoptContextJourney(dir, stale, input, ports)).failure?.code, "sessions.scope_changed");
  assert.equal(hosts.length, 0, "no document or artifact writer was bound");
  const revokedAtWrite = await start();
  const blocked = await adoptContextJourney(dir, revokedAtWrite, input, { ...ports, take: async (...args: Parameters<typeof base.take>) => {
    const client = await base.take(...args);
    revision = "filing changed before the first artifact";
    return client;
  } });
  assert.equal(blocked.phase, "failed");
  assert.equal(blocked.summary!.references[0]!.artifact, undefined);
  const id = await start();
  updateContextDraft(dir, id, { ...input, title: "", items: input.items.map(() => ({ text: "", keep: false })) });
  await assert.rejects(adoptContextJourney(dir, id, { ...input, items: input.items.map(item => ({ ...item, keep: false })) }, ports), { code: "onboarding.context.invalid" });
  updateContextDraft(dir, id, input);
  const draft = readContextJourney(dir, id).summary!;
  assert.deepEqual(draft.items![0], { ...decision, text: accepted, keep: true, role: "you", position: "1", at: workSession.entries[0]!.at });
  assert.equal(draft.items![1]!.keep, false);
  let acceptedId: string | undefined;
  const interrupted = await adoptContextJourney(dir, id, input, { ...ports, take: async (...args: Parameters<typeof base.take>) => {
    const client = await base.take(...args);
    return fakeBoundActionClient({ discover: client.discover, invoke: async (definition, request, control) => {
      const result = await client.invoke(definition, request, control);
      if ((request as { request_id: string }).request_id.endsWith(":summary")) {
        acceptedId = (result as { parts: { open: { id: string } }[] }).parts[0]!.open.id;
        throw new Error("lost response after document commit");
      }
      return result;
    } });
  } });
  assert.equal(interrupted.phase, "failed");
  assert.ok(acceptedId);
  await hosts.pop()!.close();
  const restarted = projectPorts(dir, hosts);
  assert.deepEqual(withContextJourneys(dir, store => store.sessionJourneys(project_id)).resume, { id });
  const recovered = await adoptContextJourney(dir, id, { title: "Ignored replacement" }, { ...restarted, sessions: ports.sessions });
  assert.equal(recovered.phase, "complete", recovered.error ?? "");
  assert.equal(recovered.summary_open!.id, acceptedId);
  assert.deepEqual(recovered.session_keys, [workSession.key]);
  assert.equal(recovered.summary!.items!.length, 1);
  assert.deepEqual(recovered.summary!.references.map(ref => ref.session_key), [workSession.key]);
  assert.deepEqual(withContextJourneys(dir, store => store.sessionJourneys(project_id)).saved, { id });
  const again = existingRound(dir, project_id);
  startContextJourney(dir, again, { ...restarted, sessions: async () => sessionsClient([workSession]),
    model: async () => ({ completeText: async () => onboardingProposal("App", recovered.summary!.body, ["S1"]) }) });
  assert.equal((await waitContextJourney(dir, again)).phase, "review");
  const imported = await adoptContextJourney(dir, again, { title: "App", body: recovered.summary!.body }, restarted);
  assert.equal(imported.phase, "complete", imported.error ?? "");
  assert.deepEqual(imported.summary_open, recovered.summary_open);
  assert.deepEqual(imported.artifact_references, recovered.artifact_references);
  const pages = openPagesStore(dir, project_id);
  try {
    assert.equal(pages.list().length, 2, "one source and the reviewed summary");
    const text = JSON.stringify(pages.get(acceptedId).body);
    assert.ok(text.includes(accepted) && text.includes(decision.quote));
    for (const value of ["Injected body", "Discarded follow-up", "Ignored replacement", next.quote]) assert.ok(!text.includes(value));
  } finally { pages.close(); }

  // Keeping only S2 from A+B must be equivalent to keeping S1 from B alone. The person's own "[S2]" stays verbatim.
  const secondText = "按 [S2] 样式检查字体。", secondTitle = "Font review";
  const keepSecond = async (both: boolean) => {
    const keys = both ? [workSession.key, followUp.key] : [followUp.key];
    const round = await workbenchRound(dir, project_id, ports, ...keys);
    const records = both ? [decision, next] : [{ ...next, label: "S1" }];
    const context = { ...restarted, sessions: ports.sessions, model: async () => ({ completeText: async () => reviewReply(records) }) };
    startContextJourney(dir, round, context);
    const review = await waitContextJourney(dir, round);
    assert.equal(review.phase, "review", review.error ?? "");
    const result = await adoptContextJourney(dir, round, { title: secondTitle, body: "",
      items: records.map(item => item.kind === "next" ? { keep: true, text: secondText } : { keep: false, text: item.text }) }, context);
    assert.equal(result.phase, "complete", result.error ?? "");
    assert.deepEqual(result.session_keys, [followUp.key]);
    assert.deepEqual(result.summary!.references.map(ref => [ref.label, ref.session_key]), [["S1", followUp.key]]);
    assert.deepEqual(result.summary!.items, [{ ...next, text: secondText, label: "S1", keep: true, at: null, position: "last", role: "you" }]);
    assert.ok(result.summary!.body.includes(secondText + " [S1]"));
    return result;
  };
  const fromPair = await keepSecond(true), fromSingle = await keepSecond(false);
  assert.notDeepEqual(fromPair.summary_open, recovered.summary_open);
  assert.deepEqual(fromSingle.summary_open, fromPair.summary_open);
  assert.deepEqual(fromSingle.artifact_references, fromPair.artifact_references);
  const ordinary = existingRound(dir, project_id);
  startContextJourney(dir, ordinary, { ...restarted, sessions: async () => sessionsClient([followUp]),
    model: async () => ({ completeText: async () => onboardingProposal(secondTitle, fromSingle.summary!.body, ["S1"]) }) });
  assert.equal((await waitContextJourney(dir, ordinary)).phase, "review");
  const againFromOnboarding = await adoptContextJourney(dir, ordinary, { title: secondTitle, body: fromSingle.summary!.body }, restarted);
  assert.equal(againFromOnboarding.phase, "complete", againFromOnboarding.error ?? "");
  assert.deepEqual(againFromOnboarding.summary_open, fromPair.summary_open);
  assert.deepEqual(againFromOnboarding.artifact_references, fromPair.artifact_references);
  const finalPages = openPagesStore(dir, project_id);
  try { assert.equal(finalPages.list().length, 4, "both reviewed summaries and each source exist once"); }
  finally { finalPages.close(); }
});

test("SRB-09 the reader is the project's AI: refused on a real Host while the permit is off, and it cannot turn the permit on; the person can", { timeout: 120_000 }, async t => {
  const { host, project } = await serveHomeRuntime(t);
  const { reference } = await project("外部会话的项目");
  const ai = () => bindLocalWebProjectAiActions(host, reference, [SESSIONS_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION]);
  await assert.rejects(ai().invoke(sessionsActions.list, { view: "project" }), (error: unknown) => error instanceof ActionError && error.code === "sessions.project_ai_read_off");
  await assert.rejects(ai().invoke(sessionsActions.projectAiReadSet, { allowed: true }), { code: "actions.forbidden" });
  await assert.rejects(ai().invoke(sessionsActions.list, { view: "all" }), { code: "actions.forbidden" }, "never the person's wider view");
  const person = bindLocalWebActions(host, reference, [SESSIONS_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION, "sessions:manage"]);
  const allowed = await person.invoke(sessionsActions.projectAiReadSet, { allowed: true });
  assert.equal(allowed.allowed, true);
  const listed = await ai().invoke(sessionsActions.list, { view: "project" });
  assert.deepEqual(listed.sessions, [], "with the permit on, the AI reads the project's (here none)");
  assert.equal(listed.unfiled_count, null, "and is told nothing that is the person's alone");
  const authorized = await ai().invoke(sessionsActions.historyAuthorize, { session_keys: [] });
  const revoked = await person.invoke(sessionsActions.projectAiReadSet, { allowed: false });
  assert.equal(revoked.allowed, false);
  await assert.rejects(ai().invoke(sessionsActions.historyAuthorize, { session_keys: [] }), { code: "sessions.project_ai_read_off" });
  await person.invoke(sessionsActions.projectAiReadSet, { allowed: true });
  assert.notEqual((await ai().invoke(sessionsActions.historyAuthorize, { session_keys: [] })).revision, authorized.revision);
});

test("B35-R1 the real resume endpoint keeps existing and new project journeys separate", { timeout: 120_000 }, async t => {
  const env = await serveHomeRuntime(t);
  const alpha = await env.project("Alpha"), beta = await env.project("Beta");
  const prefix = "/api/onboarding/context";
  const created = [];
  for (const project of [beta, alpha, null]) {
    const id = randomUUID();
    const result = await env.request(prefix, { method: "POST", body: { id, ...(project ? { project_id: project.project_id } : {}) } });
    assert.equal(result.status, 201, await result.text());
    const selected = await env.request(`${prefix}/${id}/selection`, { method: "POST", body: { sources: [{ kind: "browser", text: "Kept draft", selected: true }] } });
    assert.equal(selected.status, 200, await selected.text());
    created.push(id);
  }
  const betaView = `?project=${encodeURIComponent(beta.project_id)}`;
  const resume = async (path: string) => (await (await env.request(path)).json() as { resume: { id: string } }).resume.id;
  assert.equal(await resume(prefix + betaView), created[0]);
  assert.equal(await resume(prefix), created[2]);
  assert.equal((await env.request(`${prefix}/${created[1]}${betaView}`)).status, 400, "a mixed URL does not return Alpha's journey");
  assert.equal((await env.request(`${prefix}/${created[1]}`)).status, 200, "the canonical OAuth return uses the journey id");
});

test("B35-R2 the real Sessions owner fences a late model reply and a cached retry after revocation", { timeout: 120_000 }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), "molis-b35-session-fixtures-"));
  const backend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(async () => {
    if (backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = backend;
    resetSecretStoreCache();
    await rm(tmp, { recursive: true, force: true });
  });
  const repo = await realpath(tmp), source = join(repo, ".claude", "projects", "test");
  await mkdir(source, { recursive: true });
  const marker = "B35 real fixture conversation";
  await writeFile(join(source, "alpha.jsonl"), JSON.stringify({ sessionId: "alpha", cwd: repo, timestamp: "2026-11-12T10:00:00Z", message: { role: "user", content: marker } }) + "\n");
  const entered = deferred(), release = deferred();
  let workbenchAnswer: { name: string; input: unknown } | undefined;
  const model = await startModelStandIn("fixture-key", JSON.stringify({ title: "Alpha", body: "Use the launch checklist.", cited: ["S1"] }), { tool: () => workbenchAnswer, beforeReply: async body => {
    if (body.includes(marker)) { entered.resolve(); await release.promise; }
  } });
  t.after(async () => { release.resolve(); await model.close(); });
  const env = await serveHomeRuntime(t, { sessions: { homeRoot: repo, env: {} } });
  const alpha = await env.project("Alpha"), beta = await env.project("Beta");
  const api = async <T = ReturnType<typeof readContextJourney>>(path: string, body?: unknown) => {
    const result = await env.request(path, body === undefined ? {} : { method: "POST", body });
    assert.ok(result.ok, `${path}: ${result.status} ${await result.clone().text()}`);
    return await result.json() as T;
  };
  const dirs = `/projects/${alpha.project_id}/api/project-settings/directories`;
  await api(dirs, { change: "add", input: { workspace_path: repo, expected_revision: (await api<{ revision: number }>(dirs)).revision } });
  await api("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] });
  await env.host.sessions!.service.waitForDiscoveryIdle();
  await api("/api/settings/models/b35", { display_name: "B35 fixture", base_url: model.baseUrl, api_format: "openai-chat-completions", prompt_cache: "off",
    enabled: true, api_key: "fixture-key", models: [{ model_id: "fixture", enabled: true }] });

  const permit = `/projects/${alpha.project_id}/api/sessions/project-ai-read`;
  await api(permit, { allowed: true });
  const prefix = "/api/onboarding/context", id = randomUUID(), betaId = randomUUID();
  await api(prefix, { id, project_id: alpha.project_id });
  await api(prefix, { id: betaId, project_id: beta.project_id });
  await api(`${prefix}/${id}/selection`, { sources: [{ kind: "sessions", selected: true }] });
  await api(`${prefix}/${id}/start`, {});
  const timeout = setTimeout(() => entered.resolve(), 20_000);
  await entered.promise;
  clearTimeout(timeout);
  assert.ok(model.bodies.some(body => body.includes(marker)), "the permitted round actually dispatched the material through Prologue");
  await api(permit, { allowed: false });
  await api(permit, { allowed: true });
  release.resolve();
  const refused = await waitContextJourney(env.home, id);
  assert.equal(refused.phase, "failed");
  assert.equal(refused.summary, null);
  assert.equal(refused.drafts, undefined);
  const [kept] = refused.sources.find(source => source.kind === "sessions")!.references!;
  const original = await api<{ text: string }>(`${prefix}/${id}/text/${kept!.text.sha256}`);
  assert.match(original.text, /B35 real fixture conversation/);
  assert.equal((await api(`${prefix}/${betaId}`)).phase, "selecting");
  const calls = model.requests.length;
  await api(permit, { allowed: false });
  await api(`${prefix}/${id}/start`, {});
  assert.equal((await waitContextJourney(env.home, id)).phase, "failed");
  assert.equal(model.requests.length, calls, "the retry cannot send cached raw history while permission is off");

  // SRB-20/21: same real owner and provider, now using the workbench HTTP contract. A resumed draft is a new publication.
  await api(permit, { allowed: true });
  workbenchAnswer = { name: "submit_answer", input: { title: "Alpha", items: [{ ...decision, quote: marker }] } };
  const query = "?project=" + alpha.project_id;
  const config = () => api<{ resume: { id: string } | null; saved: { id: string } | null;
    ai_available: boolean; mailboxes?: unknown; document_takers: { plugin_id: string }[] }>(prefix + query + "&sessions=1");
  const key = kept!.session_key!;
  const projectPath = "/projects/" + alpha.project_id + "/api/sessions";
  const list = () => api<{ sessions: ExternalSessionRow[] }>(projectPath + "/list", { view: "project" });
  const chosen = async (keys = [key], project = alpha.project_id) => {
    const scope = await api<ExternalSessionScopeView>(projectPath + "/scope?counts=0");
    const { sessions } = await list();
    return { ...selection(...keys), session_selection: { scope_revision: scope.scope_revision,
      permit_revision: scope.project_ai_reads.find(p => p.project.project_id === project)!.revision,
      attribution_revisions: keys.map(k => sessions.find(row => row.session_key === k)!.attribution_revision) } };
  };
  const create = async (project_id = alpha.project_id) => {
    const round = randomUUID();
    await api(prefix, { id: round, project_id });
    return round;
  };
  const begin = async () => {
    const round = await create();
    await api(`${prefix}/${round}/selection`, await chosen());
    await api(`${prefix}/${round}/start`, {});
    return waitContextJourney(env.home, round);
  };
  const rejectSelection = async (round: string, body: unknown, code: string) => {
    const response = await env.request(`${prefix}/${round}/selection`, { method: "POST", body });
    assert.equal(response.ok, false);
    assert.equal((await response.json() as { code: string }).code, code);
    assert.deepEqual(readContextJourney(env.home, round).sources, []);
  };
  await api(`/projects/${beta.project_id}/api/sessions/project-ai-read`, { allowed: true });
  await rejectSelection(await create(beta.project_id), await chosen([key], beta.project_id), "sessions.not_found");
  const { session_selection, ...missing } = await chosen();
  await rejectSelection(await create(), missing, "onboarding.context.invalid");
  await rejectSelection(await create(), { ...missing, session_selection: { ...session_selection, scope_revision: session_selection.scope_revision + 1 } },
    "sessions.scope_changed");

  // Pause delivery of /start. A fresh permit or a new decision returning the row to this project cannot authorize the old click.
  for (const change of [
    async () => { await api(permit, { allowed: false }); await api(permit, { allowed: true }); },
    async () => {
      for (const target of [beta, alpha]) await api(projectPath + "/attribution", { session_key: key, decision: { kind: "project", project_id: target.project_id } });
    },
  ]) {
    const round = await create(), picked = await chosen();
    const bound = await api(`${prefix}/${round}/selection`, picked);
    assert.equal(bound.phase, "selecting");
    const deliver = deferred();
    const delayed = deliver.promise.then(() => api(`${prefix}/${round}/start`, {}));
    await change();
    deliver.resolve();
    await delayed;
    const stopped = await waitContextJourney(env.home, round);
    assert.equal(stopped.failure?.code, "sessions.scope_changed");
    assert.equal(stopped.sources[0]!.references, undefined, "no original was staged under the renewed grant");
    assert.equal(stopped.summary, null);
    // The same race while /selection itself is in flight must fail before the Host binds a grant.
    await rejectSelection(await create(), picked, "sessions.scope_changed");
  }

  await writeFile(join(source, "another.jsonl"), JSON.stringify({ sessionId: "another", cwd: repo, timestamp: "2026-11-12T10:01:00Z",
    message: { role: "user", content: "Not selected" } }) + "\n");
  await api(projectPath + "/discovery", { entry_id: "claude-code" });
  await env.host.sessions!.service.waitForDiscoveryIdle();
  const keys = (await list()).sessions.map(row => row.session_key).sort().reverse();
  assert.equal(keys.length, 2);
  const expected = (await chosen(keys)).session_selection;
  assert.notEqual(expected.attribution_revisions[0], expected.attribution_revisions[1]);
  const ai = bindLocalWebProjectAiActions(env.host, alpha.reference, [SESSIONS_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION]);
  const authorize = (order: string[], versions: number[]) => ai.invoke(sessionsActions.historyAuthorize, {
    session_keys: order, expected: { ...expected, attribution_revisions: versions },
  });
  const accepted = await authorize(keys, expected.attribution_revisions);
  const reversed = [...expected.attribution_revisions].reverse();
  await assert.rejects(authorize(keys, reversed), { code: "sessions.scope_changed" });
  await assert.rejects(authorize(keys, reversed.slice(1)), { code: "sessions.scope_changed" });
  assert.deepEqual(await authorize([...keys].reverse(), reversed), accepted, "the proof follows the request order, the grant covers the same sessions");
  assert.equal(model.requests.length, calls);
  const review = await begin();
  assert.equal(review.phase, "review", review.error ?? "");
  assert.equal(review.summary?.items?.[0]?.quote, marker);
  const route = prefix + "/" + review.id;
  const info = await config();
  assert.deepEqual(info.resume, { id: review.id });
  assert.equal(info.saved, null);
  assert.equal(info.ai_available, true);
  assert.equal(info.mailboxes, undefined);
  assert.equal((await api<{ resume: { id: string } }>(prefix + query)).resume.id, id, "ordinary onboarding resumes its own incomplete round");
  assert.equal((await env.request(route + "?project=" + beta.project_id)).status, 400);
  const edit = { title: "Checked", body: "", items: [{ text: "Final wording", keep: true }], documents_taker: info.document_takers[0].plugin_id };
  const draft = await api(route + "/draft", edit);
  assert.equal(draft.documents_taker, edit.documents_taker);
  assert.equal((await api(route + query)).summary?.items?.[0]?.text, edit.items[0]!.text);
  await api(permit, { allowed: false });
  await api(permit, { allowed: true });
  assert.equal((await api(route + query)).summary, null);
  const rejected = await api(route + "/adopt", edit);
  assert.equal(rejected.phase, "failed");
  assert.equal(rejected.failure?.code, "sessions.scope_changed");
  assert.equal(rejected.summary, null);
  assert.equal((await config()).saved, null);
  const current = await begin(), currentPath = prefix + "/" + current.id;
  const saved = await api(currentPath + "/adopt", edit);
  assert.equal(saved.phase, "complete", saved.error ?? "");
  await api(permit, { allowed: false });
  assert.deepEqual((await config()).saved, { id: current.id });
  assert.deepEqual((await api(currentPath + query)).summary_open, saved.summary_open);
});

test("M3: read all filed sessions through short pages, retaining the full user message and stopping on revocation", async () => {
  const longUserWords = "本人完整需求说明：".repeat(1_200);
  const allSessions: Session[] = Array.from({ length: 165 }, (_, index) => ({
    key: `sess-${String(index).padStart(3, "0")}`,
    title: `Session ${index}`,
    entries: [
      entry("1", "you", "2026-10-01T09:00:00.000Z", index === 0 ? longUserWords : `Question ${index}`),
      entry("2", "tool", "2026-10-01T09:01:00.000Z", `Answer ${index}`),
    ],
  }));
  const listCalls: Array<string | null> = [], historyReads: string[] = [];
  const read = await readOnboardingSessions(sessionsClient(allSessions, { maxPageSize: 25, onList: cursor => listCalls.push(cursor), reads: historyReads }));
  assert.ok(!("refused" in read));
  assert.equal(read.files.length, allSessions.length);
  assert.deepEqual(
    read.files.map(file => file.path),
    allSessions.map(session => `sessions/${session.key}.md`),
  );
  assert.deepEqual(historyReads, allSessions.map(session => session.key));
  assert.deepEqual(listCalls, [null, "25", "50", "75", "100", "125", "150"]);
  assert.equal(read.notice, undefined);
  const newestText = read.files[0]!.bytes!.toString("utf8");
  assert.ok(newestText.includes(longUserWords), "decision 91: role === 'you' stays whole without truncation");

  const revokedReads: string[] = [];
  const revokedMidway = await readOnboardingSessions(sessionsClient(allSessions.slice(0, 55), {
    reads: revokedReads, stopAfter: 2,
  }));
  assert.ok(!("refused" in revokedMidway));
  assert.deepEqual(revokedReads, ["sess-000", "sess-001"]);
  assert.deepEqual(revokedMidway.files.filter(file => file.bytes).map(file => file.path), revokedReads.map(key => `sessions/${key}.md`));
  assert.equal(revokedMidway.files[2]?.failure, revokedMidway.notice);
  assert.deepEqual(revokedMidway.notice, { code: "sessions.scope_changed", text_key: "workbench.context-onboarding.error.session-changed" });
});

test("M3: AbortSignal stops immediately while listing sessions or reading histories", async () => {
  const allSessions: Session[] = Array.from({ length: 120 }, (_, index) => ({
    key: `sess-${String(index).padStart(3, "0")}`,
    title: `Session ${index}`,
    entries: [entry("1", "you", "2026-10-01T09:00:00.000Z", `Hello ${index}`)],
  }));

  // 1) Abort during continuation paging before any history is read.
  const listAbort = new AbortController();
  const listCalls: Array<string | null> = [], historyReads: string[] = [];
  await assert.rejects(
    readOnboardingSessions(
      sessionsClient(allSessions, {
        maxPageSize: 40,
        reads: historyReads,
        onList: cursor => {
          listCalls.push(cursor);
          if (listCalls.length === 2) listAbort.abort();
        },
      }),
      listAbort.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(listCalls.length, 2, "stops immediately on page 2 without fetching page 3");
  assert.equal(historyReads.length, 0, "never proceeds to historyRead after abort");

  // 2) Abort mid-way through historyRead after listing completes.
  const historyAbort = new AbortController();
  const partialHistoryReads: string[] = [];
  await assert.rejects(
    readOnboardingSessions(
      sessionsClient(allSessions.slice(0, 50), {
        reads: partialHistoryReads,
        onHistory: () => {
          if (partialHistoryReads.length === 4) historyAbort.abort();
        },
      }),
      historyAbort.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(partialHistoryReads.length, 4, "stops immediately at the aborted historyRead before reading a fifth session");
});
