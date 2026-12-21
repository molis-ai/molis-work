import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, pluginPackageText, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { HISTORY_DIGEST_MARKER, codingManifest, codingRouteActions } from "@molis-ai/molis-work-plugin-coding";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { agentHostCapabilities as agent, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { turnHtml, reportHtml } from "../plugins/native/coding/dist/browser/rich-text.js";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

type Turn = { kind: string; text: string; html?: string };
type ReadBody = {
  runs: Array<{ ref: { run_id: string }; turns?: Turn[]; fingerprint?: string; unchanged?: boolean }>;
  subagents: Array<{ run_id: string; children: Array<{ subagent_id: string; result: string | null; result_html?: string }> }>;
};
type ReportBody = { report: { title: string; body_markdown: string; run_id: string }; html?: string };

const run = (run_id: string, role_id: string, turns: Array<{ kind: "user" | "assistant"; text: string }>): AgentRunView => ({
  ref: { session_id: "sdk", run_id }, phase: "completed", started_at: "2026-10-23T00:00:00Z", ended_at: "2026-10-23T00:01:00Z",
  frozen: { role_id, execution: "read-only", model_id: "fixture-model", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null },
  turns: turns.map((turn, index) => ({ turn_id: `${run_id}-${index}`, ...turn, at: null })),
  activity: [], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [],
});

test("PG062-05, PG062-06: Coding sends the original words over HTTP and draws sanitized rich text in the page", async () => {
  const home = mkdtempSync(join(tmpdir(), "coding-rich-html-")), dbPath = join(home, "board.db");
  await seedConfiguredModels(home); seedDemoBoard(dbPath);
  const store = new LocalProjectDatabase(dbPath), sessions = codingSessions(home, DEMO_PROJECT_ID), actions = pluginActions(store, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: "富文本", runtime_id: "prologue", at: "2026-10-23T00:00:00Z" });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "app", "sdk", "2026-10-23T00:00:00Z");
  const digest = `${HISTORY_DIGEST_MARKER}前 3 轮的 **摘要**`;
  const answer = "[retained current assistant run:4-1ab] [historical assistant run:2-9cd]\n[retained tool-result call:7]\n**完成**：见 [附注] 与 `cart.js`。<script>bad()</script>";
  const runs = [
    run("talk", "builder", [{ kind: "user", text: digest }, { kind: "user", text: "请看 **这里**" }, { kind: "assistant", text: answer }]),
    run("writers", "writers", [{ kind: "user", text: "分给两个子任务" }, { kind: "assistant", text: "正文里的 [retained assistant] 不算开头。" }]),
  ];
  // The talk round started from a digest: Coding's record of it, as Coding's read of the run carries it (rounds.ts).
  Object.assign(runs[0]!, { round: { request: "请看 **这里**", origin_task: "请看 **这里**", digest: { account: "前 3 轮的 **摘要**", by: "records", truncated: false, rounds: 3 } } });
  runs[0]!.turns.push({ turn_id: "peer", kind: "notice", text: "", notice: "peer-update", at: null },
    { turn_id: "input", kind: "notice", text: "", notice: "subagent-input", at: null });
  const children = [{ subagent_id: "done", role_id: "writer", role_name: "子任务", state: "completed", task: "写测试", result: "子任务 **写好了**<img src=x onerror=bad()>", workspace_path: home },
    { subagent_id: "quiet", role_id: "writer", role_name: "子任务", state: "running", task: "等着", result: null, workspace_path: home }];
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: home, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      const values = args as ReadonlyArray<{ session_id?: string; run_id?: string }>;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: runs.map(entry => entry.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return structuredClone(runs.find(entry => entry.ref.run_id === values[1]?.run_id)) as Output;
      if (definition.capability_id === agent.listSubagents.capability_id) return structuredClone(children) as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => {
    const locale = request.headers["x-page-locale"] === "en" ? "en" : "zh";
    void runWithLocale(locale, () => handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host()))).catch(error => {
      response.writeHead(500); response.end(String(error));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const read = async <Body>(suffix: string, locale = "zh"): Promise<Body> => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app${suffix}`, { headers: { "x-page-locale": locale } });
    assert.equal(response.status, 200, `${suffix}: ${response.status === 200 ? "ok" : await response.clone().text()}`);
    return await response.json() as Body;
  };
  try {
    // PG062-05: a digest opening is already shown on its own.
    const wordsForPage = pluginPackageText(codingManifest)!;
    const page = await read<ReadBody>("");
    const [opening, asked, answered] = page.runs.find(entry => entry.ref.run_id === "talk")!.turns!;
    assert.ok(page.runs.every(run => run.turns?.every(turn => turn.html === undefined)));
    assert.equal(turnHtml(opening!, true), "", "a digest round's opening is not rendered twice");
    assert.equal(turnHtml(asked!, false), renderRichText("请看 **这里**"));
    // Compaction labels the model copied at the very start are dropped; the answer as the model wrote it is kept.
    assert.equal(answered!.text, answer);
    assert.equal(turnHtml(answered!, false), renderRichText("**完成**：见 [附注] 与 `cart.js`。<script>bad()</script>"));
    assert.doesNotMatch(turnHtml(answered!, false), /retained|historical|<script>/u);
    const kept = page.runs.find(entry => entry.ref.run_id === "writers")!.turns!.at(-1)!;
    assert.equal(turnHtml(kept, false), renderRichText("正文里的 [retained assistant] 不算开头。"), "a label inside the answer stays");

    // SAI-07: empty notices become readable in the page locale; action facts keep their machine-readable type.
    for (const [locale, words] of [["zh", ["收到一条会话更新", "有人向这项子任务补充了输入"]], ["en", ["Conversation update received", "A person added input to this sub-task"]]] as const) {
      const notices = (await read<ReadBody>("", locale)).runs.find(entry => entry.ref.run_id === "talk")!.turns!.slice(-2);
      assert.deepEqual(notices.map(turn => turn.text), ["", ""]);
      assert.deepEqual(runWithLocale(locale, () => runWithRegisteredText(wordsForPage, () => notices.map(turn => turnHtml(turn, false)))), words.map(renderRichText));
    }

    // PG062-06: a subagent's result and a round's report are drawn by Coding too.
    const [done, quiet] = page.subagents.find(group => group.run_id === "writers")!.children;
    assert.equal(done!.result_html, undefined);
    assert.equal(done!.result, children[0]!.result);
    assert.doesNotMatch(renderRichText(done!.result!), /onerror/u);
    assert.equal(quiet!.result_html, undefined, "no result, nothing drawn");
    for (const [locale, source] of [["zh", "来自本轮执行 talk"], ["en", "From run talk"]] as const) {
      const report = await read<ReportBody>("/runs/talk/report", locale);
      assert.equal(report.html, undefined);
      const html = runWithLocale(locale, () => runWithRegisteredText(wordsForPage, () => reportHtml(report.report)));
      assert.ok(html.includes(`<div class="coding-report-body mw-prose">${renderRichText(report.report.body_markdown)}</div>`), locale);
      assert.ok(html.includes(source), `the report says where it came from in the page's language (${locale})`);
    }

    // A round the page holds still travels as its fingerprint alone.
    const windowed = await read<ReadBody>("?window=5");
    const talk = windowed.runs.find(entry => entry.ref.run_id === "talk")!;
    assert.ok(talk.fingerprint && talk.turns?.length);
    const again = await read<ReadBody>(`?window=5&known=${talk.fingerprint}`);
    assert.deepEqual(again.runs.find(entry => entry.ref.run_id === "talk"), { ref: talk.ref, fingerprint: talk.fingerprint, unchanged: true });

    // A model, a workflow or MCP reading the same action gets the words alone, with the same fingerprint.
    const caller = { actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: ["artifact:read"] };
    const direct = await actions.client.invoke(caller, codingRouteActions["coding.read-session"]!.definition, { session_id: "app", window: 5 }) as ReadBody;
    const plain = direct.runs.find(entry => entry.ref.run_id === "talk")!;
    assert.equal(plain.fingerprint, talk.fingerprint);
    assert.ok(plain.turns!.every(turn => turn.html === undefined));
    assert.deepEqual(plain.turns!.slice(-2).map(turn => turn.text), ["", ""]);
    assert.ok(direct.subagents.every(group => group.children.every(child => child.result_html === undefined)));
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(home, { recursive: true, force: true });
  }
});
