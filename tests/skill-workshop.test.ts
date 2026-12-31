import { createHash } from "node:crypto";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILL_AUTHORED_PLUGIN_UUIDS, SKILLS_PERMISSIONS, skillAuthoringActions, skillCatalogActions, skillPlaceholders, skillWorkshopActions, type SkillAuthoredFields,
  type SkillFieldsProposal, type SkillAuthoredSaveRequest, type SkillAuthoredSaveResult, type SkillBodyReadResult, type SkillCase, type SkillCatalogEntry, type SkillSourceFields, type SkillTrial } from "@molis-ai/molis-work-contracts/services/skills";
import { currentObservationSource, readRecords } from "@molis-ai/molis-work-service-observation";
import { homeSqlitePath, openSqliteConnection } from "@molis-ai/molis-work-storage";
import type { HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, PLUGIN_INSTALL_PERMISSIONS, handlePluginTrustHttp, homeAgentDefinitions, molisWorkHostProjectReference, pluginInstallActions, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { SkillWorkshop } from "../apps/local-host/dist/agent-definitions/skill-catalog-host.js";
import { contentBundle } from "./fixtures/content-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { packageAuthor } from "./fixtures/package-author.js";
import { caller, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { observed } from "./fixtures/observation-block.js";

test("a category ends before the next word of the author’s sentence", () => {
  const text = "Use ~~chat to send updates. Open ~~project tracker to review.";
  const found = skillPlaceholders(text);
  assert.deepEqual(found, ["~~chat", "~~project tracker"]);
  assert.equal(text.replace(found[0]!, "Slack"), "Use Slack to send updates. Open ~~project tracker to review.");
});

// Making a Skill better (specs/archive/skill-packs/authoring-path-design.md; decision 70: saving takes effect, only the latest is kept). The
// person edits the form and saves it: the Skill's content is the save, at once. Known answers are kept with a saved Skill; trying the
// form against one calls only the text model, in the `trial` observation source, for each entry the Skill applies to and the Skill in
// effect beside the form, and keeps nothing; 「告诉助理怎么改」 only returns fields. A copy of a general Skill remembers its source and is
// told of the source's newer version without being changed (BL-166). Only the person reaches any of this (S-skill-authoring).

const ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
const fields = (name: string, extra: Partial<SkillAuthoredFields> = {}): SkillAuthoredFields =>
  ({ name, description: `用户要${name}时使用。`, applies_to: "assistant", body: `# ${name}\n\n1. 先问清楚。\n2. 再动手。`, ...extra });
const refused = (code: string, field?: string, key?: string) => (error: unknown) => error instanceof ActionError && error.code === code
  && (key === undefined || error.text_key === key)
  && (field === undefined || (error.details as { field?: string } | undefined)?.field === field);
const KNOWN = { title: "上周的周报", task: "把上周的三条进展整理成周报", material: "进展：A 完成；B 延期到周五；C 新开", expected: "周报：A 完成；B 延期到周五；C 新开。按负责人分组。" };

const trialData = (prompt: string) => parseFencedMaterials<{ role?: string; skill: { name: string; body: string } }>(prompt);

type Model = (prompt: string, judging: boolean) => string;
/** A text model double: every call is answered by `answer`, and kept with the observation source it ran in. */
function modelDouble(answer: Model) {
  const calls: Array<{ prompt: string; source: string | undefined; judging: boolean }> = [];
  return { calls, complete: async (prompt: string, options?: HostTextRequestOptions) => {
    const judging = options?.structured?.name === "skill_trial_judge";
    calls.push({ prompt, source: currentObservationSource(), judging });
    return answer(prompt, judging);
  } };
}
/** The try's judge answers: each result whose text names `differs` is said to differ, the others match. */
const judge = (prompt: string) => {
  const { results } = parseFencedMaterials<{ results: Array<{ index: number; output: string; truncated: boolean }> }>(prompt);
  return JSON.stringify({ results: results.map(({ index, output }) => output.includes("differs")
    ? { index, verdict: "differs", differences: ["少了按负责人分组"] }
    : { index, verdict: "match", differences: [] }) });
};

async function harness(model: ReturnType<typeof modelDouble> | null) {
  const base = await mkdtemp(join(tmpdir(), "molis-work-skill-workshop-")), home = join(base, "home");
  await mkdir(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: model?.complete ?? null });
  const databasePath = join(home, "project.sqlite"); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const client = host.actionClient(reference);
  const person: ActionCallContext = { ...caller, permissions: [...SKILLS_PERMISSIONS, ...PLUGIN_INSTALL_PERMISSIONS, "model:invoke"],
    user_action: { source: "management", conversation_ref: "u4:skills", message_ref: "u4:skills" } };
  const server: Server = createServer((request, response) => {
    handlePluginTrustHttp(request, response, new URL(request.url ?? "/", "http://127.0.0.1"), { localHost: host, projectRef: reference })
      .then(handled => { if (!handled) { response.statusCode = 404; response.end(); } }, error => { response.statusCode = 500; response.end(String(error)); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  /** The person's own settings routes, as the page calls them. */
  const post = async <Result>(route: string, input: object): Promise<Result> => {
    const text = await new Promise<string>((resolve, reject) => {
      const sent = httpRequest(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugin-trust/${route}`, { method: "POST", headers: { "content-type": "application/json" } }, response => {
        const chunks: Buffer[] = []; response.on("data", chunk => chunks.push(chunk)); response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); response.on("error", reject);
      });
      sent.on("error", reject); sent.end(JSON.stringify(input));
    });
    const body = JSON.parse(text) as Result | { error: string; code: string; details?: unknown };
    if (body && typeof body === "object" && "code" in body) throw new ActionError(body.code, body.error, { text_key: "", details: body.details as never });
    return body as Result;
  };
  const save = (input: SkillAuthoredSaveRequest) => post<SkillAuthoredSaveResult>("skills/authored/save", input);
  const call = <Result>(context: ActionCallContext, action: { capability_id: string }, input: object) => client.invoke(context, ref(action), input) as Promise<Result>;
  const catalog = async () => (await call<{ skills: SkillCatalogEntry[] }>(person, skillCatalogActions.list, {})).skills;
  const mine = async () => (await catalog()).filter(skill => skill.pack.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.project);
  const cases = async (skillId: string) => (await call<{ cases: SkillCase[] }>(person, skillWorkshopActions.listCases, { scope: "project", skill_id: skillId })).cases;
  const install = async (bundle: unknown) => {
    const preview = await call<{ preview_id: string }>(person, pluginInstallActions.preview, { bundle });
    await call(person, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  };
  return { home, host, client, person, call, post, save, catalog, mine, cases, install,
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await host.close(); await rm(base, { recursive: true, force: true }); } };
}

test("SKP-11 skill settings HTTP accepts a CJK form and known answer up to contract limits (> 120 KB UTF-8) and still rejects oversized bodies", async t => {
  const f = await serveHomeRuntime(t, { completeText: modelDouble((prompt, judging) => judging ? judge(prompt) : "周报").complete }), project = await f.project("Large CJK skill");
  const largeBody = "正".repeat(20_000);
  const largeCase = { title: "大中文已知答案", task: "任".repeat(4_000), material: "材".repeat(8_000), expected: "果".repeat(8_000) };
  const tried = await f.request(`/projects/${project.project_id}/api/skills/trial`, {
    method: "POST", body: { scope: "project", fields: fields("长中文技能", { body: largeBody }), case: largeCase },
  });
  assert.equal(tried.status, 200, "full CJK body + known answer (> 120 KB UTF-8) fits the settings HTTP route");
  assert.equal((await tried.json() as SkillTrial).cells.length, 1);
  const oversized = await f.request(`/projects/${project.project_id}/api/skills/trial`, {
    method: "POST", raw: JSON.stringify({ scope: "project", fields: fields("超限", { body: "a".repeat(270_000) }), case: largeCase }),
  });
  assert.equal(oversized.status, 413, "requests beyond the 256 KB HTTP ceiling are still refused");
});

test("SKP-11 S-skill-authoring saving takes effect at once; the known answers stay with the saved Skill; nobody but the person saves, keeps answers, tries or revises", sandboxTimeout, async () => {
  const model = modelDouble((prompt, judging) => judging ? judge(prompt) : "周报：A 完成；B 延期到周五；C 新开。按负责人分组。");
  const h = await harness(model);
  try {
    // A new Skill is saved as written and is in use at once (user decision 12-05, 「保存就打开」); no draft stands between.
    const first = await h.save({ scope: "project", fields: fields("周报整理") });
    assert.equal(first.plugin_id, SKILL_AUTHORED_PLUGIN_UUIDS.project);
    const [skill] = await h.mine();
    // The catalog names it by installation and id alone: a Skill keeps only its latest form, so no version is part of it (decision 70).
    assert.deepEqual([skill?.name, skill?.state, skill?.ref], ["周报整理", "auto",
      { source: { kind: "plugin", plugin_id: SKILL_AUTHORED_PLUGIN_UUIDS.project }, skill_id: first.skill_id, install_id: skill?.ref.install_id }]);

    // Known answers are kept with the saved Skill; a Skill that is not one of the person's own has none.
    const kept = await h.call<SkillCase>(h.person, skillWorkshopActions.putCase, { scope: "project", skill_id: first.skill_id, ...KNOWN });
    assert.deepEqual(await h.cases(first.skill_id), [{ case_id: kept.case_id, ...KNOWN }]);
    await assert.rejects(h.call(h.person, skillWorkshopActions.putCase, { scope: "project", skill_id: "nope", ...KNOWN }), refused("skills.authored_unknown"));
    await assert.rejects(h.call(h.person, skillWorkshopActions.listCases, { scope: "project", skill_id: "nope" }), refused("skills.authored_unknown"));

    // Saving a change is the Skill's content at once: the next read is the new body, and its known answers stay.
    const changed = await h.save({ scope: "project", skill_id: first.skill_id, fields: fields("周报整理", { body: "# 周报整理\n\n按负责人分组。" }) });
    assert.equal(changed.skill_id, first.skill_id);
    assert.equal((await h.call<{ body: string }>(h.person, skillAuthoringActions.read, { ref: (await h.mine())[0]!.ref })).body, "# 周报整理\n\n按负责人分组。");
    assert.deepEqual((await h.cases(first.skill_id)).map(item => item.title), [KNOWN.title]);

    // Every Skill write, known answer, try and revise is the person's own: an Agent, a plugin, a workflow and an MCP caller are refused
    // whatever they hold, and nothing changes.
    for (const audience of ["agent", "plugin", "workflow", "mcp"] as const) {
      const principal = audience === "agent" ? { kind: "assistant" as const }
        : audience === "plugin" ? { kind: "plugin" as const, plugin_uuid: "00000000-0000-4000-8000-000000000001" }
        : audience === "workflow" ? { kind: "workflow" as const, workflow_id: "wf-u4" }
        : { kind: "mcp_client" as const, client_id: "mcp-u4" };
      const other: ActionCallContext = { ...h.person, audience, principal, ...(audience === "agent" ? { audit_actor_id: "assistant:work-u4" } : {}) };
      for (const [action, input] of [
        [skillAuthoringActions.save, { scope: "project", fields: fields("别人写的") }],
        [skillWorkshopActions.putCase, { scope: "project", skill_id: first.skill_id, ...KNOWN, title: "别人加的" }],
        [skillWorkshopActions.removeCase, { scope: "project", skill_id: first.skill_id, case_id: kept.case_id }],
        [skillWorkshopActions.runTrial, { scope: "project", skill_id: first.skill_id, fields: fields("周报整理"), case: KNOWN }],
        [skillWorkshopActions.revise, { scope: "project", fields: fields("周报整理"), instruction: "改一下" }],
      ] as const) {
        await assert.rejects(h.call(other, action, input), { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, `${action.capability_id} must be refused for ${audience}`);
      }
    }
    assert.equal(model.calls.length, 0, "a refused try or revise calls no model");
    const [unchanged] = await h.mine();
    assert.deepEqual([unchanged?.name, (await h.call<{ body: string }>(h.person, skillAuthoringActions.read, { ref: unchanged!.ref })).body], ["周报整理", "# 周报整理\n\n按负责人分组。"]);
    assert.deepEqual((await h.cases(first.skill_id)).map(item => item.case_id), [kept.case_id]);

    // Decision 87 A5-1 / DOC-02: no business cap on known answers (6+ succeed cleanly); removing one updates the list and invalid fields are still refused.
    for (let index = 2; index <= 6; index++) await h.call(h.person, skillWorkshopActions.putCase, { scope: "project", skill_id: first.skill_id, ...KNOWN, title: `第 ${index} 份` });
    assert.equal((await h.cases(first.skill_id)).length, 6, "more than the retired cap of 5 known answers can be stored");
    assert.deepEqual(await h.call(h.person, skillWorkshopActions.removeCase, { scope: "project", skill_id: first.skill_id, case_id: kept.case_id }), { case_id: kept.case_id });
    assert.equal((await h.cases(first.skill_id)).length, 5);
    await assert.rejects(h.call(h.person, skillWorkshopActions.removeCase, { scope: "project", skill_id: first.skill_id, case_id: kept.case_id }), refused("skills.case_invalid", "case_id"));
    await assert.rejects(h.call(h.person, skillWorkshopActions.putCase, { scope: "project", skill_id: first.skill_id, ...KNOWN, expected: "  " }), refused("skills.case_invalid", "expected", "workbench.skill-authoring.error.case-expected"));
  } finally { await h.close(); }
});

test("PWA-16 PWA-83 B42-F08 a try calls only the text model, in the trial observation source, keeps nothing, and only real uses of the Skill appear in the directory", sandboxTimeout, async () => {
  const model = modelDouble((prompt, judging) => judging ? judge(prompt) : prompt.includes("新做法") ? "按负责人分组的周报" : "没分组的周报（differs）");
  const h = await harness(model);
  try {
    const first = await h.save({ scope: "project", fields: fields("周报整理", { applies_to: "both", body: "# 周报整理\n\n旧做法：照抄进展。" }) });
    const [listed] = await h.mine();
    const skill = await h.call<SkillCatalogEntry>(h.person, skillCatalogActions.setState, { scope: "project", install_id: listed!.ref.install_id, skill_id: listed!.ref.skill_id, state: "auto" });
    const uses = homeAgentDefinitions(h.home).skills;
    const record = (entry: SkillCatalogEntry, consumer: string, scope = DEMO_PROJECT_ID) =>
      uses.recordUse({ ref: entry.ref, name: entry.name, scope_ref: scope, caller: consumer, at: new Date().toISOString() });
    record(skill, "assistant");
    record(skill, "coding");
    assert.deepEqual((await h.mine())[0]!.recent_uses, { assistant: 1, coding: 1 });

    // The form being written is tried beside the Skill in effect; nothing of it is kept, and no round reads it.
    const editing = fields("周报整理", { applies_to: "both", body: "# 周报整理\n\n新做法：按负责人分组。" });
    const trial = await h.call<SkillTrial>(h.person, skillWorkshopActions.runTrial, { scope: "project", skill_id: first.skill_id, fields: editing, case: KNOWN });
    assert.deepEqual(trial.cells.map(cell => [cell.consumer, cell.side, cell.verdict]).sort(),
      [["assistant", "editing", "match"], ["assistant", "live", "differs"], ["coding", "editing", "match"], ["coding", "live", "differs"]]);
    assert.equal(trial.verdict, "match", "the form's verdict is its own cells'");
    assert.equal(model.calls.length, 5, "one call per entry × side, and one judge");
    assert.deepEqual([...new Set(model.calls.map(item => item.source))], ["trial"], "every model call runs as a trial, kept apart from real work");
    const prompts = homeAgentDefinitions(h.home).prompts;
    const duty = prompts.inForce("system:skills", "skills.trial.assistant").body;
    const roles = model.calls.filter(item => !item.judging).map(item => trialData(item.prompt).role);
    assert.deepEqual(roles.sort(), [duty, duty, codingManifest.summary, codingManifest.summary].sort(), "roles are declared duties in both comparisons");
    assert.ok(model.calls.filter(item => !item.judging).every(item => item.prompt.includes(KNOWN.material)), "the known answer's material is the try's input");
    const read = await h.call<{ results: SkillBodyReadResult[] }>({ ...h.person, skill_round: { consumer: "assistant", named: [skill.ref] } }, skillCatalogActions.readBodies, { refs: [skill.ref] });
    assert.equal((read.results[0] as { body?: string }).body?.includes("旧做法"), true, "a try is no round's and changes nothing");
    assert.deepEqual(await h.cases(first.skill_id), [], "the known answer given to a try is not kept");
    const db = openSqliteConnection(homeSqlitePath(h.home, "home"), { fileMustExist: true });
    try {
      assert.deepEqual((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'skill_%' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name),
        ["skill_cases", "skill_lineage", "skill_scene_bindings", "skill_settings", "skill_uses"], "no table keeps drafts or tries");
    } finally { db.close(); }

    // Saving the change is the Skill itself from now on (decision 70: only the latest is kept): the same installation and id, no
    // version to tell an old use from a new one, so its uses stay its own and keep counting; a use in another space is not this one's.
    await h.save({ scope: "project", skill_id: first.skill_id, fields: editing });
    const [current] = await h.mine();
    assert.deepEqual(current!.ref, skill.ref, "the saved Skill keeps its installation and id");
    assert.deepEqual(current!.recent_uses, { assistant: 1, coding: 1 }, "its uses stay with it across a save");
    record(current!, "coding");
    record(current!, "assistant", "other-project");
    assert.deepEqual((await h.mine())[0]!.recent_uses, { assistant: 1, coding: 2 });
    assert.equal(uses.uses(skill.ref.install_id, skill.ref.skill_id).length, 4);

    // A new Skill is tried alone; one that is no own Skill of this scope is refused before any model call.
    model.calls.length = 0;
    const fresh = await h.call<SkillTrial>(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: fields("新的", { body: "# 新的\n\n新做法。" }), case: KNOWN });
    assert.deepEqual(fresh.cells.map(cell => [cell.consumer, cell.side]), [["assistant", "editing"]]);
    model.calls.length = 0;
    await assert.rejects(h.call(h.person, skillWorkshopActions.runTrial, { scope: "project", skill_id: "nope", fields: editing, case: KNOWN }), refused("skills.authored_unknown"));
    await assert.rejects(h.call(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: { ...editing, body: "  " }, case: KNOWN }), refused("skills.authored_invalid", "body"));
    assert.equal(model.calls.length, 0);
  } finally { await h.close(); }
});

test("PWA-16 a try's results come back whole; a judge that fails leaves them unjudged rather than lost; a cancel still ends the try without them", sandboxTimeout, async () => {
  const long = "周报：" + "按负责人分组。".repeat(2000);
  const invalidJudge = '  我的判断：\n{"results":[{"index":0,"verdict":"match","differences":[]}]}\n请查看。  ';
  let judgeFails: "invalid" | "omitted" | "error" | "cancel" | undefined, cancel: AbortController | undefined;
  const model = modelDouble((prompt, judging) => {
    if (!judging) return long;
    if (judgeFails === "invalid") return invalidJudge;
    if (judgeFails === "omitted") return JSON.stringify({ results: [] });
    if (judgeFails === "cancel") { cancel!.abort(new Error("cancelled by the person")); throw new Error("cancelled by the person"); }
    if (judgeFails === "error") throw new Error("the judge ran out of time");
    return judge(prompt);
  });
  const h = await harness(model);
  try {
    const whole = await h.call<SkillTrial>(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: fields("周报整理"), case: KNOWN });
    assert.deepEqual(whole.cells.map(cell => [cell.output, cell.verdict]), [[long, "match"]], "a result longer than any shown limit is not cut");

    for (const mode of ["invalid", "omitted"] as const) {
      judgeFails = mode;
      const trial = await h.call<SkillTrial>(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: fields("周报整理"), case: KNOWN });
      assert.deepEqual(trial.cells.map(cell => [cell.output, cell.verdict, cell.differences]), [[long, "unknown", []]]);
      assert.equal(trial.judge_answer, mode === "invalid" ? invalidJudge : undefined);
    }

    judgeFails = "error";
    const unjudged = await h.call<SkillTrial>(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: fields("周报整理"), case: KNOWN });
    assert.deepEqual(unjudged.cells.map(cell => [cell.output, cell.verdict, cell.differences]), [[long, "unknown", []]], "the paid result is kept, not judged");
    assert.equal(unjudged.verdict, "unknown");

    // C-09: a cancel ends the try; nothing of it comes back.
    judgeFails = "cancel"; cancel = new AbortController();
    await assert.rejects(h.call({ ...h.person, signal: cancel.signal }, skillWorkshopActions.runTrial, { scope: "project", fields: fields("周报整理"), case: KNOWN }),
      { name: "Error", message: "cancelled by the person" }, "a cancelled try returns nothing");
  } finally { await h.close(); }
});

// LQ-06
test("PWA-17 a partial replay reaches the judge as partial and stays unjudged without a verdict", sandboxTimeout, async () => {
  const h = await harness(null);
  try {
    const output = "周报：A 完成", judged: unknown[] = [];
    const workshop = new SkillWorkshop({
      cases: homeAgentDefinitions(h.home).skillCases,
      withSkills: async (_caller, use) => use([]),
      model: () => async (_prompt, data, options) => {
        if (options.structured?.name === "skill_trial_judge") {
          judged.push(data.results);
          return { value: "", structured: { results: [] }, validateResult() {} };
        }
        return { value: output, kept: "truncated", validateResult() {} };
      },
    });
    const trial = await workshop.runTrial({ ...h.person, beforeEffect: async () => {} },
      { scope: "project", fields: fields("周报整理"), case: KNOWN });
    assert.deepEqual(judged, [[{ index: 0, output, truncated: true }]]);
    assert.deepEqual(trial.cells.map(cell => [cell.truncated, cell.verdict, cell.output]), [[true, "unknown", output]]);
    assert.deepEqual([trial.truncated, trial.judge_truncated, trial.verdict], [true, false, "unknown"]);
  } finally { await h.close(); }
});

test("PWA-17 one cell that fails or runs out of time keeps the other cells' results and is marked failed; a cancel in any cell ends the whole try with nothing; no cell answering fails the try", sandboxTimeout, async () => {
  let coding: "error" | "cancel" | "ok" = "error", everyCell = false, cancel: AbortController | undefined;
  const model = modelDouble((prompt, judging) => {
    if (judging) return judge(prompt);
    if (trialData(prompt).role === codingManifest.summary || everyCell) {
      if (coding === "cancel") { cancel!.abort(new Error("cancelled by the person")); throw new Error("cancelled by the person"); }
      if (coding === "error") throw new Error("the model ran out of time");
    }
    return "周报：按负责人分组。";
  });
  const h = await harness(model);
  try {
    const both = fields("周报整理", { applies_to: "both" });
    const trial = await h.call<SkillTrial>(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: both, case: KNOWN });
    const byConsumer = new Map(trial.cells.map(cell => [cell.consumer, cell]));
    assert.deepEqual([byConsumer.get("assistant")?.output, byConsumer.get("assistant")?.verdict, byConsumer.get("assistant")?.failed], ["周报：按负责人分组。", "match", undefined],
      "the cell that answered keeps its paid result and is judged");
    const request = model.calls.find(call => call.judging)!;
    assert.deepEqual(parseFencedMaterials<{ results: unknown }>(request.prompt).results,
      [{ index: 0, output: "周报：按负责人分组。", truncated: false }], "only the surviving result reaches the judge, with its own completeness");
    const failed = byConsumer.get("coding")!;
    assert.deepEqual([failed.failed, failed.output, failed.verdict, failed.differences], [true, "", "unknown", []], "the failed cell is marked, with no text");
    assert.equal(typeof failed.error_code, "string");
    assert.equal(trial.verdict, "unknown", "a failed cell leaves the form's verdict open");

    // No cell answered: there is no result to keep, and the try fails.
    everyCell = true;
    await assert.rejects(h.call(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: both, case: KNOWN }),
      { name: "Error", message: "the model ran out of time" });
    everyCell = false;

    // C-09: a cancel in any cell ends the whole try; the other cell's result does not come back.
    coding = "cancel"; cancel = new AbortController(); model.calls.length = 0;
    await assert.rejects(h.call({ ...h.person, signal: cancel.signal }, skillWorkshopActions.runTrial, { scope: "project", fields: both, case: KNOWN }),
      { name: "Error", message: "cancelled by the person" }, "a cancelled try returns nothing");
    assert.equal(model.calls.filter(call => call.judging).length, 0, "a cancelled try is not judged");
  } finally { await h.close(); }
});

test("PWA-83 the try's own action call is recorded as a trial, not as real work", sandboxTimeout, async () => {
  const model = modelDouble((prompt, judging) => judging ? judge(prompt) : "周报：按负责人分组。");
  const h = await harness(model);
  try {
    await h.call(h.person, skillWorkshopActions.runTrial, { scope: "project", fields: fields("周报整理"), case: KNOWN });
    h.host.observation!.layer.flush();
    const calls = observed(h.host.observation!.layer, db => readRecords(db, { fact: "action.call" }))!.value;
    const trial = calls.find(record => record.detail.action === "skills.trials.run");
    assert.equal(trial?.source_class, "trial", "the try's action.call is a trial; the model calls' source scope does not reach the kernel exit");
    assert.ok(calls.filter(record => record.detail.action === "skills.trials.run").every(record => record.source_class === "trial"));
  } finally { await h.close(); }
});

test("BL-166 SKP-11 a copy of a general Skill remembers its source and the placeholders it replaced; the source's newer version is told, read with the replacements, or left", sandboxTimeout, async () => {
  const h = await harness(null);
  try {
    const publisher = packageAuthor(), pluginId = "401e61d8-6c37-4cd7-a2c0-50a5424ea110";
    await h.install(contentBundle(publisher, { pluginId, skills: [{ id: "weekly", name: "周报", applies_to: "assistant", body: "# 周报\n\n把进展记进 ~~project tracker。\n" }] }));
    const general = (await h.catalog()).find(skill => skill.pack.plugin_id === pluginId)!;
    const copy = await h.call<SkillSourceFields>(h.person, skillWorkshopActions.readSource, { scope: "project", ref: general.ref });
    assert.deepEqual(copy.source, { install_id: general.ref.install_id, plugin_id: pluginId, skill_id: "weekly", name: "周报" });
    assert.deepEqual([skillPlaceholders(copy.fields.body), copy.replacements], [["~~project tracker"], {}]);
    assert.deepEqual(await h.mine(), [], "reading a source writes nothing");
    const replacements = { "~~project tracker": "Linear" };
    const saved = await h.save({ scope: "project", fields: { ...copy.fields, body: copy.fields.body.replace("~~project tracker", "Linear") }, lineage: { source: copy.source, replacements } });
    const own = () => h.mine().then(rows => rows.find(row => row.ref.skill_id === saved.skill_id)!);
    assert.deepEqual((await own()).based_on, { source: copy.source });

    // When the source package updates, the copy stays as it is; reading its source still replays the copy's replacements (versionless: no newer_version / default_updated nag).
    await h.install(contentBundle(publisher, { pluginId, version: "2.0.0", compatibleFrom: ["1.0.0"],
      skills: [{ id: "weekly", version: 2, name: "周报", applies_to: "assistant", body: "# 周报\n\n把进展记进 ~~project tracker，再按负责人分组。\n" }] }));
    assert.deepEqual((await own()).based_on, { source: copy.source });
    assert.doesNotMatch((await h.call<{ body: string }>(h.person, skillAuthoringActions.read, { ref: (await own()).ref })).body, /再按负责人分组/u, "the copy in use is not changed");
    const kit = await h.call<{ entries: Array<{ entry_id: string; version: { label: string; change?: unknown } }> }>(h.person, { capability_id: "skills.kit.report" }, {});
    const reported = kit.entries.find(item => item.entry_id.endsWith(`/${saved.skill_id}`));
    assert.equal(reported?.version.label, "");
    assert.equal(reported?.version.change, undefined);
    const incoming = await h.call<SkillSourceFields>(h.person, skillWorkshopActions.readSource, { scope: "project", skill_id: saved.skill_id });
    assert.match(incoming.fields.body, /记进 Linear，再按负责人分组/u);
    assert.deepEqual(incoming.replacements, replacements);
    await assert.rejects(h.call(h.person, skillWorkshopActions.readSource, { scope: "project", skill_id: saved.skill_id, ref: general.ref }), refused("skills.authored_invalid"));
    await assert.rejects(h.call(h.person, skillWorkshopActions.readSource, { scope: "project" }), refused("skills.authored_invalid"));

    const brought = await h.save({ scope: "project", skill_id: saved.skill_id, fields: incoming.fields, lineage: { source: incoming.source, replacements: incoming.replacements } });
    assert.equal(brought.skill_id, saved.skill_id);
    assert.deepEqual((await own()).based_on, { source: incoming.source });
    assert.match((await h.call<{ body: string }>(h.person, skillAuthoringActions.read, { ref: (await own()).ref })).body, /记进 Linear，再按负责人分组/u);

    // Removing the copy forgets its source and its known answers.
    await h.call(h.person, skillWorkshopActions.putCase, { scope: "project", skill_id: saved.skill_id, ...KNOWN });
    homeAgentDefinitions(h.home).skillCases.forgetSkill(DEMO_PROJECT_ID, saved.skill_id);
    assert.equal(homeAgentDefinitions(h.home).skillCases.lineageOf(DEMO_PROJECT_ID, saved.skill_id), undefined);
    assert.deepEqual(await h.cases(saved.skill_id), []);
  } finally { await h.close(); }
});

test("QEA-107 a known answer is written only while its Skill is still there: the owner is rechecked inside the write, so a removed Skill gets no orphan answer", sandboxTimeout, async () => {
  const h = await harness(null);
  try {
    const first = await h.save({ scope: "project", fields: fields("周报整理") });
    const store = homeAgentDefinitions(h.home).skillCases, owner = `skill:${DEMO_PROJECT_ID}/${first.skill_id}`;
    // A removal through the settings door waits for a write already under way (the action service runs them one at a time); the store
    // still checks the owner in the same transaction as the write, so a Skill gone by then leaves nothing behind.
    assert.throws(() => store.putCase(owner, KNOWN, undefined, () => { throw new ActionError("skills.authored_unknown", "gone", { text_key: "" }); }), refused("skills.authored_unknown"));
    assert.deepEqual(store.cases(owner), [], "nothing is written when the owner is gone");
    await h.mine();
    await h.post("skills/authored/remove", { scope: "project", skill_id: first.skill_id });
    await assert.rejects(h.call(h.person, skillWorkshopActions.putCase, { scope: "project", skill_id: first.skill_id, ...KNOWN }), refused("skills.authored_unknown"));
    assert.deepEqual(store.cases(owner), [], "no answer is left for the removed Skill");
  } finally { await h.close(); }
});

test("PWA-14 「告诉助理怎么改」 returns the rewritten fields whole and saves nothing; an answer that is no Skill is kept as it came with the form unchanged; a Home without a text model is refused", sandboxTimeout, async () => {
  const answers: string[] = [];
  const model = modelDouble(() => answers.shift() ?? "");
  const h = await harness(model);
  try {
    const before = fields("周报  整理", { body: "# 周报\r\n\r\n  按负责人分组。\r\n", when_not_to_use: "周末\r\n  临时报告", argument_hint: "哪一周" });
    answers.push(JSON.stringify({ name: before.name, description: "用户要整理周报时使用。", applies_to: "nobody", body: "# 周报整理\r\n\r\n按负责人分组。" }));
    const revised = await h.call<SkillFieldsProposal>(h.person, skillWorkshopActions.revise, { scope: "project", fields: before, instruction: "按负责人分组" });
    assert.deepEqual(revised, { ...before, truncated: false, description: "用户要整理周报时使用。", body: "# 周报整理\n\n按负责人分组。" });
    assert.ok(model.calls[0]!.prompt.includes("按负责人分组"));
    assert.deepEqual(await h.mine(), [], "a revision is handed back to the form and saves nothing");
    const description = "用于整理每周进展。";
    answers.push(JSON.stringify({ description }));
    assert.deepEqual(await h.call<SkillFieldsProposal>(h.person, skillWorkshopActions.revise,
      { scope: "project", fields: before, instruction: "只改说明" }), { ...before, truncated: false, description }, "every omitted field keeps the person's input");
    // Decision 70, D-34: the answer that came back is kept. Nothing is cut to the form's limits (saving checks them), and an answer
    // that is not the fields as JSON leaves the form as it was and comes back as it came, marked.
    const longBody = "按负责人分组。\n".repeat(600);
    answers.push(JSON.stringify({ body: longBody }));
    const long = await h.call<SkillFieldsProposal>(h.person, skillWorkshopActions.revise, { scope: "project", fields: before, instruction: "写长一点" });
    assert.deepEqual([long.name, long.body, long.json_invalid], [before.name, longBody.trim(), undefined], "a long revision is not cut");
    for (const answer of [JSON.stringify({ description: true, body: "不该填入" }), '  可以这样改：\n{"body":"按负责人分组。"}\n你看呢？  ']) {
      answers.push(answer);
      assert.deepEqual(await h.call<SkillFieldsProposal>(h.person, skillWorkshopActions.revise, { scope: "project", fields: before, instruction: "随便" }),
        { ...before, truncated: false, json_invalid: true, answer });
    }
    assert.deepEqual(await h.mine(), [], "a kept answer still saves nothing");
  } finally { await h.close(); }
  const none = await harness(null);
  try {
    await assert.rejects(none.call(none.person, skillWorkshopActions.runTrial, { scope: "project", fields: fields("周报整理"), case: KNOWN }),
      refused("actions.model_required", undefined, "common.error.model-required"), "no text model says where to set one up");
    await assert.rejects(none.call(none.person, skillWorkshopActions.revise, { scope: "project", fields: fields("周报整理"), instruction: "改一下" }), refused("actions.model_required", undefined, "common.error.model-required"));
  } finally { await none.close(); }
});

test("SKP-11 replay uses stable duties with a different reply language in each locale and counts the assistant only on its own requests", sandboxTimeout, async () => {
  const model = modelDouble((prompt, judging) => judging ? judge(prompt) : "多言語");
  const system = new Set<string>();
  const h = await harness({ calls: model.calls, complete: async (prompt, options) => {
    await options?.beforeDispatch?.();
    if (!options?.structured) system.add(options!.system!);
    return model.complete(prompt, options);
  } });
  try {
    const register = homeAgentDefinitions(h.home).prompts;
    const duty = register.inForce("system:skills", "skills.trial.assistant").body;
    const form = fields("自分の名前", { applies_to: "both", body: "请保留原句。\n私の手順" });
    for (const locale of ["zh", "en", "ja"] as const) {
      model.calls.length = 0;
      await runWithLocale(locale, () => h.call({ ...h.person, locale }, skillWorkshopActions.runTrial, { scope: "project", fields: form, case: KNOWN }));
      const cells = model.calls.filter(row => !row.judging).map(row => trialData(row.prompt));
      assert.deepEqual(cells.map(row => row.role).sort(), [duty, codingManifest.summary].sort());
      for (const cell of cells) assert.deepEqual(cell.skill, { name: form.name, body: form.body });
    }
    assert.equal(system.size, 3);
    const used = register.uses("system:skills/skills.trial.assistant");
    assert.equal(used.length, 3);
    const calls = register.uses("system:skills/skills.trial");
    assert.equal(calls.length, 6);
    assert.ok(used.every(row => calls.some(call => call.call_id === row.call_id)));
  } finally { await h.close(); }
});

test("BL-1002 a saved CJK method larger than the settings transport reaches trial and revise intact only for its owner, scope and exact text", async t => {
  const seen: string[] = [];
  const f = await serveHomeRuntime(t, { completeText: async (text, options) => {
    await options?.beforeDispatch?.();
    if (options?.structured?.name === "skill_trial_judge") return judge(text);
    const { skill } = trialData(text);
    seen.push(skill.body);
    return "回答";
  } });
  const project = await f.project("Skill trial by reference");
  const post = (route: string, body: object) => f.request(`/projects/${project.project_id}/api/${route}`, { method: "POST", body });
  const body = "保持この行🌱\n".repeat(18_000) + "最後一行。";
  assert.ok(Buffer.byteLength(body) > 256 * 1024);
  const form = fields("長い手順", { body });
  const save = await post("plugin-trust/skills/authored/save", { scope: "project", fields: form });
  assert.equal(save.status, 200);
  const { skill_id } = await save.json() as SkillAuthoredSaveResult;
  const reference = { skill_id, sha256: createHash("sha256").update(body).digest("hex") };
  const trial = { scope: "project", skill_id, fields: { ...form, body: reference }, case: KNOWN };
  const revise = { scope: "project", fields: trial.fields, instruction: "原文を維持してください" };
  assert.equal((await post("skills/trial", trial)).status, 200);
  assert.equal((await post("skills/revise", revise)).status, 200);
  assert.deepEqual(seen, [body, body, body]);
  const updated = await post("plugin-trust/skills/authored/save", { scope: "project", skill_id, fields: { ...form, body: "new" } });
  assert.equal(updated.status, 200);
  const refusals: ReadonlyArray<{ label: string; route: string; payload: object; status: number; code: string; field?: string }> = [
    { label: "stale sha256 on skills/trial", route: "skills/trial", payload: trial, status: 400, code: "skills.authored_invalid", field: "body" },
    { label: "stale sha256 on skills/revise", route: "skills/revise", payload: revise, status: 400, code: "skills.authored_invalid", field: "body" },
    { label: "cross-scope home on skills/revise", route: "skills/revise", payload: { ...revise, scope: "home" }, status: 404, code: "skills.authored_unknown" },
    { label: "mismatched skill_id on skills/trial", route: "skills/trial", payload: { ...trial, skill_id: "different" }, status: 404, code: "skills.authored_unknown" },
  ];
  for (const { label, route, payload, status, code, field } of refusals) {
    const response = await post(route, payload);
    assert.equal(response.status, status, label);
    const errorBody = await response.json() as { code?: string; details?: { field?: string } };
    assert.equal(errorBody.code, code, label);
    if (field !== undefined) assert.equal(errorBody.details?.field, field, label);
  }
  assert.equal(seen.length, 3, "no model receives text from a different owner, scope or a save in another tab");
});

test("a concurrent save of a different Skill in the same package cannot discard a valid trial or revision", async t => {
  let duringReply: (() => Promise<void>) | undefined, replies = 0;
  const f = await serveHomeRuntime(t, { completeText: async (text, options) => {
    await options?.beforeDispatch?.();
    if (options?.structured?.name === "skill_trial_judge") return judge(text);
    const advance = duringReply;
    duringReply = undefined;
    if (advance) await advance();
    replies++;
    return "The answer is still available.";
  } });
  const project = await f.project("Same pack, independent skills");
  const post = (route: string, body: object) => f.request(`/projects/${project.project_id}/api/${route}`, { method: "POST", body });
  const save = async (input: SkillAuthoredSaveRequest) => {
    const result = await post("plugin-trust/skills/authored/save", input);
    assert.equal(result.status, 200);
    return await result.json() as SkillAuthoredSaveResult;
  };
  const original = fields("First method");
  const { skill_id } = await save({ scope: "project", fields: original });
  const saved = { ...original, body: { skill_id, sha256: createHash("sha256").update(original.body).digest("hex") } };
  let other: string | undefined;
  duringReply = async () => { other = (await save({ scope: "project", fields: fields("Other method") })).skill_id; };
  const revision = await post("skills/revise", { scope: "project", fields: saved, instruction: "Make it clearer" });
  assert.ok(other);
  assert.equal(revision.status, 200);
  assert.equal((await revision.json() as SkillFieldsProposal).answer, "The answer is still available.");
  duringReply = async () => { await save({ scope: "project", skill_id: other, fields: fields("Other method changed") }); };
  const trial = await post("skills/trial", { scope: "project", skill_id, fields: saved, case: KNOWN });
  assert.equal(trial.status, 200);
  assert.deepEqual((await trial.json() as SkillTrial).cells.map(cell => [cell.output, cell.verdict]),
    [["The answer is still available.", "match"], ["The answer is still available.", "match"]]);
  assert.equal(replies, 3);
});
