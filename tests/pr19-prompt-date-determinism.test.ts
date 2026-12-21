import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatLocalDate, parseLocalDayBoundary } from "@molis-ai/molis-work-contracts/platform/local-date";
import { createAccountAuthentication } from "@molis-ai/molis-work-service-account";
import { assertAuthentication, newAuthentication } from "../horizontal/account/dist/authentication-protocol.js";
import { createWorkGraphs } from "@molis-ai/molis-work-service-agent-host/testing";
import { createPluginConnectorSourceClient } from "../packages/plugin-runtime/dist/source-pull-connector.js";
import { runInPluginJob } from "../packages/plugin-runtime/dist/action-scope.js";
import { normalizeMetricsWindow } from "../horizontal/evaluation/dist/store.js";
import { parseQueryTimestamp } from "../horizontal/observation/dist/queries.js";
import { describeBrowserAction, describeDesktopAction } from "../horizontal/agent-host/dist/adapters/prologue-surface-review-words.js";
import { roundInstructions } from "../horizontal/agent-host/dist/adapters/prologue-run-instructions.js";
import { projectGuidancePrompt } from "../horizontal/prompts/dist/project-guidance.js";
import { quotedFrom } from "../horizontal/memory/dist/spoken.js";
import { formationPending } from "../horizontal/memory/dist/formation.js";
import { pathPattern } from "../horizontal/knowledge/dist/glob.js";
import { characterNativeExecution } from "../apps/local-host/dist/character-native-execution.js";
import { readerOutcome } from "../apps/local-host/dist/memory/memory-upkeep.js";
import { addFollowUpInput, addRuleInput, roleInput } from "../apps/local-host/dist/assistant/assistant-action-schema.js";
import { ASSISTANT_FOLLOW_UP_ACTIONS, ASSISTANT_RULE_ACTIONS } from "../apps/local-host/dist/assistant/assistant-rule-actions.js";
import { assistantSettingActions } from "../apps/local-host/dist/assistant/assistant-settings-actions.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

test("P1-25: surface review localizes IRREVERSIBLE warnings and accepts negative drag/hover coordinates", async () => {
  const browser = await describeBrowserAction(
    { describeNode: async () => "Submit" },
    "pointer",
    "click node n1 (1×left); the point is read from the tree at injection. IRREVERSIBLE (delete): this cannot be undone",
  );
  assert.equal(browser.reviewable, true);
  assert.doesNotMatch(JSON.stringify(browser.words), /IRREVERSIBLE/u);
  assert.match(JSON.stringify(browser.words), /workbench\.assistant-review\.surface\.irreversible-warning-reason/u);
  assert.match(JSON.stringify(browser.words), /"name":"reason","kind":"text","text":"delete"/u);

  const desktopPoint = await describeDesktopAction(undefined, "pointer", "click (1×left) at -120,40. IRREVERSIBLE: this cannot be undone");
  assert.equal(desktopPoint.reviewable, true);
  assert.doesNotMatch(JSON.stringify(desktopPoint.words), /IRREVERSIBLE/u);
  assert.match(JSON.stringify(desktopPoint.words), /workbench\.assistant-review\.surface\.irreversible-warning/u);

  const drag = await describeDesktopAction(undefined, "drag", "drag from -120,40 to -50,-20");
  assert.equal(drag.reviewable, true);
  assert.match(JSON.stringify(drag.words), /workbench\.assistant-review\.surface\.drag-points/u);
  assert.match(JSON.stringify(drag.words), /"-120".*"40".*"-50".*"-20"/u);

  const hover = await describeDesktopAction(undefined, "hover", "move the pointer to -12.5,30");
  assert.equal(hover.reviewable, true);
  assert.match(JSON.stringify(hover.words), /workbench\.assistant-review\.surface\.hover-point/u);
  assert.match(JSON.stringify(hover.words), /"-12\.5".*"30"/u);

  for (const locale of ["en", "zh", "ja"] as const) {
    const dict = JSON.parse(readFileSync(join(process.cwd(), `apps/workbench/resources/locales/${locale}.json`), "utf8")) as { messages: Record<string, string> };
    assert.ok(dict.messages["workbench.assistant-review.surface.irreversible-warning"], `${locale} missing irreversible-warning`);
    assert.ok(dict.messages["workbench.assistant-review.surface.irreversible-warning-reason"], `${locale} missing irreversible-warning-reason`);
  }
});

test("P1-25: roundInstructions forwards structured SDK truncated flag without scanning marker text", () => {
  const input = { root_path: "/repo", project_trusted: true as const };
  const makePack = (text: string, truncated: boolean) => ({
    items: [{ source: "project-instructions", origin: "AGENTS.md", chars: text.length, truncated, text }],
  }) as unknown as Parameters<typeof roundInstructions>[1];

  const flagged = roundInstructions(input, makePack("rules", true));
  assert.equal(flagged?.files[0]?.truncated, true);

  const literalMarkerNotTruncated = roundInstructions(input, makePack("rules\n…[truncated: this instruction file was cut at 12000 characters]", false));
  assert.equal(literalMarkerNotTruncated?.files[0]?.truncated, false);

  const intact = roundInstructions(input, makePack("rules", false));
  assert.equal(intact?.files[0]?.truncated, false);
});

test("P1-25: structured prompt markdown files no longer instruct bare JSON replies", () => {
  for (const file of ["knowledge.locate.md", "knowledge.organize.md", "sessions.attribution.suggest.md"]) {
    const body = readFileSync(join(process.cwd(), "apps/local-host/prompts", file), "utf8");
    assert.doesNotMatch(body, /Return (?:a single|one) JSON object/i, file);
    assert.match(body, /structured answer tool/i, file);
  }
});

test("P1-26: formatLocalDate and parseLocalDayBoundary unify observation and evaluation across time zones", () => {
  assert.equal(formatLocalDate(new Date("2026-12-01T02:30:00.000Z"), "America/Los_Angeles"), "2026-11-30");
  assert.equal(formatLocalDate(new Date("2026-11-30T20:30:00.000Z"), "Pacific/Auckland"), "2026-12-01");
  assert.equal(parseLocalDayBoundary("2026-02-30", false), null);
  assert.equal(parseLocalDayBoundary("2026-11-30T12:00:00Z", false), "2026-11-30T12:00:00.000Z");
  assert.throws(() => formatLocalDate(new Date("invalid")), RangeError);

  const script = `
    import assert from "node:assert/strict";
    import { parseLocalDayBoundary } from ${JSON.stringify(new URL("../packages/contracts/dist/platform/local-date.js", import.meta.url).href)};
    import { normalizeMetricsWindow } from ${JSON.stringify(new URL("../horizontal/evaluation/dist/store.js", import.meta.url).href)};
    import { parseQueryTimestamp } from ${JSON.stringify(new URL("../horizontal/observation/dist/queries.js", import.meta.url).href)};
    import { deriveRunCoverageUnknowns } from ${JSON.stringify(new URL("../horizontal/evaluation/dist/unknown-and-funnel.js", import.meta.url).href)};
    const obsStart = parseQueryTimestamp("2026-11-30", false);
    const obsEnd = parseQueryTimestamp("2026-11-30", true);
    const evalWin = normalizeMetricsWindow({ since: "2026-11-30", until: "2026-11-30" });
    assert.equal(evalWin.since, obsStart);
    assert.equal(evalWin.until, obsEnd);
    assert.equal(obsStart, "2026-11-30T08:00:00.000Z");
    assert.equal(obsEnd, "2026-12-01T07:59:59.999Z");
    assert.equal(parseLocalDayBoundary("2026-02-30", true), null);
    const unknowns = deriveRunCoverageUnknowns(
      { recording: { state: "paused", paused_at: "2026-12-01T02:00:00.000Z" }, gaps: [], entries: [] },
      { query: { since: "2026-11-30", until: "2026-11-30" }, window: undefined },
      "2026-12-01T03:00:00.000Z",
    );
    assert.ok(unknowns.unknownReasons.includes("coverage_gap_paused"));
  `;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, TZ: "America/Los_Angeles" },
    stdio: "pipe",
  });

  const normalized = normalizeMetricsWindow({ purpose: "own", since: "2026-11-30", until: "2026-11-30" });
  assert.equal(normalized.since, parseQueryTimestamp("2026-11-30", false));
  assert.equal(normalized.until, parseQueryTimestamp("2026-11-30", true));
});

test("P1-26: memory upkeep expiry note formats expires_at using injected timeZone", async t => {
  const clock = { now: new Date("2026-11-30T20:00:00.000Z") };
  const env = await memoryServiceHome(t, { projects: ["project-a"], now: () => clock.now });
  await env.open();
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui" as const, person: true };
  const memory = new MemoryService({ backend: env.raw(person), ledger: env.ledger(), timeZone: "America/Los_Angeles", now: () => clock.now });
  await memory.write(person, { scope: "personal", text: "Remember timezone expiry", expires_at: "2026-12-01T01:30:00.000Z" });
  clock.now = new Date("2026-12-01T02:00:00.000Z");
  const report = await memory.upkeep(person, { projects: ["project-a"] });
  assert.equal(report.expired, 1);
  const changes = await memory.changes(person, { scope: "personal" });
  const expiredChange = changes.find(change => change.kind === "auto_disabled");
  assert.ok(expiredChange?.reason?.includes("2026-11-30"), `expected local date 2026-11-30, got ${expiredChange?.reason}`);
});

test("P1-27 Part A and P2-14 model side: native character bundle and assistant schemas/settings use English", async t => {
  const home = mkdtempSync(join(tmpdir(), "pr19-char-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const spawned: Array<{ args?: string[] }> = [];
  const ports = characterNativeExecution({
    home,
    actorId: "user",
    projectId: "proj",
    workspaces: async () => [{ workspace_id: "ws", canonical_path: home, realpath_verified: true, display_name: "Test" }],
    writable: async () => true,
    executable: () => "/known/codex",
    spawn: request => { spawned.push(request); return { attached: false, started: true, replay: "" }; },
  });
  const content = {
    character_id: "c1",
    title: "Verifier",
    instructions: "",
    host_tools: null,
    import_snapshot: { runtime_id: "codex" as const, config_root: "/cfg", captured_at: "2026-12-01T00:00:00Z", rules: [], skills: [] },
  };
  const launched = await ports.launch(content, { task: "Verify outputs", workspace_id: "ws", request_id: "a1b2c3d4-4333-4222-b555-987654321012" });
  assert.equal(launched.run.status, "dispatched");
  const promptArg = spawned[0]!.args![0]!;
  assert.doesNotMatch(promptArg, /[\u4e00-\u9fff]/u);
  assert.match(promptArg, /\n\nTask:\nVerify outputs$/);
  const guidePath = /"([^"]+\/CHARACTER\.md)"/.exec(promptArg)?.[1];
  assert.ok(guidePath);
  assert.doesNotMatch(readFileSync(guidePath, "utf8"), /[\u4e00-\u9fff]/u);

  const schemaJson = JSON.stringify([
    roleInput,
    addRuleInput,
    addFollowUpInput,
    ASSISTANT_RULE_ACTIONS.list.action.output_schema,
    ASSISTANT_RULE_ACTIONS.remove.action.input_schema,
    ASSISTANT_FOLLOW_UP_ACTIONS.list.action.output_schema,
    ASSISTANT_FOLLOW_UP_ACTIONS.remove.action.input_schema,
    assistantSettingActions.write.action.description,
  ]);
  assert.doesNotMatch(schemaJson, /[\u4e00-\u9fff]/u);
});

test("P2-12: deterministic sorting, injected clocks, Japanese kana quotes, surrogate-safe slice, collision-free glob, structured readerOutcome", async () => {
  const guidance = projectGuidancePrompt([
    { guidance_id: "a", kind: "constraint", content: "first", position: 1 },
    { guidance_id: "B", kind: "constraint", content: "second", position: 1 },
    { guidance_id: "_", kind: "constraint", content: "third", position: 1 },
  ]);
  assert.ok(guidance.indexOf("second") < guidance.indexOf("third") && guidance.indexOf("third") < guidance.indexOf("first"),
    "UTF-16 code unit order must place 'B' (66) < '_' (95) < 'a' (97)");

  assert.equal(quotedFrom("これはテストの引用です", ["メモ：これはテストの引用です。よろしくお願いします。"]), true);
  assert.equal(quotedFrom("テスト", ["テストです"]), false);
  assert.equal(quotedFrom("テスト・データ", ["テスト・データ"]), true);

  const caller = { actor_id: "u", project_id: "p", consumer: "assistant" as const, plugin_id: null, session_id: "s1" };
  const entry = { meta: { classification: { scenes: ["common"] as const }, expires_at_ms: 1_000 } } as unknown as Parameters<typeof formationPending>[1];
  assert.equal(formationPending(caller, entry, 999), true);
  assert.equal(formationPending(caller, entry, 1_000), false);

  const reports: Array<{ atMs?: number }> = [];
  const node = { id: "child", parent: "work", title: "child", state: "ready" as const, dependsOn: [], attempts: [{ id: "a", state: "settled" }], reports: [], assignee: undefined };
  const board = { ref: { kind: "task-board" as const, id: "b1", revision: 1 }, version: 1, nodes: [node] };
  const graphs = createWorkGraphs(
    {
      subagents: { subscribe: () => () => {} },
      effects: { pendings: { subscribe: () => () => {} } },
      boards: {
        get: () => board,
        report: async (input: { atMs?: number }) => { reports.push(input); },
        subscribe: () => () => {},
      },
    } as never,
    {} as never,
    { owner: () => ({ kind: "conversation", session: "s" }) } as never,
    () => 123_456,
  );
  await graphs.port.end({ taskboard_id: "b1", node_id: "child", note: "done" });
  assert.equal(reports[0]?.atMs, 123_456);

  const tx = newAuthentication("LOGIN", "EMAIL_CODE", () => 1_000_000);
  assert.equal(tx.expiresAt, new Date(1_600_000).toISOString());
  assert.doesNotThrow(() => assertAuthentication(tx, () => 1_599_999));
  assert.throws(() => assertAuthentication(tx, () => 1_600_000), { code: "account.conflict" });
  assert.equal(typeof createAccountAuthentication, "function");

  const longEmoji = "😀".repeat(130);
  const gate = {
    install_id: "install-1",
    installation_generation: "gen-1",
    project_id: "proj-1",
    assertActive: () => {},
    requireGrant: () => {},
  };
  const client = createPluginConnectorSourceClient(
    {
      plugin_uuid: "00000000-0000-4000-8000-000000000001",
      permissions: [{ permission: "sources:pull_connector", reason: "test" }],
      connections: { slots: [{ slot_id: "s1", service_id: "svc", service_kind: "source", binding: "per_record" }] },
    } as never,
    {
      catalog: async () => [],
      accounts: async () => ({ svc: { bound: true, pullable: true, title: longEmoji } }),
    } as never,
    gate as never,
  );
  const accounts = await runInPluginJob(
    {
      install_id: gate.install_id,
      installation_generation: gate.installation_generation,
      job: "pr19-test",
      caller: { permissions: ["sources:pull_connector"], project_id: gate.project_id, signal: new AbortController().signal },
    } as never,
    () => client.accounts(["svc"]),
  );
  assert.equal([...accounts.svc!.title].length, 120);
  assert.equal(accounts.svc!.title, "😀".repeat(120));

  const pattern = pathPattern("**/a/b");
  assert.ok(pattern);
  const deep = [...Array.from({ length: 1024 }, () => "d"), "a", "b"];
  assert.equal(pattern.matches(deep), true);

  assert.equal(readerOutcome("goals.not_found"), "missing");
  assert.equal(readerOutcome("actions.subject_unavailable"), "missing");
  assert.equal(readerOutcome("actions.forbidden"), "missing");
  assert.equal(readerOutcome("foo.not_found_cache"), "unknown");
  assert.equal(readerOutcome("actions.permission_check_timeout"), "unknown");
});
