import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { ProjectDirectories, ProjectDirectoryPage } from "@molis-ai/molis-work-contracts/modules/projects";
import { EXTERNAL_TOOLS } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type {
  ExternalSessionHistoryOutput,
  ExternalSessionListOutput,
  ExternalSessionProjectAiRead,
  ExternalSessionScopeView,
  ExternalSessionAttributionSuggestOutput,
} from "@molis-ai/molis-work-contracts/services/sessions";
import type { SessionToolMetaEntry } from "../apps/local-host/dist/sessions-actions.js";
import { evaluateSessionsListReadiness, type SessionsListReadiness } from "@molis-ai/molis-work-service-sessions";
import { openTestHome } from "./fixtures/test-home.js";

type ScopeHttpView = ExternalSessionScopeView & { readonly tool_meta: readonly SessionToolMetaEntry[] };
type DirectoriesHttpView = ProjectDirectories & { readonly page: ProjectDirectoryPage & { readonly tool_brought_ids?: readonly string[] } };

test("QEA-29: real HTTP scope withdrawal during Host model preparation refuses dispatch, persists nothing and recovers", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sessions-dispatch-scope-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userHome = path.join(root, "user"), source = path.join(userHome, ".claude", "projects", "fixture");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "withdrawn.jsonl"), `${JSON.stringify({ sessionId: "withdrawn", timestamp: "2026-11-10T10:00:00Z",
    message: { role: "user", content: "Do not dispatch this after withdrawal" } })}\n`);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.signal.addEventListener("abort", () => release.resolve(), { once: true });
  let dispatched = 0;
  const home = await openTestHome(t, { host: { sessions: { homeRoot: userHome, env: {}, textGeneration: () => async (_prompt, request) => {
    entered.resolve(); await release.promise;
    assert.ok(request?.beforeDispatch, "the production suggester carries the owner fence to the dispatch boundary");
    await request.beforeDispatch();
    dispatched++;
    return { value: "{}", structured: { items: [{ group: 0, project: 0, alternatives: [], reason: "Fixture match", evidence: [] }] },
      run_ref: { kind: "run", id: "fixture", revision: 1 } as never, state: "completed", configuredModel: "fixture", reportedModels: [], usage: [], attempts: [], validateResult() {} };
  } } } });
  await home.createProject("Suggestion candidate");
  try {
    await home.web.post<ScopeHttpView>("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] });
    await home.host.sessions!.service.waitForDiscoveryIdle();
    const key = (await home.web.get<ExternalSessionListOutput>("/api/sessions/list?view=unfiled")).sessions[0]!.session_key;
    const pending = home.web.post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", { session_keys: [key] });
    const outcome = pending.then(value => ({ value, error: null }), error => ({ value: null, error }));
    await Promise.race([entered.promise, outcome.then(() => { throw new Error("Host preparation was not reached"); })]);
    await home.web.post<ScopeHttpView>("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed: false, directories: { mode: "all" } }] });
    release.resolve();
    const result = await outcome;
    assert.equal(dispatched, 0, "withdrawal wins before the model transport sends");
    assert.equal(result.error?.code, "sessions.scope_changed");
    await home.web.post("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] });
    await home.host.sessions!.service.waitForDiscoveryIdle();
    const restored = (await home.web.get<ExternalSessionListOutput>("/api/sessions/list?view=unfiled")).sessions[0]!;
    assert.equal(restored.attribution.state, "unfiled");
    if (restored.attribution.state === "unfiled") assert.equal(restored.attribution.suggestion, null);
    const recovered = await home.web.post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", { session_keys: [key] });
    assert.equal(recovered.suggestions[0]?.suggestion.status, "ready");
    assert.equal(dispatched, 1);
  } finally { release.resolve(); }
});

test("Sessions keeps a suggestion while its material is unchanged, whatever the prompt says now; asking again uses the prompt in force", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sessions-effective-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, ".claude", "projects", "fixture");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "original.jsonl"), JSON.stringify({ sessionId: "original", timestamp: "2026-11-10T10:00:00Z",
    message: { role: "user", content: "Review the milestone" } }) + "\n");
  const requests: string[] = [];
  const home = await openTestHome(t, { host: { sessions: { homeRoot: root, env: {}, textGeneration: () => async (_data, request) => {
    assert.ok(request?.beforeDispatch);
    await request.beforeDispatch();
    requests.push(JSON.stringify(request.system));
    return { value: "{}", structured: { items: [{ group: 0, project: 0, alternatives: [], reason: `Match ${requests.length}`, evidence: [] }] },
      run_ref: { kind: "run", id: `fixture-${requests.length}`, revision: 1 } as never, state: "completed", configuredModel: "fixture",
      reportedModels: [], usage: [], attempts: [], validateResult() {} };
  } } } });
  await home.createProject("Milestones");
  await home.web.post("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] });
  await home.host.sessions!.service.waitForDiscoveryIdle();
  const key = (await home.web.get<ExternalSessionListOutput>("/api/sessions/list?view=unfiled")).sessions[0]!.session_key;
  const register = homePrompts(home.home), editor = allowedEditor("web-user");
  const id = "system:sessions/sessions.attribution.suggest", rewrite = "プロジェクト名で判断して。";
  const check = async (count: number, retry = false) => {
    const result = await home.web.post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", { session_keys: [key], ...(retry ? { retry } : {}) });
    assert.equal(result.suggestions[0]?.suggestion.reason, `Match ${count}`);
    assert.equal(requests.length, count);
    assert.equal(register.uses(id).length, count, "a cache hit records no use");
  };
  await check(1); await check(1);
  register.save(id, rewrite, editor);
  await check(1); await check(2, true); await check(2);
  assert.ok(requests[1]!.includes(rewrite));
  register.reset(id, editor);
  await check(2); await check(3, true); await check(3);
  assert.equal(requests[2], requests[0]);
});

test("decision 70: a suggestion that came back out of shape, cut off or in prose is kept whole as its reason; nothing is dug out of the text (decision Q7)", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "sessions-kept-suggestion-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userHome = path.join(root, "user"), source = path.join(userHome, ".claude", "projects", "fixture");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "kept.jsonl"), `${JSON.stringify({ sessionId: "kept", timestamp: "2026-11-10T10:00:00Z",
    message: { role: "user", content: "Tidy the parser" } })}\n`);
  let reply = "", sizing: unknown;
  // Prologue keeps an answer whose structure does not check out (`kept: "structure_invalid"`, no `structured`): the text is all there is.
  const home = await openTestHome(t, { host: { sessions: { homeRoot: userHome, env: {}, textGeneration: () => async (_prompt, request) => {
    await request?.beforeDispatch?.();
    sizing = [(request as { timeoutMs?: unknown } | undefined)?.timeoutMs, request?.maxOutputTokens];
    return { value: reply, kept: "structure_invalid", run_ref: { kind: "run", id: "fixture", revision: 1 } as never, state: "completed",
      configuredModel: "fixture", reportedModels: [], usage: [], attempts: [], validateResult() {} };
  } } } });
  await home.createProject("Kept candidate");
  await home.web.post<ScopeHttpView>("/api/sessions/scope", { sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] });
  await home.host.sessions!.service.waitForDiscoveryIdle();
  const key = (await home.web.get<ExternalSessionListOutput>("/api/sessions/list?view=unfiled")).sessions[0]!.session_key;

  reply = '{"items":[{"group":0,"project":0,"alternatives":[],"reason":"Parser work belongs here","evidence":[{"kind":"title","text":"Tidy the par';
  const cut = (await home.web.post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", { session_keys: [key] })).suggestions[0]?.suggestion;
  assert.deepEqual([cut?.status, cut?.project ?? null, cut?.reason, cut?.evidence], ["no_match", null, reply, []],
    "an answer cut off by its output tokens is not closed up from its text: it chooses nothing, and the person reads it whole");
  assert.deepEqual(sizing, [undefined, "model-window"], "no clock of the suggestion's own and no output number of ours (D-30)");

  reply = "This reads like the parser work in Kept candidate.";
  const prose = (await home.web.post<ExternalSessionAttributionSuggestOutput>("/api/sessions/suggest", { session_keys: [key], retry: true })).suggestions[0]?.suggestion;
  assert.deepEqual([prose?.status, prose?.project, prose?.reason], ["no_match", null, "This reads like the parser work in Kept candidate."],
    "an answer in prose chooses nothing for the person, and its words are kept for them to read");
});

// SRB-01..SRB-16: Workbench HTTP surface for `system.sessions`, readiness projection, 50-row tool_meta grouping,
// cross-project AI read permits, and Project Settings tool-brought directory distinction & promotion.

test("SRB-01 SRB-07 SRB-12: /api/sessions/scope projects 50-tool groups, readiness transitions empty_scope -> ready, and list/history/attribution/discovery work end-to-end", { timeout: 60_000 }, async (t) => {
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), "swb-http-"));
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const root = await realpath(rawRoot);
  const userHome = path.join(root, "user");
  const projDir = path.join(root, "alpha-repo");
  const unfiledDir = path.join(root, "scratch-repo");
  const claudeDir = path.join(userHome, ".claude", "projects", "p1");
  for (const d of [userHome, projDir, unfiledDir, claudeDir]) await mkdir(d, { recursive: true });

  await writeFile(
    path.join(claudeDir, "sess-alpha.jsonl"),
    [
      JSON.stringify({ sessionId: "sess-alpha", cwd: projDir, timestamp: "2026-11-12T10:00:00Z", message: { role: "user", content: "Fix dark theme contrast" } }),
      JSON.stringify({ sessionId: "sess-alpha", cwd: projDir, timestamp: "2026-11-12T10:01:00Z", message: { role: "assistant", content: "Updated contrast token" } }),
    ].join("\n") + "\n",
  );
  await writeFile(
    path.join(claudeDir, "sess-unfiled.jsonl"),
    `${JSON.stringify({ sessionId: "sess-unfiled", cwd: unfiledDir, timestamp: "2026-11-12T11:00:00Z", message: { role: "user", content: "Explore parser spike" } })}\n`,
  );

  const home = await openTestHome(t, { host: { sessions: { homeRoot: userHome, env: {} } } });
  const alpha = await home.createProject("Alpha");
  const beta = await home.createProject("Beta");

  const initDirs = await home.web.get<DirectoriesHttpView>(`/projects/${alpha.project_id}/api/project-settings/directories`);
  await home.web.post(`/projects/${alpha.project_id}/api/project-settings/directories`, {
    change: "add",
    input: { workspace_path: projDir, expected_revision: initDirs.revision },
  });

  const readiness = async (): Promise<SessionsListReadiness> =>
    evaluateSessionsListReadiness(await home.web.get<ScopeHttpView>(`/projects/${alpha.project_id}/api/sessions/scope?counts=0`));

  // 1. Initial readiness is `open_scope`, and every registered tool is sorted into exactly one group by its own facts: connected when
  // Molis reads it, export-only when the tool can only hand its sessions over by a command, unsupported otherwise.
  const ready0 = await readiness();
  assert.deepEqual(ready0, { ready: false, has_allowed_source: false, project_ai_read_allowed: false, next_step: "open_scope" });

  const scope0 = await home.web.get<ScopeHttpView>("/api/sessions/scope");
  assert.deepEqual(scope0.tool_meta.map((m) => m.id), EXTERNAL_TOOLS.map((tool) => tool.id), "each registered tool once, in register order");
  const adapterOf = new Map(scope0.sources.map((source) => [source.entry_id, source.adapter]));
  for (const meta of scope0.tool_meta) {
    const exportsByCommand = EXTERNAL_TOOLS.find((tool) => tool.id === meta.id)!.sessions.export.via === "command";
    const group = adapterOf.get(meta.id as never) === "available" ? "connected" : exportsByCommand ? "export_only" : "unsupported";
    assert.equal(meta.group, group, meta.id);
    assert.deepEqual(meta.session_feature, EXTERNAL_TOOLS.find(tool => tool.id === meta.id)?.session_feature, meta.id);
    assert.equal(meta.export_command !== null, exportsByCommand, `${meta.id}: an export command exactly when the tool exports by command`);
    assert.equal(meta.does !== null, group === "connected", `${meta.id}: only a connected tool says what is done with its sessions`);
    if (group === "unsupported") assert.ok(meta.gap, `${meta.id}: one that cannot be read says why`);
    assert.equal(meta.tried, EXTERNAL_TOOLS.find(tool => tool.id === meta.id)?.tried?.versions.join(" · ") ?? null, `${meta.id}: tried only where the register names a version`);
  }
  for (const group of ["connected", "export_only", "unsupported"]) assert.ok(scope0.tool_meta.some((m) => m.group === group), `${group} is not empty`);
  const does = (kind: string) => scope0.tool_meta.filter((m) => m.does === kind).map((m) => m.id);
  assert.deepEqual(does("work"), ["codex", "claude-code"], "work goes only to a tool with a driver that sends and stops");
  assert.deepEqual(does("list"), ["droid"], "one whose sessions cannot be read says so");
  assert.equal(scope0.tool_meta.find((m) => m.id === "droid")?.can_tool_search, true);

  // 2. Enable `claude-code` across `all` directories via POST /api/sessions/scope -> readiness moves to `open_project_ai_read`, then `ready` once permitted.
  const scope1 = await home.web.post<ScopeHttpView>("/api/sessions/scope", {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }],
  });
  assert.ok(scope1.scope_revision > scope0.scope_revision);
  await home.host.sessions!.service.waitForDiscoveryIdle();

  const ready1 = await readiness();
  assert.deepEqual(ready1, { ready: false, has_allowed_source: true, project_ai_read_allowed: false, next_step: "open_project_ai_read" });

  await home.web.post<ExternalSessionProjectAiRead>(
    `/projects/${alpha.project_id}/api/sessions/project-ai-read`,
    { allowed: true },
  );
  const ready2 = await readiness();
  assert.deepEqual(ready2, { ready: true, has_allowed_source: true, project_ai_read_allowed: true, next_step: null });

  // 3. Project list shows `sess-alpha` (`auto`), unfiled list shows `sess-unfiled` (`unfiled`).
  const projList = await home.web.get<ExternalSessionListOutput>(`/projects/${alpha.project_id}/api/sessions/list?view=project`);
  assert.equal(projList.sessions.length, 1);
  assert.equal(projList.sessions[0]!.attribution.state, "auto");
  assert.equal(projList.sessions[0]!.return_target?.kind, "command");
  assert.equal(projList.unfiled_count, 1);

  const unfiledList = await home.web.get<ExternalSessionListOutput>("/api/sessions/list?view=unfiled");
  assert.equal(unfiledList.sessions.length, 1);
  const unfiledRow = unfiledList.sessions[0]!;
  assert.equal(unfiledRow.attribution.state, "unfiled");

  // 4. Read history + in-session search highlight (`query=contrast`).
  const alphaKey = projList.sessions[0]!.session_key;
  const hist = await home.web.get<ExternalSessionHistoryOutput>(
    `/projects/${alpha.project_id}/api/sessions/history?session_key=${encodeURIComponent(alphaKey)}&query=contrast`,
  );
  assert.equal(hist.read_state, "complete");
  assert.deepEqual(hist.session, projList.sessions[0], "QEA-30: history returns the authorized person metadata without listing pages");
  assert.equal(hist.entries.length, 2);
  assert.equal(hist.matches.length, 2);

  // 5. File unfiled session to Beta via POST /api/sessions/attribution, then verify Beta project view.
  const filed = await home.web.post<{ attribution_revision: number }>("/api/sessions/attribution", {
    session_key: unfiledRow.session_key,
    decision: { kind: "project", project_id: beta.project_id },
  });
  assert.equal(filed.attribution_revision, 1);
  const betaList = await home.web.get<ExternalSessionListOutput>(`/projects/${beta.project_id}/api/sessions/list?view=project`);
  assert.equal(betaList.sessions.length, 1);
  assert.equal(betaList.sessions[0]!.attribution.state, "manual");

  // 6. Cross-project AI read toggle succeeds without single-user CAS blocking (Decision 70 / P1-05).
  const toggledOn = await home.web.post<ExternalSessionProjectAiRead>(
    `/projects/${beta.project_id}/api/sessions/project-ai-read`,
    { allowed: true },
  );
  assert.equal(toggledOn.allowed, true);
  const toggledOff = await home.web.post<ExternalSessionProjectAiRead>(
    `/projects/${beta.project_id}/api/sessions/project-ai-read`,
    { allowed: false },
  );
  assert.equal(toggledOff.allowed, false);
  const toggledBackOn = await home.web.post<ExternalSessionProjectAiRead>(
    `/projects/${beta.project_id}/api/sessions/project-ai-read`,
    { allowed: true },
  );
  assert.equal(toggledBackOn.allowed, true);

  // 7. Manual discovery rerun and unsupported tool-search refusal (400/422 -> structured error).
  const disc = await home.web.post<{ queued: string[] }>("/api/sessions/discovery", { entry_id: "claude-code" });
  assert.deepEqual(disc.queued, ["claude-code"]);
  await assert.rejects(
    () => home.web.post("/api/sessions/tool-search", { entry_id: "claude-code", location_key: "local:default", query: "contrast" }),
    (err: { status?: number }) => (err.status ?? 0) >= 400,
  );
});

test("SRB-14 S-sessions-person-decides: Project Settings distinguishes tool-brought directories and promotes them on person confirmation", { timeout: 60_000 }, async (t) => {
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), "swb-dirs-"));
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const root = await realpath(rawRoot);
  const userHome = path.join(root, "user");
  const toolDir = path.join(root, "tool-brought-repo");
  const claudeDir = path.join(userHome, ".claude", "projects", "p1");
  for (const d of [userHome, toolDir, claudeDir]) await mkdir(d, { recursive: true });

  await writeFile(
    path.join(claudeDir, "sess-tool.jsonl"),
    `${JSON.stringify({ sessionId: "sess-tool", cwd: toolDir, timestamp: "2026-11-12T12:00:00Z", message: { role: "user", content: "Tool bound session" } })}\n`,
  );

  const home = await openTestHome(t, { host: { sessions: { homeRoot: userHome, env: {} } } });
  const proj = await home.createProject("ToolDirProj");

  // Tool brings `toolDir` into `proj` via `bindRuntimeContext` (non-person `actor_id`).
  await home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home.home }, (catalog) =>
    catalog.commit(() =>
      catalog.bindRuntimeContext({
        context: {
          runtime_id: "claude-code",
          stable_work_context_id: "other-context",
          host_declares_stable: true,
          workspace: { canonical_path: toolDir, realpath_verified: true },
        },
        project_id: proj.project_id,
        actor_id: "runtime:claude-code",
      }),
    ),
  );

  const before = await home.web.get<DirectoriesHttpView>(`/projects/${proj.project_id}/api/project-settings/directories`);
  const toolEntry = before.directories.find((d) => d.canonical_path === toolDir);
  assert.ok(toolEntry, "tool-brought directory appears in project directories");
  assert.deepEqual(before.page.tool_brought_ids, [toolEntry.workspace_id]);

  // Enable claude-code in `linked_projects` mode: tool-brought directory is NOT person-linked yet!
  await home.web.post<ScopeHttpView>("/api/sessions/scope", {
    sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "linked_projects" } }],
  });
  await home.host.sessions!.service.waitForDiscoveryIdle();
  const listBefore = await home.web.get<ExternalSessionListOutput>(`/projects/${proj.project_id}/api/sessions/list?view=project`);
  assert.equal(listBefore.sessions.length, 0, "tool-brought folder does not enter linked_projects scope before person confirms");

  // Person clicks `确认连入` (`add`) in Project Settings -> `tool_brought_ids` clears and folder becomes person-linked!
  const after = await home.web.post<DirectoriesHttpView>(`/projects/${proj.project_id}/api/project-settings/directories`, {
    change: "add",
    input: { workspace_path: toolDir, expected_revision: before.revision },
  });
  assert.equal(after.page.tool_brought_ids, undefined);

  await home.web.post("/api/sessions/discovery", { entry_id: "claude-code" });
  await home.host.sessions!.service.waitForDiscoveryIdle();
  const listAfter = await home.web.get<ExternalSessionListOutput>(`/projects/${proj.project_id}/api/sessions/list?view=project`);
  assert.equal(listAfter.sessions.length, 1);
  assert.equal(listAfter.sessions[0]!.attribution.state, "auto");
});

test("sessions-http localizes external tool names across zh, en, and ja over real HTTP without falling back to Chinese in ja", { timeout: 60_000 }, async (t) => {
  const rawRoot = await mkdtemp(path.join(os.tmpdir(), "swb-locale-"));
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const root = await realpath(rawRoot);
  const userHome = path.join(root, "user");
  const qoderDir = path.join(userHome, ".qoder-cn", "projects", "p1");
  await mkdir(qoderDir, { recursive: true });
  await writeFile(
    path.join(qoderDir, "sess-qoder.jsonl"),
    `${JSON.stringify({ sessionId: "sess-qoder", cwd: root, timestamp: "2026-11-12T10:00:00Z", message: { role: "user", content: "Check localization" } })}\n`,
  );

  const home = await openTestHome(t, { host: { sessions: { homeRoot: userHome, env: {} } } });
  await home.web.post<ScopeHttpView>("/api/sessions/scope", {
    sources: [{ entry_id: "qoder-cn", allowed: true, directories: { mode: "all" } }],
  });
  await home.host.sessions!.service.waitForDiscoveryIdle();

  const readJson = async <T>(urlPath: string, locale: "zh" | "en" | "ja"): Promise<T> => {
    const res = await fetch(`${home.origin}${urlPath}`, { headers: { cookie: `molis_work_locale=${locale}` } });
    assert.equal(res.status, 200, `${locale} ${urlPath}`);
    return await res.json() as T;
  };

  for (const [locale, expectedDesktop, expectedQoder] of [
    ["zh", "Codex 桌面", "Qoder CLI（国内）"],
    ["en", "Codex Desktop", "Qoder CLI (CN)"],
    ["ja", "Codex Desktop", "Qoder CLI (CN)"],
  ] as const) {
    const scope = await readJson<ScopeHttpView>("/api/sessions/scope", locale);
    assert.equal(scope.tool_meta.find((m) => m.id === "codex-desktop")?.display_name, expectedDesktop, `scope tool_meta codex-desktop (${locale})`);
    assert.equal(scope.tool_meta.find((m) => m.id === "qoder-cn")?.display_name, expectedQoder, `scope tool_meta qoder-cn (${locale})`);
    assert.equal(scope.sources.find((s) => s.entry_id === "qoder-cn")?.display_name, expectedQoder, `scope sources qoder-cn (${locale})`);
    const listed = await readJson<ExternalSessionListOutput>("/api/sessions/list?view=unfiled", locale);
    assert.equal(listed.sources.find((s) => s.entry_id === "qoder-cn")?.display_name, expectedQoder, `list sources qoder-cn (${locale})`);
    assert.equal(listed.sessions[0]?.tool.display_name, expectedQoder, `list session row qoder-cn (${locale})`);
    if (locale !== "zh") {
      for (const entry of scope.tool_meta) {
        assert.doesNotMatch(entry.display_name, /\p{Script=Han}/u, `${locale} tool_meta ${entry.id}: ${entry.display_name}`);
      }
      for (const source of scope.sources) {
        assert.doesNotMatch(source.display_name, /\p{Script=Han}/u, `${locale} source ${source.entry_id}: ${source.display_name}`);
      }
    }
  }
});
