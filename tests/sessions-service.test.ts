import { discoveryCursor, nextDiscoveryCursor, paginateAndSearchTranscript, parseMessageJsonlLines, readJsonlLines } from "../horizontal/sessions/dist/adapters/shared.js";
import { RUN_MATERIAL_BYTES, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { parseFencedMaterials } from "./fixtures/fenced-materials.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { EXTERNAL_SESSION_FILE_MAX_BYTES, EXTERNAL_SESSION_LIST_MAX, EXTERNAL_SESSION_SUGGEST_MAX_GROUPS, sessionsActions, type ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createHostPermissions, createHostSessionsPorts } from "@molis-ai/molis-work-app-local-host/testing";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import {
  SessionsService,
  SUGGEST_INPUT_BUDGET_CHARS,
  createCodexProtocolsPort,
  type SessionSuggestInput,
  identifySessionDirectory,
  type SessionAttributionSuggester,
  type SessionProjectSnapshot,
  type SessionsPorts,
} from "@molis-ai/molis-work-service-sessions";

const PERSON_CALLER: ActionCallContext = {
  actor_id: LOCAL_PERSON_ACTOR_ID,
  project_id: null,
  audience: "user", principal: { kind: "human", entry: "workbench" },
  permissions: [],
};

function personInProject(projectId: string): ActionCallContext {
  return { ...PERSON_CALLER, project_id: projectId };
}

async function withTempDir<T>(prefix: string, run: (dir: string) => Promise<T>): Promise<T> {
  const raw = await mkdtemp(path.join(tmpdir(), prefix));
  const dir = await realpath(raw);
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeClaudeSession(userHome: string, folder: string, id: string, cwd: string | null, title: string, ts: string): Promise<void> {
  const dir = path.join(userHome, ".claude", "projects", folder);
  await mkdir(dir, { recursive: true });
  const lines = [
    JSON.stringify({ sessionId: id, cwd, timestamp: ts, type: "user", message: { role: "user", content: title } }),
    JSON.stringify({ sessionId: id, cwd, timestamp: ts, type: "assistant", message: { role: "assistant", content: `Reply for ${title}` } }),
  ];
  await writeFile(path.join(dir, `${id}.jsonl`), `${lines.join("\n")}\n`, "utf8");
}

function buildTestPorts(
  homeDir: string,
  userHome: string,
  state: { snapshot: SessionProjectSnapshot; suggester?: SessionAttributionSuggester | null; searchEvents: number; nowIso?: string },
): SessionsPorts {
  const base = createHostSessionsPorts(homeDir, () => undefined, () => { state.searchEvents++; }, { homeRoot: userHome, env: {} });
  return {
    ...base,
    clock: () => (state.nowIso ? new Date(state.nowIso) : new Date()),
    projects: {
      read: async <T>(op: (snap: SessionProjectSnapshot) => T): Promise<T> => op(state.snapshot),
    },
    directories: {
      identify: (dirPath: string) => identifySessionDirectory(dirPath, { homeDir: userHome }),
    },
    suggester: state.suggester ?? null,
  };
}

for (const source of ["claude-code", "codex"] as const) {
  test(`QEA-37: ${source} suggestions use the first three user messages while history keeps its newest page`, async () => {
    await withTempDir("molis-sessions-opening-", async root => {
      const homeDir = path.join(root, "home"), userHome = path.join(root, "user");
      await mkdir(homeDir); await mkdir(userHome);
      const opening = ["First purpose", "Second purpose", "Third purpose"];
      const messages = opening.flatMap(text => [{ role: "you" as const, text }, ...Array.from({ length: 120 }, () => ({ role: "tool" as const, text: "Assistant follow-up" }))]);
      messages.push({ role: "you", text: "Latest unrelated request" });
      const at = "2026-11-10T10:00:00Z", nativeId = "opening-fixture";
      const dir = path.join(userHome, source === "codex" ? ".codex" : ".claude", "projects", "fixture");
      await mkdir(dir, { recursive: true });
      if (source === "claude-code") await writeFile(path.join(dir, `${nativeId}.jsonl`), messages.map(m => JSON.stringify({
        sessionId: nativeId, cwd: null, timestamp: at, type: m.role === "you" ? "user" : "assistant",
        message: { role: m.role === "you" ? "user" : "assistant", content: m.text },
      })).join("\n") + "\n");
      let captured: string[] = [];
      const state = { searchEvents: 0, snapshot: { projects: [{ project_id: "p1", display_name: "Project" }], directories: [], bindings: [] },
        suggester: { suggest: async (input, _signal, beforeDispatch) => {
          await beforeDispatch?.(); captured = input.groups[0]!.opening;
          return { items: [{ group: 0, project: 0, alternatives: [], reason: "Original purpose", evidence: [] }] };
        } } satisfies SessionAttributionSuggester };
      const base = buildTestPorts(homeDir, userHome, state);
      const svc = new SessionsService(homeDir, { ...base, ...(source === "codex" ? { protocols: {
        codexThreadList: async () => ({ threads: [{ id: nativeId, title: "Opening fixture", cwd: null, updated_at: at, activity: "idle" as const, parent_thread_id: null }], next_cursor: null }),
        codexThreadRead: async () => ({ entries: messages.map((m, i) => ({ ...m, position: `turn:${i}`, at, truncated: false })), activity: "idle" as const, reached: "start" as const }),
      } } : {}) });
      try {
        await svc.scopeSet({ sources: [{ entry_id: source, allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
        await svc.waitForDiscoveryIdle();
        const rows = await svc.list({ view: "unfiled" }, PERSON_CALLER);
        assert.equal(rows.sessions.length, 1);
        const key = rows.sessions[0]!.session_key;
        const history = await svc.historyRead({ session_key: key, limit: 100 }, PERSON_CALLER);
        assert.equal(history.entries.at(-1)?.text, "Latest unrelated request");
        assert.equal(history.entries.some(row => row.text === opening[0]), false);
        await svc.attributionSuggest({ session_keys: [key] }, PERSON_CALLER);
        assert.deepEqual(captured, opening);
      } finally { svc.close(); }
    });
  });
}

for (const change of ["disable", "narrow"] as const) for (const stage of ["opening", "cached"] as const) {
  test(`QEA-29: ${change} during ${stage} suggestion preparation keeps withdrawn sessions out of model dispatch and cached results`, { timeout: 30_000 }, async () => {
    await withTempDir("molis-sessions-suggest-fence-", async root => {
      const homeDir = path.join(root, "home"), userHome = path.join(root, "user"), unlinked = path.join(root, "unlinked");
      for (const dir of [homeDir, userHome, unlinked]) await mkdir(dir, { recursive: true });
      await writeClaudeSession(userHome, "fixture", "scope-fence", unlinked, "Withdrawn opening", "2026-11-10T10:00:00Z");
      let dispatched = 0;
      const state = {
        searchEvents: 0,
        snapshot: { projects: [{ project_id: "p1", display_name: "Project" }], directories: [], bindings: [] },
        suggester: {
          suggest: async (input, _signal, beforeDispatch) => {
            await beforeDispatch?.();
            dispatched++;
            return { items: input.groups.map(group => ({ group: group.ref, project: 0, alternatives: [], reason: "Fixture match", evidence: [] })) };
          },
        } satisfies SessionAttributionSuggester,
      };
      const base = buildTestPorts(homeDir, userHome, state);
      let pauseOpening: (() => Promise<void>) | undefined;
      let pauseSnapshot: (() => Promise<void>) | undefined;
      const svc = new SessionsService(homeDir, { ...base,
        files: { ...base.files, open: async (...args) => {
          const pause = pauseOpening; pauseOpening = undefined;
          await pause?.();
          return base.files.open(...args);
        } },
        projects: { read: async op => {
          const value = await base.projects.read(op);
          const pause = pauseSnapshot; pauseSnapshot = undefined;
          await pause?.();
          return value;
        } },
      });
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      try {
        await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
        await svc.waitForDiscoveryIdle();
        const key = (await svc.list({ view: "unfiled" }, PERSON_CALLER)).sessions[0]!.session_key;
        if (stage === "cached") {
          assert.equal((await svc.attributionSuggest({ session_keys: [key] }, PERSON_CALLER)).suggestions[0]?.suggestion.status, "ready");
        }
        const originalDispatches = dispatched;
        const pause = async () => { entered.resolve(); await release.promise; };
        if (stage === "opening") pauseOpening = pause; else pauseSnapshot = pause;
        const pending = svc.attributionSuggest({ session_keys: [key] }, PERSON_CALLER);
        // Attach immediately, including the expected refusal, so a fast rejection is observed.
        const outcome = pending.then(value => ({ value, error: null }), error => ({ value: null, error }));
        await Promise.race([entered.promise, outcome.then(() => { throw new Error("Suggestion did not reach the held boundary"); })]);
        await svc.scopeSet({ sources: [{ entry_id: "claude-code",
          allowed: change !== "disable", directories: { mode: change === "narrow" ? "linked_projects" : "all" } }] }, PERSON_CALLER);
        release.resolve();
        const result = await outcome;
        assert.equal(dispatched, originalDispatches, "withdrawn material must never reach model dispatch");
        if (stage === "cached") assert.deepEqual(result.value, { suggestions: [] });
        else assert.equal(result.error?.code, "sessions.scope_changed");
        await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
        await svc.waitForDiscoveryIdle();
        const restored = (await svc.list({ view: "unfiled" }, PERSON_CALLER)).sessions.find(row => row.session_key === key)!;
        assert.equal(restored.attribution.state, "unfiled");
        if (restored.attribution.state === "unfiled") assert.equal(restored.attribution.suggestion?.status ?? null, stage === "cached" ? "ready" : null,
          "a refused dispatch must not persist even a failed suggestion");
        const recovered = await svc.attributionSuggest({ session_keys: [key] }, PERSON_CALLER);
        assert.equal(recovered.suggestions[0]?.suggestion.status, "ready");
        assert.equal(dispatched, 1, "cached recovery stays cached; an uncached recovery dispatches exactly once");
      } finally { release.resolve(); svc.close(); }
    });
  });
}

test("SRB-14 SRB-15 a session is filed by the person, by their folder, or not at all, and a tool never files one", async () => {
  await withTempDir("molis-sessions-svc-", async root => {
    const homeDir = path.join(root, "home");
    const userHome = path.join(root, "user");
    await mkdir(homeDir, { recursive: true });
    await mkdir(userHome, { recursive: true });

    const dirAlpha = path.join(root, "ws-alpha");
    const dirBeta = path.join(root, "ws-beta");
    const dirShared = path.join(root, "ws-shared");
    const dirRuntimeOnly = path.join(root, "ws-runtime");
    const dirFormerlyLinked = path.join(root, "ws-formerly-linked");
    const dirUnrelated = path.join(root, "ws-none");
    for (const d of [dirAlpha, dirBeta, dirShared, dirRuntimeOnly, dirFormerlyLinked, dirUnrelated]) {
      await mkdir(d, { recursive: true });
    }

    await writeClaudeSession(userHome, "p1", "sess-auto", dirAlpha, "Auto in alpha", "2026-11-10T10:01:00.000Z");
    await writeClaudeSession(userHome, "p1", "sess-other-report", dirAlpha, "Auto with other runtime binding", "2026-11-10T10:02:00.000Z");
    await writeClaudeSession(userHome, "p1", "sess-ambig", dirShared, "Ambiguous shared folder", "2026-11-10T10:03:00.000Z");
    await writeClaudeSession(userHome, "p1", "sess-reported", dirRuntimeOnly, "Runtime bound session", "2026-11-10T10:04:00.000Z");
    await writeClaudeSession(userHome, "p1", "sess-tool-linked", dirRuntimeOnly, "Tool linked folder only", "2026-11-10T10:05:00.000Z");
    await writeClaudeSession(userHome, "p1", "sess-rel-gone", dirFormerlyLinked, "Previously linked folder", "2026-11-10T10:06:00.000Z");
    await writeClaudeSession(userHome, "p1", "sess-none", dirUnrelated, "No relation session", "2026-11-10T10:07:00.000Z");

    const nowIso = "2026-11-10T10:00:00.000Z";
    const state: { snapshot: SessionProjectSnapshot; suggester?: SessionAttributionSuggester | null; searchEvents: number; nowIso?: string } = {
      searchEvents: 0,
      nowIso: "2026-11-10T11:00:00.000Z",
      suggester: {
        suggest: async input => ({
          items: input.groups.map(g => ({
            group: g.ref,
            project: 0,
            alternatives: [],
            reason: "Belongs to Project Alpha",
            evidence: [{ kind: "title" as const, text: g.titles[0] ?? "task" }],
          })),
        }),
      },
      snapshot: {
        projects: [
          { project_id: "proj-a", display_name: "Project Alpha" },
          { project_id: "proj-b", display_name: "Project Beta" },
        ],
        directories: [
          { workspace_id: "ws-a", canonical_path: dirAlpha, realpath_verified: true, display_name: "ws-alpha", project_ids: ["proj-a"], person_project_ids: ["proj-a"], created_at: nowIso, updated_at: nowIso },
          { workspace_id: "ws-b", canonical_path: dirBeta, realpath_verified: true, display_name: "ws-beta", project_ids: ["proj-b"], person_project_ids: ["proj-b"], created_at: nowIso, updated_at: nowIso },
          { workspace_id: "ws-sh", canonical_path: dirShared, realpath_verified: true, display_name: "ws-shared", project_ids: ["proj-a", "proj-b"], person_project_ids: ["proj-a", "proj-b"], created_at: nowIso, updated_at: nowIso },
          { workspace_id: "ws-rt", canonical_path: dirRuntimeOnly, realpath_verified: true, display_name: "ws-runtime", project_ids: ["proj-b"], person_project_ids: [], created_at: nowIso, updated_at: nowIso },
          { workspace_id: "ws-former", canonical_path: dirFormerlyLinked, realpath_verified: true, display_name: "ws-formerly-linked", project_ids: ["proj-a"], person_project_ids: ["proj-a"], created_at: nowIso, updated_at: nowIso },
        ],
        bindings: [
          { binding_id: "b-1", runtime_id: "claude-code", stable_work_context_id: "sess-other-report", project_id: "proj-b", bound_by: "runtime:claude-code", created_at: nowIso, updated_at: nowIso },
          { binding_id: "b-2", runtime_id: "claude-code", stable_work_context_id: "sess-reported", project_id: "proj-b", bound_by: "runtime:claude-code", created_at: nowIso, updated_at: nowIso },
        ],
      },
    };

    const svc = new SessionsService(homeDir, buildTestPorts(homeDir, userHome, state));
    try {
      await svc.scopeSet(
        {
          sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }],
        },
        PERSON_CALLER,
      );
      await svc.waitForDiscoveryIdle();
      // First read primes derived directory cache while `dirFormerlyLinked` is linked to `proj-a`.
      await svc.list({ view: "all" }, PERSON_CALLER);
      // Unlink `dirFormerlyLinked`: what its folder filed is filed no longer.
      state.snapshot = {
        ...state.snapshot,
        directories: state.snapshot.directories.filter(d => d.workspace_id !== "ws-former"),
      };

      const all = await svc.list({ view: "all" }, PERSON_CALLER);
      const byNative = new Map((all.sessions as ExternalSessionRow[]).map(r => [r.identity.native_id, r]));
      assert.equal(byNative.get("sess-auto")?.attribution.state, "auto");
      const otherReportAttr = byNative.get("sess-other-report")?.attribution;
      assert.equal(otherReportAttr?.state, "auto");
      assert.equal(otherReportAttr?.state === "auto" ? otherReportAttr.tool_reported_other?.project.project_id : undefined, "proj-b");
      const waiting = (id: string) => {
        const attr = byNative.get(id)?.attribution;
        return attr?.state === "unfiled" ? { candidates: attr.candidates.map(one => one.project_id), reported: attr.reported?.project.project_id, left: attr.left } : attr?.state;
      };
      const nothing = { candidates: [], reported: undefined, left: undefined };
      assert.deepEqual(waiting("sess-ambig"), { ...nothing, candidates: ["proj-a", "proj-b"] });
      assert.deepEqual(waiting("sess-reported"), { ...nothing, reported: "proj-b" }, "what a tool says is offered, not filed");
      // A folder only a tool brought in, one no longer linked and one never linked say the same: nothing.
      for (const id of ["sess-tool-linked", "sess-rel-gone", "sess-none"]) assert.deepEqual(waiting(id), nothing, id);
      const inBeta = await svc.list({ view: "project" }, { ...PERSON_CALLER, project_id: "proj-b" });
      assert.equal(inBeta.sessions.length, 0, "and it is not listed in that project either");
      assert.equal((await svc.list({ view: "unfiled" }, PERSON_CALLER)).total, 5);

      const countBeta = async () => (await svc.scopeRead({}, personInProject("proj-b"))).project_ai_reads.find(row => row.current)?.counts;
      assert.deepEqual(await countBeta(), { filed: 0, reported: 1, ai_readable: 0, blocked: [] });
      const originalScope = { entry_id: "claude-code", directories: { mode: "all" } } as const;
      await svc.scopeSet({ sources: [{ ...originalScope, allowed: false }] }, PERSON_CALLER);
      assert.deepEqual(await countBeta(), { filed: 0, reported: 0, ai_readable: 0, blocked: [] },
        "turning the source off must not turn an unconfirmed report into a filed session");
      const alpha = (await svc.scopeRead({}, personInProject("proj-a"))).project_ai_reads.find(row => row.current)?.counts;
      assert.equal(alpha?.filed, 2);
      assert.equal(alpha?.blocked[0]?.count, 2);
      await svc.scopeSet({ sources: [{ ...originalScope, allowed: true }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      assert.deepEqual(await countBeta(), { filed: 0, reported: 1, ai_readable: 0, blocked: [] });

      const targetRow = byNative.get("sess-none")!;
      assert.equal(targetRow.attribution_revision, 0);
      const confirmed = await svc.attributionSet(
        { session_key: targetRow.session_key, decision: { kind: "project", project_id: "proj-b" } },
        PERSON_CALLER,
      );
      assert.equal(confirmed.attribution.state, "manual");
      assert.equal(confirmed.attribution_revision, 1);

      const leftUnfiled = await svc.attributionSet(
        { session_key: targetRow.session_key, decision: { kind: "leave_unfiled" } },
        PERSON_CALLER,
      );
      assert.equal(leftUnfiled.attribution.state === "unfiled" && leftUnfiled.attribution.left, true);
      assert.equal(leftUnfiled.attribution_revision, 2);

      const restored = await svc.attributionSet({ session_key: targetRow.session_key, decision: { kind: "undo" } }, PERSON_CALLER);
      assert.equal(restored.attribution.state === "manual" && restored.attribution.project.project_id, "proj-b");
      assert.equal(restored.attribution_revision, 3);

      const cleared = await svc.attributionSet(
        { session_key: targetRow.session_key, decision: { kind: "clear" } },
        PERSON_CALLER,
      );
      assert.deepEqual(cleared.attribution, { state: "unfiled", candidates: [], suggestion: null });
      assert.equal(cleared.attribution_revision, 4, "clear never resets attribution_revision to 0");

      const noCas = await svc.attributionSet(
        { session_key: targetRow.session_key, decision: { kind: "project", project_id: "proj-a" } },
        PERSON_CALLER,
      );
      assert.equal(noCas.attribution.state, "manual", "Decision 70 / P1-05: single-user save succeeds without CAS rejection");
      assert.equal(noCas.attribution_revision, 5);

      // Confirm `targetRow` to `proj-b` at 11:00, then run a suggestion at 12:00 pointing to `proj-a`: surfaces `later_suggestion` without altering what they chose.
      const reconfirmed = await svc.attributionSet(
        { session_key: targetRow.session_key, decision: { kind: "project", project_id: "proj-b" } },
        PERSON_CALLER,
      );
      assert.equal(reconfirmed.attribution.state, "manual");
      state.nowIso = "2026-11-10T12:00:00.000Z";
      await svc.attributionSuggest({ session_keys: [targetRow.session_key] }, PERSON_CALLER);
      const withLater = (await svc.list({ view: "all" }, PERSON_CALLER)).sessions.find(r => r.session_key === targetRow.session_key) as ExternalSessionRow;
      assert.equal(withLater.attribution.state, "manual");
      assert.equal(withLater.attribution.state === "manual" ? withLater.attribution.project.project_id : undefined, "proj-b");
      assert.equal(withLater.attribution.state === "manual" ? withLater.attribution.later_suggestion?.project?.project_id : undefined, "proj-a");

      // Delete `proj-b`: the choice survives, so no rule files the session elsewhere in its place.
      state.snapshot = {
        ...state.snapshot,
        projects: [{ project_id: "proj-a", display_name: "Project Alpha" }],
      };
      svc.purgeProject("proj-b");
      const afterPurge = await svc.list({ view: "unfiled" }, PERSON_CALLER);
      const goneRow = (afterPurge.sessions as ExternalSessionRow[]).find(r => r.session_key === targetRow.session_key);
      assert.equal(goneRow?.attribution.state, "unfiled");
    } finally {
      svc.close();
    }
  });
});

test("SRB-12 SRB-15 SRB-16 scope counts, project AI permission, suggestion caching/groups cap and Host wiring", async () => {
  await withTempDir("molis-sessions-counts-", async root => {
    const homeDir = path.join(root, "home");
    const userHome = path.join(root, "user");
    const wsDir = path.join(root, "proj-one-dir");
    await mkdir(homeDir, { recursive: true });
    await mkdir(userHome, { recursive: true });
    await mkdir(wsDir, { recursive: true });

    for (let i = 0; i < 22; i++) {
      const uniqueDir = path.join(root, `unfiled-dir-${i}`);
      await mkdir(uniqueDir, { recursive: true });
      await writeClaudeSession(userHome, "batch", `sess-group-${i}`, uniqueDir, `Group ${i} task`, `2026-11-10T11:${String(i).padStart(2, "0")}:00.000Z`);
    }
    await writeClaudeSession(userHome, "batch", "sess-filed-one", wsDir, "Filed session", "2026-11-10T12:00:00.000Z");
    // B103-2: a subagent of the filed session, in the same directory: recorded under it, never counted as a session of the project.
    await mkdir(path.join(userHome, ".claude", "projects", "batch", "sess-filed-one", "subagents"), { recursive: true });
    await writeFile(path.join(userHome, ".claude", "projects", "batch", "sess-filed-one", "subagents", "agent-f1.jsonl"),
      JSON.stringify({ sessionId: "sess-filed-one", isSidechain: true, cwd: wsDir, timestamp: "2026-11-10T12:01:00.000Z", message: { role: "user", content: "Look around" } }) + "\n", "utf8");

    let suggestCalls = 0;
    const nowIso = "2026-11-10T10:00:00.000Z";
    const state: { snapshot: SessionProjectSnapshot; suggester?: SessionAttributionSuggester | null; searchEvents: number } = {
      searchEvents: 0,
      suggester: {
        suggest: async input => {
          suggestCalls++;
          return {
            items: input.groups.map(g => ({
              group: g.ref,
              project: input.projects[0]?.ref ?? null,
              alternatives: [],
              reason: "目录与项目名称接近",
              evidence: [{ kind: "title" as const, text: g.titles[0] ?? "task" }],
            })),
          };
        },
      },
      snapshot: {
        projects: [{ project_id: "proj-1", display_name: "Project One" }],
        directories: [
          { workspace_id: "ws-1", canonical_path: wsDir, realpath_verified: true, display_name: "proj-one-dir", project_ids: ["proj-1"], person_project_ids: ["proj-1"], created_at: nowIso, updated_at: nowIso },
        ],
        bindings: [],
      },
    };

    const svc = new SessionsService(homeDir, buildTestPorts(homeDir, userHome, state));
    try {
      await svc.scopeSet(
        { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] },
        PERSON_CALLER,
      );
      await svc.waitForDiscoveryIdle();

      // SLIM-20-L1-cursor: a continuation belongs to both the reader and the session selection.
      const first = await svc.list({ view: "all", limit: 1 }, PERSON_CALLER);
      assert.ok(first.next_cursor);
      const resume = { view: "all" as const, limit: 1, cursor: first.next_cursor };
      const following = await svc.list(resume, PERSON_CALLER);
      assert.equal(following.sessions.length, 1);
      assert.notEqual(following.sessions[0]!.session_key, first.sessions[0]!.session_key);
      const invalidCursor = { code: "sessions.cursor_invalid", text_key: "common.error.invalid" };
      await assert.rejects(svc.list({ ...resume, view: "unfiled" }, PERSON_CALLER), invalidCursor);
      await assert.rejects(svc.list(resume, { ...PERSON_CALLER, audit_actor_id: "other-reader" }), invalidCursor);

      const countsOpen = (await svc.scopeRead({ include_counts: true }, personInProject("proj-1"))).project_ai_reads[0]!;
      assert.equal(countsOpen.current, true);
      assert.equal(countsOpen.counts?.filed, 1);
      assert.equal(countsOpen.counts?.ai_readable, 1);
      assert.equal(countsOpen.counts?.blocked.length, 0);

      // Stop claude-code: `filed` stays 1, `ai_readable` drops to 0, `blocked` names claude-code (count 1).
      await svc.scopeSet(
        { sources: [{ entry_id: "claude-code", allowed: false, directories: { mode: "all" } }] },
        PERSON_CALLER,
      );
      const countsBlocked = (await svc.scopeRead({ include_counts: true }, personInProject("proj-1"))).project_ai_reads[0]!;
      assert.equal(countsBlocked.counts?.filed, 1);
      assert.equal(countsBlocked.counts?.ai_readable, 0);
      assert.equal(countsBlocked.counts?.blocked[0]?.entry_id, "claude-code");
      assert.equal(countsBlocked.counts?.blocked[0]?.count, 1);

      // Re-open source and verify `too_many_groups` (> 20 directory groups) + cached `suggest` + `retry: true`.
      await svc.scopeSet(
        { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] },
        PERSON_CALLER,
      );
      await svc.waitForDiscoveryIdle();
      const unfiled = await svc.list({ view: "unfiled", limit: 30 }, PERSON_CALLER);
      assert.equal(unfiled.sessions.length, 22);

      await assert.rejects(
        () => svc.attributionSuggest({ session_keys: unfiled.sessions.map(s => s.session_key) }, PERSON_CALLER),
        (err: unknown) => err instanceof ActionError && err.code === "sessions.too_many_groups"
          && err.text_key === "workbench.sessions.error.too-many-groups" && err.text_args?.limit === EXTERNAL_SESSION_SUGGEST_MAX_GROUPS,
      );

      const twoKeys = unfiled.sessions.slice(0, 2).map(s => s.session_key);
      const firstSuggest = await svc.attributionSuggest({ session_keys: twoKeys }, PERSON_CALLER);
      assert.equal(firstSuggest.suggestions.length, 2);
      assert.equal(firstSuggest.suggestions[0]?.suggestion.status, "ready");
      assert.equal(suggestCalls, 1);

      await svc.attributionSuggest({ session_keys: twoKeys }, PERSON_CALLER);
      assert.equal(suggestCalls, 1, "cached input_digest skips second model call");

      await svc.attributionSuggest({ session_keys: twoKeys, retry: true }, PERSON_CALLER);
      assert.equal(suggestCalls, 2, "retry forces fresh model call");

      // Project AI read toggle succeeds without single-user CAS blocking (Decision 70 / P1-05).
      const permit1 = await svc.projectAiReadSet({ allowed: true }, personInProject("proj-1"));
      assert.equal(permit1.allowed, true);
      assert.equal(permit1.revision, 1);
      const permit2 = await svc.projectAiReadSet({ allowed: false }, personInProject("proj-1"));
      assert.equal(permit2.allowed, false);
      assert.ok(permit2.revision >= 1);
    } finally {
      svc.close();
    }

    // Also verify `MolisWorkLocalHost` registers `system.sessions` actions cleanly.
    const hostHome = path.join(root, "host-home");
    await mkdir(hostHome, { recursive: true });
    const host = new MolisWorkLocalHost({ homeDirectory: hostHome, sessions: { homeRoot: userHome, env: {} }, completeText: null });
    try {
      const res = await host.homeActionClient().invoke({ ...PERSON_CALLER, permissions: ["sessions:read"] }, sessionsActions.scopeRead, {}) as { sources: Array<{ entry_id: string; adapter: string }> };
      assert.ok(res.sources.some(src => src.entry_id === "codex" && src.adapter === "available"));
      assert.ok(res.sources.some(src => src.entry_id === "cursor" && src.adapter === "none"));
    } finally {
      await host.close();
    }
  });
});

test("history authorization detects an earlier page losing its project while checking the next page", async () => {
  await withTempDir("molis-sessions-paged-auth-", async root => {
    const home = path.join(root, "home"), user = path.join(root, "user"), folder = path.join(root, "project");
    await mkdir(home);
    await mkdir(path.join(folder, ".git"), { recursive: true });
    const now = "2026-11-10T10:00:00.000Z";
    for (let i = 0; i <= EXTERNAL_SESSION_LIST_MAX; i++) {
      await writeClaudeSession(user, "project", "session-" + i, folder, "Conversation " + i, now);
    }
    const agent: ActionCallContext = { actor_id: "agent:prologue", project_id: "p", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
    const service = new SessionsService(home, buildTestPorts(home, user, { searchEvents: 0, nowIso: now, snapshot: {
      projects: [{ project_id: "p", display_name: "Project" }, { project_id: "other", display_name: "Other" }], bindings: [],
      directories: [{ workspace_id: "ws", canonical_path: folder, realpath_verified: true, display_name: "project",
        project_ids: ["p"], person_project_ids: ["p"], created_at: now, updated_at: now }],
    } }));
    try {
      await service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await service.waitForDiscoveryIdle();
      const permit = await service.projectAiReadSet({ allowed: true }, personInProject("p"));
      const page = await service.list({ view: "project", limit: EXTERNAL_SESSION_LIST_MAX }, agent);
      assert.equal(page.sessions.length, EXTERNAL_SESSION_LIST_MAX);
      assert.ok(page.next_cursor);
      const last = await service.list({ view: "project", cursor: page.next_cursor }, agent);
      assert.equal(last.sessions.length, 1);
      const first = { session_keys: page.sessions.map(row => row.session_key) };
      const rest = { session_keys: last.sessions.map(row => row.session_key) };
      const selection = await service.list({ view: "project", limit: EXTERNAL_SESSION_LIST_MAX }, personInProject("p"));
      assert.deepEqual(selection.sessions.map(row => row.session_key), first.session_keys);
      const expected = { scope_revision: selection.scope_revision, permit_revision: permit.revision,
        attribution_revisions: selection.sessions.map(row => { assert.ok("attribution_revision" in row); return row.attribution_revision; }) };
      const checked = await service.historyAuthorize({ ...first, expected }, agent);
      for (const allowed of [true, false, true]) {
        await service.projectAiReadSet({ allowed }, personInProject("other"));
        assert.deepEqual(await service.historyAuthorize({ ...first, expected }, agent), checked);
      }
      assert.equal((await service.historyAuthorize(rest, agent)).scope_revision, checked.scope_revision);
      await service.projectAiReadSet({ allowed: false }, personInProject("p"));
      await assert.rejects(service.historyAuthorize(first, agent), { code: "sessions.project_ai_read_off" });
      await service.projectAiReadSet({ allowed: true }, personInProject("p"));
      await assert.rejects(service.historyAuthorize({ ...first, expected }, agent), { code: "sessions.scope_changed" });
      const renewed = await service.historyAuthorize(first, agent);
      assert.notEqual(renewed.scope_revision, checked.scope_revision);
      const changed = await service.historyAuthorize(rest, { ...agent, beforeEffect: async () => {
        await service.attributionSet({ session_key: first.session_keys[0]!, decision: { kind: "leave_unfiled" } }, PERSON_CALLER);
      } });
      await assert.rejects(service.historyAuthorize(first, agent), { code: "sessions.not_found" });
      assert.notEqual(changed.scope_revision, renewed.scope_revision);
    } finally {
      service.close();
    }
  });
});

test("F-horiz-runtime-44: cold-start historyAuthorize succeeds in linked_projects and root-exact modes from persisted ws_* workspace cache", async () => {
  await withTempDir("molis-sessions-cold-auth-", async root => {
    const homeDir = path.join(root, "home");
    const userHome = path.join(root, "user");
    const wsDir = path.join(root, "linked-root");
    for (const d of [homeDir, userHome, path.join(wsDir, ".git")]) await mkdir(d, { recursive: true });
    await writeClaudeSession(userHome, "p1", "sess-cold-exact", wsDir, "Cold start session", "2026-11-10T10:00:00.000Z");

    const nowIso = "2026-11-10T10:00:00.000Z";
    const state: { snapshot: SessionProjectSnapshot; searchEvents: number } = {
      searchEvents: 0,
      snapshot: {
        projects: [{ project_id: "proj-1", display_name: "Project One" }],
        directories: [
          { workspace_id: "ws-1", canonical_path: wsDir, realpath_verified: true, display_name: "linked-root", project_ids: ["proj-1"], person_project_ids: ["proj-1"], created_at: nowIso, updated_at: nowIso },
        ],
        bindings: [],
      },
    };

    let sessionKey = "";
    const svc1 = new SessionsService(homeDir, buildTestPorts(homeDir, userHome, state));
    try {
      await svc1.scopeSet(
        { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }] },
        PERSON_CALLER,
      );
      await svc1.waitForDiscoveryIdle();
      await svc1.projectAiReadSet({ allowed: true }, personInProject("proj-1"));
      const listed = await svc1.list({ view: "all" }, PERSON_CALLER);
      assert.equal(listed.sessions.length, 1);
      assert.equal(listed.sessions[0]?.attribution.state, "auto");
      sessionKey = listed.sessions[0]!.session_key;
    } finally {
      svc1.close();
    }

    // Reopen a fresh SessionsService (cold memory cache) and call historyAuthorize directly without warming via list/scopeRead.
    const svc2 = new SessionsService(homeDir, buildTestPorts(homeDir, userHome, state));
    const agentCaller: ActionCallContext = { actor_id: "agent:prologue", project_id: "proj-1", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
    try {
      const auth1 = await svc2.historyAuthorize({ session_keys: [sessionKey] }, agentCaller);
      assert.ok(auth1.scope_revision.length > 0 && auth1.revision.length > 0);

      // Even when dirDigest shifts due to an unrelated project change, cached ws_* identity keeps automatic attribution intact.
      state.snapshot = {
        ...state.snapshot,
        projects: [...state.snapshot.projects, { project_id: "proj-2", display_name: "Project Two" }],
      };
      const auth2 = await svc2.historyAuthorize({ session_keys: [sessionKey] }, agentCaller);
      assert.ok(auth2.revision.length > 0 && auth2.revision !== auth1.revision);
      assert.notEqual(auth2.scope_revision, auth1.scope_revision);

      // Unlinking the root-exact directory still revokes automatic attribution (ws_* never clobbered dir_* session row).
      state.snapshot = { ...state.snapshot, directories: [] };
      await assert.rejects(
        () => svc2.historyAuthorize({ session_keys: [sessionKey] }, agentCaller),
        (err: unknown) => err instanceof ActionError && err.code === "sessions.not_found",
      );
    } finally {
      svc2.close();
    }
  });
});

for (const trigger of ["narrow", "directoriesChanged"] as const) {
  test(`F-horiz-runtime-51: cancelling in-flight discovery via ${trigger} reschedules immediately instead of sticking in reading`, async () => {
    await withTempDir("molis-sessions-cancel-resched-", async root => {
      const homeDir = path.join(root, "home");
      const userHome = path.join(root, "user");
      const wsDir = path.join(root, "ws-p1");
      for (const d of [homeDir, userHome, wsDir]) await mkdir(d, { recursive: true });
      await writeClaudeSession(userHome, "p1", "sess-resched", wsDir, "Rescheduled session", "2026-11-10T10:00:00.000Z");

      const nowIso = "2026-11-10T11:00:00.000Z";
      const state: { snapshot: SessionProjectSnapshot; searchEvents: number; nowIso?: string } = {
        searchEvents: 0,
        nowIso,
        snapshot: {
          projects: [{ project_id: "proj-1", display_name: "Project One" }],
          directories: [
            { workspace_id: "ws-1", canonical_path: wsDir, realpath_verified: true, display_name: "ws-p1", project_ids: ["proj-1"], person_project_ids: ["proj-1"], created_at: nowIso, updated_at: nowIso },
          ],
          bindings: [],
        },
      };

      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let holdFirstList = true;
      const base = buildTestPorts(homeDir, userHome, state);
      const svc = new SessionsService(homeDir, {
        ...base,
        files: {
          ...base.files,
          list: async (r, rel, signal) => {
            if (holdFirstList) {
              holdFirstList = false;
              entered.resolve();
              await new Promise<void>(resolve => {
                if (signal.aborted) {
                  resolve();
                  return;
                }
                const onAbort = () => resolve();
                signal.addEventListener("abort", onAbort, { once: true });
                void release.promise.then(() => {
                  signal.removeEventListener("abort", onAbort);
                  resolve();
                });
              });
              signal.throwIfAborted();
            }
            return base.files.list(r, rel, signal);
          },
        },
      });
      try {
        await svc.scopeSet(
          {
            sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: trigger === "narrow" ? "all" : "linked_projects" } }],
          },
          PERSON_CALLER,
        );
        await entered.promise;

        if (trigger === "narrow") {
          await svc.scopeSet(
            {
              sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }],
            },
            PERSON_CALLER,
          );
        } else {
          svc.directoriesChanged();
        }
        await svc.waitForDiscoveryIdle();

        // Only 1 second later (far below the 5-minute stale threshold), list() must reschedule the orphaned reading state.
        state.nowIso = "2026-11-10T11:00:01.000Z";
        await svc.list({ view: "all" }, PERSON_CALLER);
        await svc.waitForDiscoveryIdle();

        const converged = await svc.list({ view: "all" }, PERSON_CALLER);
        const src = converged.sources.find(item => item.entry_id === "claude-code");
        assert.equal(src?.state, "complete", "orphaned reading source must converge to complete after list()");
        assert.equal(converged.sessions.length, 1);
      } finally {
        release.resolve();
        svc.close();
      }
    });
  });
}

test("Decision 70: attribution suggestions keep >120-char reason, >4 evidence items, and >200-char evidence text while redacting secrets", async () => {
  await withTempDir("molis-sessions-suggest-uncapped-", async root => {
    const homeDir = path.join(root, "home"), userHome = path.join(root, "user"), unlinked = path.join(root, "unlinked");
    for (const dir of [homeDir, userHome, unlinked]) await mkdir(dir, { recursive: true });
    await writeClaudeSession(userHome, "fixture", "uncapped-1", unlinked, "Long suggestion check", "2026-11-10T10:00:00Z");
    const longReason = `这条会话与项目完全匹配：${"包含多个模块重构与验收记录说明。".repeat(12)}`;
    const longEvidenceText = `完整证据引文：${"用户多次提到同一发布计划与架构边界。".repeat(16)}`;
    const syntheticKeyShape = ["sk", "ant", "api03", "fixturevalue1234567890abcdef"].join("-");
    assert.ok(longReason.length > 180);
    assert.ok(longEvidenceText.length > 260);
    const snapshot: SessionProjectSnapshot = { projects: [{ project_id: "p1", display_name: "Alpha" }], directories: [], bindings: [] };
    const suggester: SessionAttributionSuggester = {
      suggest: async () => ({
        items: [{
          group: 0, project: 0, alternatives: [],
          reason: `${longReason} ${syntheticKeyShape}`,
          evidence: Array.from({ length: 6 }, (_, i) => ({
            kind: "message" as const,
            text: i === 0 ? longEvidenceText : `证据条目 ${i + 1}`,
          })),
        }],
      }),
    };
    const svc = new SessionsService(homeDir, createHostSessionsPorts(homeDir, () => undefined, () => {}, {
      homeRoot: userHome,
      ports: { projects: { read: async op => op(snapshot) }, suggester: () => suggester },
    }));
    try {
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      const key = (await svc.list({ view: "unfiled" }, PERSON_CALLER)).sessions[0]!.session_key;
      const result = await svc.attributionSuggest({ session_keys: [key] }, PERSON_CALLER);
      const suggestion = result.suggestions[0]!.suggestion;
      assert.equal(suggestion.status, "ready");
      assert.ok(suggestion.reason.startsWith(longReason), "reason >120 chars is preserved intact");
      assert.ok(!suggestion.reason.includes(syntheticKeyShape), "secrets are still redacted");
      assert.equal(suggestion.evidence.length, 6, ">4 evidence items are preserved intact");
      assert.equal(suggestion.evidence[0]!.text, longEvidenceText, ">200-char evidence text is preserved intact");
      const list = await svc.list({ view: "unfiled" }, PERSON_CALLER);
      const history = await svc.historyRead({ session_key: key }, PERSON_CALLER);
      for (const session of [list.sessions[0]!, history.session]) {
        assert.equal(session.attribution.state, "unfiled");
        assert.equal(session.attribution.suggestion?.reason, suggestion.reason);
      }
      const results = [
        [sessionsActions.attributionSuggest, result],
        [sessionsActions.list, list],
        [sessionsActions.historyRead, history],
      ] as const;
      const mismatches = results.filter(([definition, value]) => !compileActionSchema(definition.action.output_schema!)(value));
      assert.deepEqual(mismatches.map(([definition]) => definition.capability_id), []);
    } finally {
      svc.close();
    }
  });
});

test("P1-05 C-09: external session scopes and project AI read permits live in UnifiedPermissionService with zero standalone SQLite permission tables", async () => {
  await withTempDir("molis-sessions-ups-", async root => {
    const homeDir = path.join(root, "home"), userHome = path.join(root, "user"), repoDir = path.join(root, "repo");
    for (const dir of [homeDir, userHome, repoDir]) await mkdir(dir, { recursive: true });
    await writeClaudeSession(userHome, "ups", "ups-1", repoDir, "UPS governed session", "2026-11-10T10:00:00Z");

    const hostPerms = createHostPermissions(homeDir, { partition: () => [], home: () => undefined });
    const nowIso = "2026-11-10T10:00:00.000Z";
    const snapshot: SessionProjectSnapshot = {
      projects: [{ project_id: "proj-ups", display_name: "UPS Project" }],
      directories: [{ workspace_id: "ws-ups", canonical_path: repoDir, realpath_verified: true, display_name: "ws-ups", project_ids: ["proj-ups"], person_project_ids: ["proj-ups"], created_at: nowIso, updated_at: nowIso }],
      bindings: [],
    };
    const svc = new SessionsService(homeDir, createHostSessionsPorts(homeDir, () => undefined, () => {}, {
      homeRoot: userHome,
      ports: {
        projects: { read: async op => op(snapshot) },
      },
    }));
    try {
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await svc.projectAiReadSet({ allowed: true }, personInProject("proj-ups"));
      await svc.waitForDiscoveryIdle();

      // Verify neither legacy standalone permission table exists in home.db, while permission_grants holds both.
      const db = new DatabaseSync(homeSqlitePath(homeDir, "home"), { readOnly: true });
      try {
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(r => r.name);
        assert.equal(tables.includes("session_read_scopes"), false, "session_read_scopes table must be deleted");
        assert.equal(tables.includes("session_project_ai_reads"), false, "session_project_ai_reads table must be deleted");
      } finally {
        db.close();
      }
      const grants = await hostPerms.service.listGrants(PERSON_CALLER, { capabilityPrefix: "sessions:" }, { page_size: 50 });
      assert.ok(grants.items.some(g => g.capability.startsWith("sessions:scope:claude-code:") && g.effect === "allow"), "scope grant stored in UPS");
      const aiGrant = grants.items.find(g => g.capability === capability.sessionsRead && g.scope.kind === "partition" && g.scope.partitionId === "proj-ups" && g.effect === "allow");
      assert.ok(aiGrant, "project AI read permit stored in UPS");

      const agentCaller: ActionCallContext = {
        actor_id: "agent:ups",
        project_id: "proj-ups",
        audience: "agent",
        principal: { kind: "assistant" },
        permissions: ["sessions:read"],
      };
      const listed = await svc.list({ view: "project" }, agentCaller);
      assert.equal(listed.sessions.length, 1);
      const sessionKey = listed.sessions[0]!.session_key;
      const before = await svc.historyRead({ session_key: sessionKey, limit: 50 }, agentCaller);
      assert.equal(before.entries.length, 2);

      // Revoking `sessions:read` directly via UnifiedPermissionService immediately blocks AI session queries (`C-09`).
      await hostPerms.service.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: "proj-ups" }, aiGrant.grantId);
      const readOff = (err: unknown) => err instanceof ActionError && err.code === "sessions.project_ai_read_off"
        && err.text_key === "workbench.sessions.error.ai-read-off" && err.details?.next_step === "open_project_ai_read";
      await assert.rejects(
        () => svc.historyRead({ session_key: sessionKey, limit: 50 }, agentCaller),
        readOff,
        "revoking sessions:read directly in UPS immediately blocks history reads",
      );
      await assert.rejects(
        () => svc.list({ view: "project" }, agentCaller),
        readOff,
        "revoking sessions:read directly in UPS immediately blocks session list",
      );
    } finally {
      svc.close();
      hostPerms.close();
    }
  });
});

test("decision 91: complete groups retain exact opening messages inline or by a readable material reference", async () => {
  await withTempDir("molis-sessions-verbatim-", async root => {
    const homeDir = path.join(root, "home"), userHome = path.join(root, "user");
    const overDir = path.join(root, "over"), underDir = path.join(root, "under"), limitDir = path.join(root, "limit");
    const folder = path.join(userHome, ".claude", "projects", "verbatim");
    for (const dir of [homeDir, folder, overDir, underDir, limitDir]) await mkdir(dir, { recursive: true });
    const projects = [{ ref: 0, name: "Project", directories: [] }];
    const frame = { groups: [{ ref: 0, tools: ["claude-code"], directory: underDir, titles: ["Short title"], opening: [""] }], projects };
    const justUnder = "u".repeat(SUGGEST_INPUT_BUDGET_CHARS - JSON.stringify(frame).length - 1);
    const long = `  第一行  两个空格\r\n${'😀 "原话"\t'.repeat(SUGGEST_INPUT_BUDGET_CHARS / 6)}最后一行  `;
    const opening = [long, "  second\n\nparagraph  ", "third"];
    async function transcript(id: string, cwd: string, texts: string[], title?: string, timestamp = "2026-11-10T10:00:00Z") {
      await writeFile(path.join(folder, id + ".jsonl"), texts.map(text => JSON.stringify({
        sessionId: id, cwd, title, timestamp, type: "user", message: { role: "user", content: text },
      })).join("\n") + "\n");
    }
    await transcript("over", overDir, opening);
    await transcript("sibling", overDir, ["Older opening"], "Sibling title", "2026-11-09T10:00:00Z");
    await transcript("under", underDir, [justUnder], "Short title");
    // The small first record also lets discovery index this session independently of its much larger second message.
    await transcript("limit", limitDir, ["At the memory limit", "界".repeat(Math.floor(RUN_MATERIAL_BYTES.item / 3) + 1)]);
    type PromptData = { groups: SessionSuggestInput["groups"]; projects: SessionSuggestInput["projects"] | { material_id: string; count: number } };
    const calls: Array<{ input: PromptData; materials: readonly AgentOnDemandTextMaterial[] }> = [];
    const svc = new SessionsService(homeDir, createHostSessionsPorts(homeDir, () => undefined, () => {}, {
      homeRoot: userHome, env: {},
      ports: { projects: { read: async op => op({ projects: [{ project_id: "p1", display_name: projects[0]!.name }], directories: [], bindings: [] }) } },
      textGeneration: () => async (prompt, request) => {
        await request?.beforeDispatch?.();
        const input = parseFencedMaterials<PromptData>(prompt);
        calls.push({ input, materials: request?.text_materials ?? [] });
        const structured = { items: input.groups.map(group => ({ group: group.ref, project: 0, alternatives: [], reason: group.directory!, evidence: [] })) };
        return { structured, value: JSON.stringify(structured), validateResult() {}, configuredModel: "fixture", reportedModels: [], usage: [], attempts: [],
          run_ref: { kind: "run", id: "fixture", revision: 1 }, state: "completed" };
      },
    }));
    try {
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      const rows = (await svc.list({ view: "unfiled" }, PERSON_CALLER)).sessions;
      const byId = new Map(rows.map(row => {
        assert.ok("identity" in row);
        return [row.identity.native_id, row] as const;
      }));
      assert.equal(byId.get("over")!.title, long.trim());
      const session_key = byId.get("over")!.session_key;
      const newest = await svc.historyRead({ session_key }, PERSON_CALLER);
      const history = newest.older_cursor ? await svc.historyRead({ session_key, from: { before: newest.older_cursor } }, PERSON_CALLER) : newest;
      assert.equal(history.entries[0]?.text, long);
      assert.equal(history.entries[0]?.truncated, false);
      const out = await svc.attributionSuggest({ session_keys: rows.map(row => row.session_key) }, PERSON_CALLER);
      for (const [id, directory] of [["over", overDir], ["sibling", overDir], ["under", underDir]] as const) {
        const result = out.suggestions.find(item => item.session_key === byId.get(id)!.session_key)?.suggestion;
        assert.deepEqual([result?.status, result?.reason], ["ready", directory]);
      }
      const failure = out.suggestions.find(item => item.session_key === byId.get("limit")!.session_key)?.suggestion;
      assert.deepEqual([failure?.status, failure?.reason_code], ["failed", "material_too_large"]);
      const stored = (await svc.list({ view: "unfiled" }, PERSON_CALLER)).sessions.find(row => row.session_key === byId.get("limit")!.session_key)!.attribution;
      assert.equal(stored.state === "unfiled" && stored.suggestion?.reason_code, failure?.reason_code);

      assert.deepEqual(calls.flatMap(({ input }) => input.groups.map(group => group.directory)).sort(), [overDir, underDir].sort());
      for (const { input, materials } of calls) {
        assert.ok(JSON.stringify(input).length <= SUGGEST_INPUT_BUDGET_CHARS);
        assert.deepEqual(input.projects, projects);
        assert.equal(Object.hasOwn(input, "text_materials"), false, "deferred bodies stay outside fenced prompt data");
        const byRef = new Map(materials.map(item => [item.material_id, item]));
        for (const group of input.groups) {
          if (group.directory === underDir) {
            assert.deepEqual(group.opening, [justUnder]);
            assert.deepEqual(group.titles, ["Short title"]);
          } else {
            const material = byRef.get(group.opening[0]!);
            assert.equal(material?.delivery, "on-demand");
            assert.equal(material?.text, long);
            assert.deepEqual(group.opening.map(value => byRef.get(value)?.text ?? value), opening);
            assert.deepEqual(group.titles.map(value => byRef.get(value)?.text ?? value), [long.trim(), "Sibling title"]);
            assert.ok(!JSON.stringify(input).includes("最后一行"));
          }
        }
      }

      projects[0]!.name = "项目".repeat(SUGGEST_INPUT_BUDGET_CHARS);
      calls.length = 0;
      const catalogResult = await svc.attributionSuggest({ session_keys: [byId.get("under")!.session_key], retry: true }, PERSON_CALLER);
      assert.equal(catalogResult.suggestions[0]?.suggestion.project?.display_name, projects[0]!.name);
      const catalogCall = calls[0]!;
      assert.ok(!Array.isArray(catalogCall.input.projects));
      const catalogRef = catalogCall.input.projects;
      const catalog = catalogCall.materials.find(item => item.material_id === catalogRef.material_id);
      assert.equal(catalog?.delivery, "on-demand");
      assert.deepEqual(JSON.parse(catalog!.text), projects);
      assert.ok(JSON.stringify(catalogCall.input).length <= SUGGEST_INPUT_BUDGET_CHARS);
    } finally { svc.close(); }
  });
});

test("discovery names the tool when every session uses an unsupported format", () => {
  const first = nextDiscoveryCursor(discoveryCursor(null, 0), 1, 2, 0, 1, "Example CLI");
  assert.ok(first);
  assert.throws(() => nextDiscoveryCursor(discoveryCursor(first, 0), 1, 2, 0, 1, "Example CLI"), {
    code: "sessions.version_unreadable", text_key: "workbench.sessions.error.tool-format-unsupported",
    text_args: { tool: "Example CLI" }, details: { failure_kind: "version_mismatch", retryable: false },
  });
});

test("a source buffer that stops inside a person message cannot supply a partial opening", async () => {
  const records = ["Start here", "This message crosses the read buffer"].map(text => JSON.stringify({ type: "user", message: { role: "user", content: text } }));
  const stream = new Blob([records.join("\n")]).stream();
  const { lines, stopped } = await readJsonlLines(stream, new AbortController().signal, records[0]!.length + 2);
  const parsed = parseMessageJsonlLines(lines, stopped);
  assert.throws(() => paginateAndSearchTranscript(parsed, { opening: true, limit: 2 }), {
    code: "sessions.file_too_large", text_key: "workbench.sessions.file-too-large",
    text_args: { limit: EXTERNAL_SESSION_FILE_MAX_BYTES / (1024 * 1024) }, details: { max_bytes: EXTERNAL_SESSION_FILE_MAX_BYTES },
  });
  assert.deepEqual(paginateAndSearchTranscript(parsed, { opening: true, limit: 1 }).entries.map(entry => entry.text), ["Start here"]);
});

/** A stand-in `codex app-server` that answers `thread/turns/list` with what `turns`, a function of the request, gives. */
async function codexStandIn(homeRoot: string, turns: string) {
  const binary = path.join(homeRoot, "codex.mjs");
  await writeFile(binary, `#!${process.execPath}
import { createInterface } from "node:readline";
import { appendFileSync, readFileSync } from "node:fs";
const turns = ${turns};
appendFileSync("starts", process.pid + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const answer = method === "initialize" ? { result: {} } : turns(params);
  process.stdout.write(JSON.stringify({ id, jsonrpc: "2.0", ...answer }) + "\\n");
}`, { mode: 0o755 });
  return createCodexProtocolsPort({ homeRoot, sourceEnv: {}, productVersion: "0.0.0", resolveBinary: async () => ({ binary, env: {} }) })!;
}

test("a Codex thread is read turn by turn: what the person said stays whole, a thread over one answer's limit is read in parts, and one turn over it is refused", async () => {
  await withTempDir("molis-codex-material-", async homeRoot => {
    const typed = `  😀\r\n${"read the whole opening ".repeat(SUGGEST_INPUT_BUDGET_CHARS)}end  `;
    await writeFile(path.join(homeRoot, "message"), typed);
    const rpc = await codexStandIn(homeRoot, `({ threadId, limit, cursor }) => {
      if (threadId === "old") return { error: { code: -32601, message: "method not found" } };
      const text = readFileSync("message", "utf8"), step = { id: "s", type: "commandExecution", command: "ls", aggregatedOutput: "a", status: "completed" };
      if (threadId === "verbatim") return { result: { data: [{ id: "t1", startedAt: 1797000000, completedAt: 1797000009, items: [{ id: "u", type: "userMessage", clientId: "c-1", content: [{ type: "text", text }] }, step] }], nextCursor: null } };
      // Each turn fits one answer; the three of them together do not.
      const all = threadId === "overflow" ? [text.repeat(4)] : ["third", "second", "first"].map(word => word + text), at = Number(cursor ?? 0), some = all.slice(at, at + limit);
      return { result: { data: some.map((said, index) => ({ id: "t" + (all.length - at - index), startedAt: 1797000000, completedAt: null, items: [{ id: "u", type: "userMessage", content: [{ type: "text", text: said }] }] })), nextCursor: at + limit < all.length ? String(at + limit) : null } };
    }`);
    const signal = new AbortController().signal, read = await rpc.codexThreadRead(homeRoot, "verbatim", signal);
    assert.deepEqual(read.entries.map(entry => [entry.position, entry.text, entry.truncated, entry.step?.name, entry.message_id]), [["t1:u", typed, false, undefined, "c-1"], ["t1:s", "ls\na", false, "Shell", undefined]]);
    assert.equal(read.entries[0]!.at, "2026-12-11T14:40:00.000Z");
    assert.equal(read.activity, "idle");
    const long = await rpc.codexThreadRead(homeRoot, "long", signal);
    assert.deepEqual(long.entries.map(entry => [entry.position, entry.text.slice(0, 5)]), [["t1:u", "first"], ["t2:u", "secon"], ["t3:u", "third"]]);
    assert.equal(long.activity, "unknown", "a turn with no end may be running in another process, or cut off");
    assert.deepEqual((await rpc.codexThreadRead(homeRoot, "long", signal, { position: "t3:u" })).entries.map(entry => entry.position), ["t3:u"], "what came before the entry asked for is not read");
    await assert.rejects(rpc.codexThreadRead(homeRoot, "overflow", signal), { code: "sessions.material_too_large" });
    await assert.rejects(rpc.codexThreadRead(homeRoot, "old", signal), { code: "sessions.version_unreadable" });
  });
});

test("one Codex read asks page after page of one app-server, and takes it away when it is done", async () => {
  await withTempDir("molis-codex-reader-", async homeRoot => {
    const rpc = await codexStandIn(homeRoot, `({ cursor }) => ({ result: { data: [{ id: "t" + (3 - Number(cursor ?? 0)), items: [] }], nextCursor: Number(cursor ?? 0) < 2 ? String(Number(cursor ?? 0) + 1) : null } })`);
    await rpc.codexThreadRead(homeRoot, "a", new AbortController().signal);
    const [pid, ...more] = (await readFile(path.join(homeRoot, "starts"), "utf8")).trim().split("\n").map(Number);
    assert.deepEqual(more, []);
    const gone = () => { try { process.kill(pid!, 0); return false; } catch { return true; } };
    for (const end = Date.now() + 10_000; !gone();) { if (Date.now() > end) throw new Error("the app-server is still there"); await new Promise(resolve => setTimeout(resolve, 20)); }
  });
});

test("C-02 ai-04: attribution suggest redacts secrets in the opening messages, titles, directories, and project names it sends whole", async () => {
  await withTempDir("molis-sessions-redact-before-cut-", async root => {
    const homeDir = path.join(root, "home"), userHome = path.join(root, "user");
    const longDirBase = path.join(root, "w", "a".repeat(80), "b".repeat(80), "c".repeat(80));
    const tokenSuffix = "SecretPayload9876543210ABCDEF";
    const dirToken = ["ghp", tokenSuffix].join("_");
    const titleToken = ["npm", tokenSuffix].join("_");
    const openingToken = ["sk", "live", tokenSuffix].join("_");
    const projectToken = ["hf", tokenSuffix].join("_");
    const longDir = path.join(longDirBase, "d".repeat(Math.max(10, 290 - longDirBase.length)), dirToken);
    for (const dir of [homeDir, userHome, longDir]) await mkdir(dir, { recursive: true });

    // Place one secret straddling the 200-char title cut and another straddling the 300-char opening cut.
    const openingText = `${"x".repeat(190)} ${titleToken} ${"y".repeat(60)} ${openingToken} trailing words`;
    await writeClaudeSession(userHome, "boundary", "cut-1", longDir, openingText, "2026-11-10T10:00:00Z");

    // Place a secret token straddling the 120-character project display_name truncation boundary (chars ~110..145).
    const longProjectName = `${"p".repeat(110)} ${projectToken} tail`;
    const snapshot: SessionProjectSnapshot = {
      projects: [{ project_id: "p-cut", display_name: longProjectName }],
      directories: [],
      bindings: [],
    };
    let capturedTitle = "";
    let capturedOpening = "";
    let capturedDirectory = "";
    let capturedProjectName = "";
    const suggester: SessionAttributionSuggester = {
      suggest: async input => {
        capturedTitle = input.groups[0]?.titles[0] ?? "";
        capturedOpening = input.groups[0]?.opening[0] ?? "";
        capturedDirectory = input.groups[0]?.directory ?? "";
        capturedProjectName = input.projects[0]?.name ?? "";
        return { items: [{ group: 0, project: 0, alternatives: [], reason: "matched", evidence: [] }] };
      },
    };
    const svc = new SessionsService(homeDir, createHostSessionsPorts(homeDir, () => undefined, () => {}, {
      homeRoot: userHome,
      ports: { projects: { read: async op => op(snapshot) }, suggester: () => suggester },
    }));
    try {
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      const key = (await svc.list({ view: "unfiled" }, PERSON_CALLER)).sessions[0]!.session_key;
      await svc.attributionSuggest({ session_keys: [key] }, PERSON_CALLER);

      assert.equal(capturedTitle.includes("npm_"), false, "truncated title must not leak npm_ prefix");
      assert.equal(capturedTitle.includes("SecretPayload"), false, "truncated title must not leak token payload");
      assert.ok(capturedTitle.includes("[REDACTED"), "title keeps redaction marker");

      assert.equal(capturedOpening.includes("sk_live_"), false, "truncated opening message must not leak sk_live_ prefix");
      assert.equal(capturedOpening.includes("SecretPayload"), false, "truncated opening message must not leak token payload");
      assert.ok(capturedOpening.includes("[REDACTED"), "opening message keeps redaction marker");

      assert.equal(capturedDirectory.includes("ghp_"), false, "truncated directory must not leak ghp_ prefix");
      assert.equal(capturedDirectory.includes("SecretPayload"), false, "truncated directory must not leak token payload");

      assert.equal(capturedProjectName.includes("hf_"), false, "truncated project name must not leak hf_ prefix");
      assert.equal(capturedProjectName.includes("SecretPayload"), false, "truncated project name must not leak token payload");
    } finally {
      svc.close();
    }
  });
});

test("session pages keep a stable sorting key across ties, filters and changes between requests", async () => {
  await withTempDir("molis-session-pages-", async root => {
    const home = path.join(root, "home"), user = path.join(root, "user");
    await mkdir(home); await mkdir(user);
    const day = "2026-11-01T00:00:00Z";
    await writeClaudeSession(user, "fixture", "seed", null, "seed", day);
    const svc = new SessionsService(home, buildTestPorts(home, user, {
      snapshot: { projects: [], directories: [], bindings: [] }, nowIso: day, searchEvents: 0,
    }));
    try {
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      const db = new DatabaseSync(homeSqlitePath(home, "home"));
      try {
        const seed = db.prepare("SELECT location_key FROM external_sessions WHERE native_id = 'seed'").get()!;
        db.prepare("DELETE FROM external_sessions").run();
        const insert = db.prepare(`INSERT INTO external_sessions (session_key, native_id, entry_id, location_key, title, seen_via, last_activity_at)
          VALUES (?, ?, 'claude-code', ?, ?, ?, ?)`);
        const add = (key: string, title: string, at = day, alias = true) =>
          insert.run(key, key, seed.location_key!, title, JSON.stringify(alias ? ["codex"] : []), at);
        add("a", "Élan"); add("b", "other"); add("c", "ÉLAN"); add("d", "élan", day, false); add("e", "Élan", "2026-10-31T00:00:00Z");
        const keys = (page: Awaited<ReturnType<typeof svc.list>>) => page.sessions.map(row => row.session_key);
        for (const [filters, expected] of [
          [{}, ["a", "b", "c", "d", "e"]],
          [{ query: "éLaN", entry_ids: ["codex"] }, ["a", "c", "e"]],
        ] as const) {
          const selection = { view: "all" as const, ...("query" in filters ? { query: filters.query } : {}), ...("entry_ids" in filters ? { entry_ids: [...filters.entry_ids] } : {}) };
          const whole = await svc.list(selection, PERSON_CALLER);
          assert.deepEqual(keys(whole), expected);
          const collected: string[] = [];
          let cursor: string | null = null;
          do {
            const page = await svc.list({ ...selection, limit: 2, cursor }, PERSON_CALLER);
            assert.ok(page.sessions.length > 0 && collected.length < expected.length);
            assert.equal(page.unfiled_count, 5);
            assert.equal(page.sources.find(source => source.entry_id === "claude-code")?.session_count, 5);
            collected.push(...keys(page));
            cursor = page.next_cursor;
          } while (cursor);
          assert.deepEqual(collected, keys(whole));
        }
        const first = await svc.list({ view: "all", limit: 2 }, PERSON_CALLER);
        assert.deepEqual(keys(first), ["a", "b"]);
        db.prepare("DELETE FROM external_sessions WHERE session_key IN ('b','d')").run();
        add("newest", "new", "2026-11-02T00:00:00Z"); add("bb", "later at same timestamp");
        const second = await svc.list({ view: "all", limit: 2, cursor: first.next_cursor }, PERSON_CALLER);
        assert.deepEqual(keys(second), ["bb", "c"]);
        const last = await svc.list({ view: "all", limit: 2, cursor: second.next_cursor }, PERSON_CALLER);
        assert.deepEqual(keys(last), ["e"]);
        assert.equal(last.next_cursor, null);
      } finally { db.close(); }
    } finally { await svc.close(); }
  });
});

test("PR-10 / P0-20: scopeSet, projectAiReadSet, and attributionSet stop writing after abort/revoke during projects.read, and rethrowAdapterError skips write on abort", async () => {
  const { rethrowAdapterError } = await import("../horizontal/sessions/dist/runtime-view.js");
  await withTempDir("molis-sessions-pr10-", async root => {
    const homeDir = path.join(root, "home"), userHome = path.join(root, "user"), wsDir = path.join(root, "ws");
    await mkdir(homeDir, { recursive: true }); await mkdir(userHome, { recursive: true }); await mkdir(wsDir, { recursive: true });
    await writeClaudeSession(userHome, "p1", "pr10-sess", wsDir, "Session PR10", "2026-11-10T10:00:00.000Z");
    const state: { snapshot: SessionProjectSnapshot; searchEvents: number } = {
      searchEvents: 0,
      snapshot: {
        projects: [{ project_id: "p1", display_name: "Project 1" }],
        directories: [{ workspace_id: "w1", canonical_path: wsDir, realpath_verified: true, display_name: "ws", project_ids: ["p1"], person_project_ids: ["p1"], created_at: "2026-11-10T10:00:00.000Z", updated_at: "2026-11-10T10:00:00.000Z" }],
        bindings: [],
      },
    };
    const base = buildTestPorts(homeDir, userHome, state);
    let delayRead: (() => Promise<void>) | undefined;
    const svc = new SessionsService(homeDir, {
      ...base,
      projects: { read: async op => { if (delayRead) { const wait = delayRead; delayRead = undefined; await wait(); } return base.projects.read(op); } },
    });
    try {
      const pauseFor = async (run: (caller: ActionCallContext) => Promise<unknown>, projectId: string | null = null) => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        delayRead = async () => { entered.resolve(); await release.promise; };
        const abort = new AbortController();
        let allowed = true;
        const caller: ActionCallContext = {
          ...PERSON_CALLER, project_id: projectId, signal: abort.signal,
          assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "common.error.forbidden" }); },
        };
        const pending = run(caller);
        await entered.promise;
        allowed = false;
        abort.abort();
        release.resolve();
        await assert.rejects(pending, (error: unknown) =>
          (error instanceof Error && error.name === "AbortError") || (error instanceof ActionError && error.code === "actions.forbidden"));
      };

      // 1. scopeSet aborted during projects.read leaves zero allowed scopes.
      await pauseFor(caller => svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, caller));
      const scopeAfter = await svc.scopeRead({}, PERSON_CALLER);
      assert.equal(scopeAfter.sources.every(s => !s.allowed), true, "aborted scopeSet must write zero allowed scopes");

      // Seed valid scope & session for projectAiReadSet & attributionSet checks.
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      const sessionKey = (await svc.list({ view: "all" }, PERSON_CALLER)).sessions[0]!.session_key;

      // 2. projectAiReadSet aborted during projects.read leaves allowed unchanged (false).
      await pauseFor(caller => svc.projectAiReadSet({ allowed: true }, caller), "p1");
      const aiReadAfter = (await svc.scopeRead({}, personInProject("p1"))).project_ai_reads.find(row => row.project.project_id === "p1");
      assert.equal(aiReadAfter?.allowed ?? false, false, "aborted projectAiReadSet must not grant AI read");

      // 3. attributionSet aborted during projects.read leaves attribution_revision unchanged (0).
      await pauseFor(caller => svc.attributionSet({ session_key: sessionKey, decision: { kind: "project", project_id: "p1" } }, caller));
      const rowAfter = (await svc.list({ view: "all" }, PERSON_CALLER)).sessions.find(r => r.session_key === sessionKey)!;
      assert.equal("attribution_revision" in rowAfter ? rowAfter.attribution_revision : 0, 0, "aborted attributionSet must write zero attribution changes");

      // 4. rethrowAdapterError with aborted signal skips store.upsertSource.
      let upserts = 0;
      const aborted = new AbortController();
      aborted.abort();
      const authErr = new ActionError("sessions.login_expired", "expired", { text_key: "common.error.unauthorized" });
      assert.throws(
        () => rethrowAdapterError(authErr, "claude-code", "loc", { getSource: () => null, upsertSource: () => { upserts += 1; } } as never, base, aborted.signal),
        (error: unknown) => error === authErr,
      );
      assert.equal(upserts, 0, "aborted rethrowAdapterError must not upsert source");
    } finally {
      svc.close();
    }
  });
});

test("SRB-14: two dots in a folder name are not a parent path segment", async () => {
  await withTempDir("molis-sessions-folders-", async root => {
    const home = path.join(root, "home"), user = path.join(root, "user"), linked = path.join(root, "linked");
    const inside = path.join(linked, "..notes"), outside = path.join(root, "..notes");
    for (const dir of [home, user, inside, outside]) await mkdir(dir, { recursive: true });
    const now = "2026-11-10T10:00:00.000Z";
    await writeClaudeSession(user, "fixture", "inside", inside, "Linked folder", now);
    await writeClaudeSession(user, "fixture", "outside", outside, "Unrelated folder", now);
    const svc = new SessionsService(home, buildTestPorts(home, user, { searchEvents: 0, snapshot: {
      projects: [{ project_id: "p", display_name: "Project" }], bindings: [],
      directories: [{ workspace_id: "ws", canonical_path: linked, realpath_verified: true, display_name: "linked",
        project_ids: ["p"], person_project_ids: ["p"], created_at: now, updated_at: now }],
    } }));
    try {
      await svc.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }] }, PERSON_CALLER);
      await svc.waitForDiscoveryIdle();
      for (const view of ["all", "project"] as const) {
        const listed = await svc.list({ view }, personInProject("p"));
        assert.deepEqual(listed.sessions.map(row => row.title), ["Linked folder"]);
      }
    } finally { await svc.close(); }
  });
});
