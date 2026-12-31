import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "esbuild";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginInteraction, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { codingInteractionData, codingManifest, CODING_STYLES } from "@molis-ai/molis-work-plugin-coding";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveNativeHttp } from "./fixtures/native-http.js";
import { pageText } from "./fixtures/page-text.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

test("A Coding pick and the run details follow the exact installation's current name without changing recorded facts", async t => {
  installHostUiText();
  const words = pluginPackageText(codingManifest);
  assert.ok(words);
  const folder = await mkdtemp(join(tmpdir(), "coding-pick-names-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const server = await serveNativeHttp(async (_request, response) => {
    response.writeHead(200, { "content-type": "text/html" }); response.end("<body data-coding-test></body>"); return true;
  });
  t.after(() => server.close());
  const browser = await ChromeHarness.start(folder, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.command("Page.navigate", { url: server.origin });
    await page.wait("!!document.querySelector('[data-coding-test]')");
    const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
      import { ROUND_CLICKS, bindSkillRedo } from "./plugins/native/coding/src/browser/main/click-round.ts";
      import { createRoundReading } from "./plugins/native/coding/src/page/round-reading.ts";
      import { codingTimelineWords } from "./plugins/native/coding/src/page/timeline-words.ts";
      import { inputReceipts } from "./plugins/native/coding/src/browser/input-receipts.ts";
      import { foldTurn } from "./plugins/native/coding/src/browser/main/run-folds.ts";
      import { visibleRun } from "./plugins/native/coding/src/rounds.ts";
      import { roleNames } from "./plugins/native/coding/src/words.ts";
      import { skillLine } from "./plugins/native/coding/src/browser/run-parts.ts";
      import { renderFacts } from "./plugins/native/coding/src/browser/main/run-facts.ts";
      import { installTextForTest, t } from "@molis-ai/molis-work-plugin-sdk/ui";
      const holder = document.createElement("section"), details = document.createElement("section"), status = document.createElement("p");
      document.body.append(holder, details, status);
      globalThis.t = t; // The shared request client uses the page's words for its retry button.
      // The first check starts, but both reads fail. A refusal of the next action leaves the turn available.
      globalThis.operations = async (locale, packs, ref) => {
        const restore = installTextForTest({ locale, packs }), listeners = new AbortController();
        try {
          const node = document.createElement("section"), reading = createRoundReading(codingTimelineWords(t.text));
          const write = { call_id: "write", name: "write", activity_kind: "file-change", state: "completed", target: "src/test.ts" };
          const first = { ref: { session_id: "sdk", run_id: "first" }, phase: "completed", turns: [], frozen: { role_id: "builder" },
            activity: [write, { call_id: "original-check", name: "run-command", activity_kind: "command", state: "completed", command_end: 0, target: "pnpm check @test.ts" }, { ...write, call_id: "later" }] };
          const project = { ...first, ref: { ...first.ref, run_id: "project" }, activity: [write] };
          const check = { ...first, ref: { ...first.ref, run_id: "check" }, frozen: { role_id: "reader" }, round: { request: t.text("coding.round.card.rerun-check") } };
          const sent = [], reads = [], s = { allRuns: [first, check, project], lastRun: project, current: "app", intent: "execute", workspaceId: "w",
            follow: { resume() {} }, state: { sessions: [] }, records: [], subagentGroups: [], windowRuns: [] };
          for (const name of ["methodSelections", "mcpSourceSelections", "materialSelections",
            "characterSelections", "characterSkills"]) s[name] = new Map();
          const done = Promise.withResolvers();
          const page = { s, host: { pluginRoute: path => path }, q: key => key.endsWith("-status]") ? status : node, turns: node, lifetime: { alive: true,
            assertCurrent() {}, fetch: async (url, { method }) => { reads.push(method + " " + new URL(url).pathname); throw new Error("offline"); },
            listen: (on, type, handler) => on.addEventListener(type, handler, { signal: listeners.signal }) },
            refs: { draft: { owns: () => true, choicesAsOf: () => 0 },
              composerModels: { value: () => '["p","m"]', effort: () => ({}), controls: ({ sending }) => { if (sent.length === 3 && !sending) done.resolve(); } },
              inputReceipts: inputReceipts({ api: async (path, method, body) => {
                sent.push(JSON.parse(JSON.stringify(body)));
                if (sent.length === 1) return { run: check };
                throw new Error(t.text("coding.turn.redo-unavailable"));
              } }) } };
          for (const run of [first, project]) {
            node.innerHTML = reading.draw(run, { goesOn: run === project, children: new Map(), answers: new Map() }).after;
            const op = node.querySelector("[data-coding-read-check]");
            const handler = ROUND_CLICKS.find(([selector]) => op.matches(selector))[1];
            await Promise.all([handler(page, op), handler(page, op)]);
            if (run === first) {
              status.querySelector("[data-molis-failure-step=retry]").click();
              await s.reading;
            }
          }
          if (sent.length !== 2 || s.intent !== "execute") throw new Error("Expected one read per check and the initial composer choice");
          bindSkillRedo(page);
          document.dispatchEvent(new CustomEvent("molis:skill-redo", { detail: { reply: "coding:check", named: [{ ref }] } }));
          if (sent.length !== 3) throw new Error(node.textContent || "No redo was sent");
          await done.promise;
          return { sent, reads, error: status.textContent };
        } finally { listeners.abort(); restore(); }
      };
      globalThis.redraw = (locale, packs, skills, run) => {
        const restore = installTextForTest({ locale, packs });
        try {
          holder.innerHTML = skillLine(run.ref.run_id, run.skill_picks);
          const state = { ROLE_NAMES: roleNames(), state: { skills }, lastRun: run };
          renderFacts({ q: key => key === "[data-coding-result]" ? details : status, lifetime: { alive: true },
            s: state, readText: t.text }, [run]);
          details.querySelector("details").open = true;
          const fold = resumes => {
            const original = "📖  Review @mine.ts";
            const view = visibleRun({ frozen: {}, turns: [{ kind: "user", text: "dispatch with @other.ts" }],
              ...(resumes ? { round: { request: original, origin_task: original, resumes } } : {}) });
            const node = document.createElement("article");
            node.textContent = view.turns[0].text;
            foldTurn({}, node, view.turns[0], view);
            return [node.querySelector("summary")?.textContent || node.textContent, node.querySelector("pre")?.textContent];
          };
          return [holder.innerText, details.innerText, fold("wait"), fold("parked_question_answered"), fold()];
        } finally { restore(); }
      };
    ` }, format: "iife", bundle: true, write: false, platform: "browser" });
    // The page's shared failure view, as every plugin page has it: a refused redo says why there.
    await page.evaluate(UI_REQUEST_CLIENT_SCRIPT);
    await page.evaluate(bundle.outputFiles[0]!.text);
    await page.evaluate(`{const style = document.createElement("style"); style.textContent = ${JSON.stringify(CODING_STYLES)}; document.head.append(style);}`);
    const ref = { source: { kind: "plugin" as const, plugin_id: "b74e75a3-04d1-43c9-a8d9-9a8a1cffee0a" }, skill_id: "notes", install_id: "in-use" };
    const auto = { ...ref, skill_id: "weekly" };
    const gone = { ...ref, install_id: "gone" };
    const frozen = { role_id: "reader", model_id: "test", text_materials: [], skills: [
      { ref, name: "Old method name" }, { ref: gone, name: "Saved name" },
    ] };
    const reads = [{ ref, name: "Duplicate name" }, { ref: auto, name: "weekly" }];
    const run = { ref: { run_id: "a" }, phase: "completed", turns: [], awaiting_input: [], activity: [],
      usage: { tokens: { input: 4, output: 6 } }, frozen, skill_reads: reads };
    const original = structuredClone(run);
    for (const [locale, title, other, width] of [
      ["zh", "会议纪要", "本周回顾", 1280], ["en", "Meeting notes", "Weekly review", 780], ["ja", "会議の記録", "今週のまとめ", 1280],
    ] as const) {
      const catalog = [
        { ref: { ...ref, install_id: "different" }, name: "Other installation" },
        { ref: { ...ref, source: { ...ref.source, plugin_id: codingManifest.plugin_uuid } }, name: "Other plugin" },
        { ref, name: title }, { ref: auto, name: other },
      ];
      const body = { runs: [structuredClone(run)] };
      await runWithLocale(locale, () => runWithRegisteredText(words, () => codingInteractionData(body, pluginInteraction, async () => catalog)));
      await page.viewport(width, 820);
      const [line, facts, wake, answered, missing] = await page.evaluate<[string, string, string[], string[], string[]]>(`redraw(...${JSON.stringify([locale,
        ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale)), catalog, body.runs[0]])})`);
      const { sent, reads: retried, error } = await page.evaluate<{ sent: Array<Record<string, unknown>>; reads: string[]; error: string }>(`operations(...${JSON.stringify([
        locale, ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale)), ref])})`);
      assert.deepEqual(retried.sort(), ["GET /sessions/app", "GET /sessions/app", "GET /state"], "retry reads the accepted round without starting it again");
      for (const [index, run_id, request] of [[0, "first", { call_id: "original-check" }], [1, "project", "project"]] as const) {
        assert.deepEqual(sent[index]!.continued_from, { session_id: "sdk", run_id });
        assert.deepEqual(sent[index]!.read_check, request);
      }
      assert.ok(!JSON.stringify(sent).includes("pnpm check @test.ts"), "only the source run can supply the command");
      assert.equal(sent[2]!.repeat_run_id, "check");
      assert.deepEqual(sent[2]!.named_skills, [ref]);
      assert.equal(sent[2]!.auto_skills, false);
      assert.ok(sent.every(entry => entry.intent === "discuss" && !("task" in entry || "material_notice_offsets" in entry || "original_input" in entry)));
      assert.equal(error, pageText(locale, "coding")("coding.turn.redo-unavailable"));
      assert.deepEqual(wake, [pageText(locale, "coding")("coding.turn.wait-ended"), "📖  Review @mine.ts"]);
      assert.deepEqual(answered, [pageText(locale, "coding")("coding.turn.answer-received"), "📖  Review @mine.ts"]);
      assert.equal(missing[0], pageText(locale, "coding")("coding.turn.request-unavailable"));
      assert.ok(facts.includes(pageText(locale, "coding")("coding.role.reader")), facts);
      assert.ok(line.includes(other), line);
      for (const part of [line, facts]) {
        assert.equal(part.split(title).length, 2, part);
        assert.ok(part.includes("Saved name"), part);
        for (const stale of ["Old method name", "Duplicate name", "Other installation", "Other plugin"]) assert.ok(!part.includes(stale), part);
      }
      assert.deepEqual(body.runs[0]!.frozen, original.frozen);
      assert.deepEqual(body.runs[0]!.skill_reads, original.skill_reads);
    }
  } finally { await browser.close(); }
});
