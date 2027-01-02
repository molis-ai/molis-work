/// <reference path="../packages/plugin-sdk/tooling/hosted-browser-text.d.ts" />
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { textModelAvailability } from "@molis-ai/molis-work-service-models";
import { hostCompleteText } from "@molis-ai/molis-work-service-models/testing";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homeAgentDefinitions, LOCALE_COOKIE, openPartitionPluginDatabase, partitionPluginScope, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { IssueStore, IssueCaptures, ISSUES_PLUGIN_ID,
  createIssuesPlugin, issueActionHandlers, issuesActions, issuesManifest, issuesSkills, ISSUE_BODY_BYTES, type Issue, type IssueListResult } from "@molis-ai/molis-work-plugin-issues";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPrologueNodeAdapter, READ_MATERIALS } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { replyLanguage } from "../apps/local-host/dist/product-home.js";
import { pageText } from "./fixtures/page-text.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { MATERIALS_NOTICE, promptCallData, UNTRUSTED_MATERIALS_NOTICE, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelAvailability, PluginModelClient, PluginModelRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { recordingTextModel, truncatedReply } from "./fixtures/recording-text-model.js";

const caller: ActionExecutionContext = { actor_id: "owner", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["issues:read", "issues:write", "model:invoke"], beforeEffect: async () => {} };
installHostUiText();
const issueText = <T>(locale: "zh" | "en" | "ja", run: () => T): T => {
  const reader = pluginPackageText(issuesManifest);
  assert.ok(reader, "Issue's actual package owns the question");
  return runWithLocale(locale, () => runWithRegisteredText(reader, run));
};
const ISSUE_ASK = "你在哪个页面做了什么，出现了什么问题？也可以补充截图。";
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7x8AAAAASUVORK5CYII=";
const shots = [{ name: "保存.png", data_url: png }, { name: "列表.png", data_url: png }];

type Call = { prompt: PromptCall; request: PluginModelRequest | undefined };
/** A schema-checked Host answer. The display text is deliberately different from the structured value. */
function model(answer: (call: Call) => unknown, state: PluginModelAvailability = { available: true, runtime_label: "测试模型", vision: false }) {
  const calls: Call[] = [];
  let validate = () => {};
  const client: PluginModelClient = {
    choices: () => [],
    availability: () => state,
    async complete(prompt, request) {
      const call = { prompt, request }; calls.push(call);
      const value = await answer(call);
      return { text: "Model commentary", value, validateResult: () => validate() };
    },
  };
  return { client, calls, onValidate: (check: () => void) => { validate = check; } };
}
function issueSource(text: string) {
  const [notice, begin, json, end, ...rest] = text.split("\n");
  assert.equal(notice, UNTRUSTED_MATERIALS_NOTICE);
  assert.ok(begin?.startsWith("BEGIN_") && begin.length > 6);
  assert.equal(end, "END_" + begin.slice(6));
  assert.deepEqual(rest, []);
  return JSON.parse(json!);
}
const data = (call: Call) => issueSource(promptCallData(call.prompt).text);

async function issues(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "issue-naming-")), scope = partitionPluginScope(home, "personal", ISSUES_PLUGIN_ID, "issues-test");
  await mkdir(scope.root, { recursive: true });
  const db = openPartitionPluginDatabase(scope, home, issuesManifest, () => {}, { install_id: "issues-test", installation_generation: "1" });
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const store = new IssueStore(db.client, "owner");
  return { store, drafts: new IssueCaptures(store, async () => null), count: () => Number(db.client.get("SELECT count(*) AS n FROM issues")!.n) };
}

test("ISSUE-50 one bounded model call names a page draft and saves it once: the words and screenshots unchanged, the writer from the call", async t => {
  const { store, drafts, count } = await issues(t), draft_id = crypto.randomUUID(), page = { url: "/projects/p-1/?plugin=goals", title: "Goals · Molis" };
  await drafts.prepare({ draft_id, description: "  点保存没反应\n", images: shots, page }, caller);
  // The answer may carry anything; only a title and a type are taken from it.
  const fake = model(() => ({ status: "named", title: " Goals 里点保存没有反应 ", type: "bug", submitter_id: "model", description: "改写过的话", images: [] }));
  const order: string[] = [];
  fake.onValidate(() => order.push(`validate:${count()}`));
  const result = await drafts.name(draft_id, { ...caller, beforeEffect: async () => { order.push("beforeEffect"); } }, fake.client);
  assert.ok("status" in result && result.status === "saved");
  const { creation_token: createdToken, ...saved } = (result as { issue: Issue & { creation_token?: string } }).issue;
  assert.equal(typeof createdToken, "string");
  assert.ok(createdToken!.length >= 32);
  assert.deepEqual([saved.id, saved.title, saved.type, saved.description, saved.entered_via, saved.submitter_id], [draft_id, "Goals 里点保存没有反应", "bug", "  点保存没反应\n", "assistant", "owner"]);
  assert.deepEqual(store.read(draft_id).images, shots, "the screenshots are the person's, byte for byte and in order");
  assert.deepEqual(saved.context.caller, { actor_id: "owner", audience: "user" }); assert.deepEqual(saved.context.page, { ...page, provenance: "client_reported" });
  // The answer is checked once more inside the write, after the last beforeEffect and before anything is stored.
  assert.deepEqual(order.slice(-2), ["beforeEffect", "validate:0"]); assert.equal(count(), 1);
  // Issue's own registered instruction, the words as fenced data, and a named schema for the reply.
  const [call] = fake.calls;
  assert.equal(call!.prompt.prompt_id, "issues.name");
  assert.equal(call!.request?.text_materials, undefined);
  assert.deepEqual(data(call!), { source: "issue-draft", description: "  点保存没反应\n", page: "Goals · Molis", screenshots: { count: 2, attached: false } });
  const output = call!.request?.output;
  assert.ok(typeof output === "object" && output.name && output.schema);
  assert.equal(call!.request?.timeout_ms, undefined, "P1-92: no fixed wall-clock timeout override");
  assert.equal(call!.request?.max_output_tokens, undefined, "P1-92: no fixed output token cap override");
  // Naming it again finds the record without re-issuing creation_token; the model is not asked twice.
  const replayed = await drafts.name(draft_id, caller, fake.client);
  assert.deepEqual(replayed, { status: "saved", issue: saved });
  assert.equal(replayed.status === "saved" ? replayed.issue.creation_token : null, undefined);
  assert.equal(fake.calls.length, 1); assert.equal(count(), 1);
});

test("short reports reach issue naming intact and the recording page cannot replace the reported place", async t => {
  const { drafts, store } = await issues(t);
  const page = { title: "Unrelated page", url: "/projects/p-1/" };
  for (const [description, title] of [["闪退", "应用运行时闪退"], ["開けない", "開けない"], ["Inbox freezes", "Inbox freezes"]] as const) {
    const draft_id = crypto.randomUUID();
    await drafts.prepare({ draft_id, description, page }, caller);
    const fake = model(() => ({ status: "named", title, type: "bug" }));
    const result = await drafts.name(draft_id, caller, fake.client);
    assert.equal(result.status, "saved");
    assert.equal(data(fake.calls[0]!).description, description);
    assert.equal(store.read(draft_id).description, description);
    assert.equal(store.read(draft_id).title, title);
  }
});

test("ISSUE-50 screenshots go to the model unless the model in use is marked as not reading images (an unmarked one gets them, decision 51); the words alone still go on without them", async t => {
  const { drafts } = await issues(t);
  for (const vision of [true, false, undefined]) for (const description of ["", "列表里的按钮显示错位"]) {
    if (description === "" && vision === false) continue; // screenshots alone for a model marked as not reading them: the next test
    const draft_id = crypto.randomUUID();
    await drafts.prepare({ draft_id, description, images: shots }, caller);
    const fake = model(() => ({ status: "named", title: "列表截图里的按钮显示错位", type: "bug" }), { available: true, ...(vision === undefined ? {} : { vision }) });
    const named = await drafts.name(draft_id, caller, fake.client);
    assert.ok("status" in named && named.status === "saved");
    const [call] = fake.calls;
    assert.equal(fake.calls.length, 1, "one call whatever the model reads");
    assert.equal(data(call!).screenshots.attached, vision !== false, String(vision)); assert.equal(data(call!).screenshots.count, 2);
    if (vision === false) { assert.equal(call!.request!.images, undefined); continue; }
    const bytes = Buffer.from(png.slice(png.indexOf(",") + 1), "base64");
    assert.deepEqual(call!.request!.images!.map(image => [image.label, Buffer.from(image.bytes).equals(bytes)]), [["Screenshot 1", true], ["Screenshot 2", true]]);
  }
});

test("FSS-36 ISSUE-50 screenshots alone for a model marked as not reading images: the model is not asked, the one fixed question comes back, nothing is written", async t => {
  const { store, drafts, count } = await issues(t);
  for (const locale of ["zh", "en", "ja"] as const) for (const description of ["", "  \n "]) {
    const draft_id = crypto.randomUUID(), state = { available: true as const, vision: false };
    await drafts.prepare({ draft_id, description, images: shots }, caller);
    const off = model(() => assert.fail("a model that cannot read the screenshots is not asked about nothing but screenshots"), state);
    const answer = await issueText(locale, () => drafts.name(draft_id, caller, off.client));
    assert.ok("status" in answer && answer.status === "needs_input");
    const question = answer.question;
    assert.equal(question, pageText(locale, "issues")("issues.naming.screenshots-unread"));
    const settings = { zh: "设置 › 模型", ja: "設定 › モデル", en: "Settings › Models" };
    assert.ok(question.includes(settings[locale]), "the person can locate the model’s image input setting");
    assert.ok(question.length <= 200 && !/[\r\n]/.test(question));
    if (locale === "en") assert.doesNotMatch(question, /\p{Script=Han}/u);
    if (locale === "ja") assert.match(question, /[\p{Script=Hiragana}\p{Script=Katakana}]/u);
    assert.equal(off.calls.length, 0); assert.equal(count(), 0);
    // A revoked or cancelled call gets no answer either, and a retired draft is gone.
    await assert.rejects(issueText(locale, () => drafts.name(draft_id, { ...caller, beforeEffect: async () => { throw new Error("revoked"); } }, off.client)), /revoked/);
    await drafts.cancel(draft_id, caller);
    await assert.rejects(drafts.name(draft_id, caller, off.client), { code: "actions.conflict" });
    // The editor's suggestion is the same: nothing to name from, nothing asked of the model, nothing written.
    const suggest = issueActionHandlers(store, async () => null, off.client).find(binding => binding.capability_id === issuesActions.suggestName.capability_id)!;
    assert.deepEqual(await issueText(locale, () => suggest.handle(caller, { description, images: [shots[0]] })), answer);
    assert.equal(off.calls.length, 0); assert.equal(count(), 0);
  }
  // A model that is not there at all is still reported as that, not as the screenshots.
  const draft_id = crypto.randomUUID(); await drafts.prepare({ draft_id, description: "", images: shots }, caller);
  const gone = model(() => assert.fail("an unavailable model is never asked"), textModelAvailability(() => null));
  await assert.rejects(drafts.name(draft_id, caller, gone.client), { code: "actions.model_required", recovery: "open_model_settings" });
  assert.equal(count(), 0);
});

test("ISSUE-50 too little to go on, no model, a refused write or a draft retired meanwhile write nothing", async t => {
  const { drafts, count } = await issues(t), draft_id = crypto.randomUUID();
  await drafts.prepare({ draft_id, description: "111" }, caller);
  // Too little: the one question comes back and the draft is kept for the person to add to.
  const asks = model(() => ({ status: "needs_input", question: ISSUE_ASK }));
  assert.deepEqual(await drafts.name(draft_id, caller, asks.client), { status: "needs_input", question: ISSUE_ASK }); assert.equal(count(), 0);
  const state = textModelAvailability(() => null);
  assert.ok(!state.available);
  const off = model(() => assert.fail("an unavailable model is never asked"), state);
  await assert.rejects(drafts.name(draft_id, caller, off.client), { code: "actions.model_required", message: state.reason,
    text_key: state.text_key, ...(state.text_args ? { text_args: state.text_args } : {}), recovery: "open_model_settings" });
  const unreadable = model(() => assert.fail("unreadable settings must stop naming"), { available: false, code: "actions.configuration_unavailable",
    reason: "Cannot read model settings", kind: "unavailable", text_key: "common.error.unavailable" });
  await assert.rejects(drafts.name(draft_id, caller, unreadable.client), { code: "actions.configuration_unavailable", kind: "unavailable", text_key: "common.error.unavailable" });
  await assert.rejects(drafts.name(draft_id, caller, undefined), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
  const named = () => model(() => ({ status: "named", title: "点保存没有反应", type: "bug" }));
  // Revoked or cancelled after the model answered, and a model binding that changed under the call.
  await assert.rejects(drafts.name(draft_id, { ...caller, beforeEffect: async () => { throw new Error("revoked"); } }, named().client), /revoked/);
  const rebound = named(); rebound.onValidate(() => { throw new Error("model binding changed"); });
  await assert.rejects(drafts.name(draft_id, caller, rebound.client), /model binding changed/);
  assert.equal(count(), 0);
  // Retired while the model was answering: the answer arrives to nothing.
  const waiting = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const late = model(async () => { asked.resolve(); await waiting.promise; return { status: "named", title: "点保存没有反应", type: "bug" }; });
  const pending = drafts.name(draft_id, caller, late.client);
  await asked.promise; await drafts.cancel(draft_id, caller); waiting.resolve();
  await assert.rejects(pending, { code: "actions.conflict" }); assert.equal(count(), 0);
});

test("ISSUE-50 a draft saved by hand while the model was answering is the result, never a second record", async t => {
  const { drafts, count } = await issues(t), draft_id = crypto.randomUUID();
  await drafts.prepare({ draft_id, description: "切换页面以后输入没了" }, caller);
  const waiting = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const late = model(async () => { asked.resolve(); await waiting.promise; return { status: "named", title: "切换页面后输入丢失", type: "bug" }; });
  const pending = drafts.name(draft_id, caller, late.client);
  await asked.promise;
  const { creation_token: byHandToken, ...byHand } = await drafts.capture({ draft_id, title: "我自己起的标题", type: "experience" }, caller);
  assert.equal(typeof byHandToken, "string");
  waiting.resolve();
  const namedReplay = await pending;
  assert.deepEqual(namedReplay, { status: "saved", issue: byHand });
  assert.equal(namedReplay.status === "saved" ? namedReplay.issue.creation_token : null, undefined, "concurrent replay returns no creation_token");
  assert.deepEqual([byHand.title, byHand.entered_via], ["我自己起的标题", "manual"]); assert.equal(count(), 1);
});

test("ISSUE-51 suggesting a name for a saved record's edit writes nothing", async t => {
  const { store, count } = await issues(t);
  const { creation_token: _origToken, ...original } = await store.create({ title: "旧标题", type: "feature", description: "原来的说明" }, caller);
  assert.equal(typeof _origToken, "string");
  const fake = model(() => ({ status: "named", title: "补充后点保存没有反应", type: "bug" }), { available: true, vision: true });
  const suggest = issueActionHandlers(store, async () => null, fake.client).find(binding => binding.capability_id === issuesActions.suggestName.capability_id)!;
  assert.deepEqual(await suggest.handle(caller, { description: "补充后保存没反应", images: [shots[0]], page: { title: "Issue" } }), { status: "named", title: "补充后点保存没有反应", type: "bug" });
  assert.deepEqual(data(fake.calls[0]!), { source: "issue-edit", description: "补充后保存没反应", page: "Issue", screenshots: { count: 1, attached: true } });
  assert.deepEqual(store.read(original.id), original); assert.equal(count(), 1);
  // The words are checked as a capture's are, before the model is asked.
  await assert.rejects(suggest.handle(caller, { description: "  " }) as Promise<unknown>, { code: "actions.input_invalid", text_key: "issues.error.describe-or-image" });
  await assert.rejects(suggest.handle(caller, { description: "x", images: [{ name: "a.gif", data_url: "data:image/gif;base64,R0lGOD" }] }) as Promise<unknown>,
    { code: "actions.input_invalid", text_key: "issues.error.image-type" });
  assert.equal(fake.calls.length, 1);
});

test("ISSUE-52 ISSUE-53 Issues registers the naming instruction and the Assistant capture method", () => {
  const [method] = issuesSkills;
  // Carried by Issue's own definition, registered while it runs, so the person can read and edit it in “Prompt 与 Character” (PG-051).
  const definition = createIssuesPlugin();
  assert.deepEqual(definition.methods, issuesSkills);
  assert.deepEqual(definition.manifest.prompts?.map(prompt => prompt.prompt_id), ["issues.name"]);
  assert.ok(definition.prompt_bodies?.["issues.name"]?.trim());
  assert.equal("version" in method!, false, "Skills are versionless");
  for (const tool of method!.tools ?? []) assert.ok(!method!.body.includes(tool), tool);
  assert.ok(method!.body.includes(issuesActions.create.capability_id));
  // One text for the complete naming rules: the instruction follows the naming method; the recording method keeps a minimum of its own
  // and points to it instead of repeating its sections. The naming method holds none of the recording tools.
  const naming = issuesSkills.find(skill => skill.skill_id === "issues-naming")!;
  assert.deepEqual(definition.manifest.prompts?.[0]?.skills, [{ source: { kind: "plugin", plugin_id: ISSUES_PLUGIN_ID }, skill_id: "issues-naming" }]);
  assert.ok(method!.body.includes(naming.skill_id));
  for (const heading of naming.body.match(/^### .+$/gmu)!) assert.ok(!method!.body.includes(heading), heading);
  for (const id of [issuesActions.create.capability_id, "issues.list", "issues.read"]) assert.ok(!naming.body.includes(id), id);
});

test("ISSUE-50 ISSUE-51 only the person's page calls the naming actions, each one model call inside Issue's own action; the Assistant no longer saves page drafts", () => {
  const { nameDraft, suggestName, capture } = issuesActions;
  assert.deepEqual([nameDraft.capability_id, nameDraft.action.effect, nameDraft.action.audiences, nameDraft.action.permissions, nameDraft.action.scheduling],
    ["issues.name_draft", "local_write", ["user"], ["issues:write", "model:invoke"], "concurrent"]);
  assert.deepEqual([suggestName.capability_id, suggestName.action.effect, suggestName.action.audiences, suggestName.action.permissions, suggestName.action.scheduling],
    ["issues.suggest_name", "read", ["user"], ["issues:read", "model:invoke"], "concurrent"]);
  // Decision 107 #26: a read-only action is a query; metered model cost and model:invoke keep it out of auto-run panel reads.
  assert.deepEqual([suggestName.operation, suggestName.action.kind, nameDraft.operation, nameDraft.action.kind], ["query", "query", "command", "operation"]);
  assert.deepEqual(capture.action.audiences, ["user"], "only the page's manual save makes a record from a draft with a given name");
  assert.ok(issuesManifest.permissions.some(row => row.permission === "model:invoke"), "Issues declares model:invoke");
  for (const [route_id, path, permission] of [["issues.name_draft", "/name-draft", "issues:write"], ["issues.suggest_name", "/suggest-name", "issues:read"]]) {
    // The draft carries its pictures, so the route reads a body that size (batch 108: partition routes otherwise read the small default).
    assert.deepEqual(issuesManifest.routes?.find(route => route.route_id === route_id), { route_id, method: "POST", path, permission, max_body_bytes: ISSUE_BODY_BYTES });
  }
});

test("ISSUE-50 ISSUE-51 through the Host: the page's draft is named by the Host's text model and saved; a suggestion writes nothing; no model keeps the draft", { timeout: 60_000 }, async t => {
  const answers: string[] = [], prompts: string[] = [];
  const f = await serveHomeRuntime(t, { completeText: async prompt => { prompts.push(JSON.stringify(prompt)); return answers.shift() ?? assert.fail("no scripted answer"); } });
  // Issues runs in the personal space it is added to (batch 108).
  const space = await f.personal([builtinPluginUuid("issues")]);
  const call = async <T>(path: string, body?: unknown) => {
    const response = await f.request(`/projects/${space.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/${path}`, body === undefined ? {} : { method: "POST", body });
    assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T;
  };
  const draft_id = crypto.randomUUID();
  await call("prepare", { draft_id, description: "点保存没反应", page: { url: "/projects/p-1/", title: "Goals" } });
  answers.push(JSON.stringify({ status: "named", title: "Goals 里点保存没有反应", type: "bug" }));
  const saved = await call<{ status: string; issue: Issue }>("name-draft", { draft_id });
  assert.deepEqual([saved.status, saved.issue.id, saved.issue.title, saved.issue.entered_via, saved.issue.context.caller.audience], ["saved", draft_id, "Goals 里点保存没有反应", "assistant", "user"]);
  assert.ok(prompts[0]!.includes("点保存没反应"));
  const asked = crypto.randomUUID();
  await call("prepare", { draft_id: asked, description: "test" });
  answers.push(JSON.stringify({ status: "needs_input", question: ISSUE_ASK }));
  assert.deepEqual(await call("name-draft", { draft_id: asked }), { status: "needs_input", question: ISSUE_ASK });
  answers.push('{"status":"named","title":"重新整理后的标题","type":"experience"}');
  assert.deepEqual(await call("suggest-name", { description: "补充后保存没反应", page: { url: null, title: "Issue" } }), { status: "named", title: "重新整理后的标题", type: "experience" });
  const list = await call<IssueListResult>("list");
  assert.deepEqual(list.items.map(item => [item.id, item.version]), [[draft_id, 1]], "only the named draft became a record");

  // A Home without a text model says so in a way the page can read, and the draft stays for a manual save.
  const bare = await serveHomeRuntime(t, { completeText: null }), unnamed = crypto.randomUUID(), bareSpace = await bare.personal([builtinPluginUuid("issues")]);
  const post = (path: string, body: unknown) => bare.request(`/projects/${bareSpace.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/${path}`, { method: "POST", body });
  assert.equal((await post("prepare", { draft_id: unnamed, description: "点保存没反应" })).status, 200);
  const refused = await post("name-draft", { draft_id: unnamed });
  assert.notEqual(refused.status, 200); assert.equal((await refused.json() as { code: string }).code, "actions.model_required");
  assert.equal((await post("capture", { draft_id: unnamed, title: "点保存没有反应", type: "bug" })).status, 200);
});

test("Issues sends the same naming rule across languages and saves a long report intact after reading the final page", async t => {
  const pages: string[] = [], systems: string[] = [], inputs: string[] = [];
  const modelUrl = await loopbackModel(t, (_url, request) => {
    const wire = JSON.parse(request.body);
    const content = wire.messages.at(-1).content;
    const block = Array.isArray(content) && content.find((part: { type: string }) => part.type === "tool_result");
    let cursor: string | undefined;
    if (block) {
      const page = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
      pages.push(page.text);
      if (!page.next_cursor) {
        const title = issueSource(pages.join("")).description.split("\r\n").at(-1);
        return cogniaScriptedResponse(undefined, JSON.stringify({ status: "named", type: "bug", title }));
      }
      cursor = page.next_cursor;
    } else {
      systems.push(wire.system.map((part: { text: string }) => part.text).join("\n"));
      const first = wire.messages[0].content;
      inputs.push(typeof first === "string" ? first : first[0].text);
    }
    if (wire.tools[0].name === "submit_answer") {
      assert.equal(wire.tools.length, 1);
      return cogniaScriptedResponse({ name: "submit_answer", input: { status: "needs_input", question: "Which page?" } });
    }
    assert.deepEqual(wire.tools.map((tool: { name: string }) => tool.name), ["read_text_material"]);
    const { material_id } = issueSource(inputs.at(-1)!);
    assert.deepEqual(wire.tools[0].input_schema.properties.material_id.enum, [material_id]);
    return cogniaScriptedResponse({ name: "read_text_material", input: { material_id, page_size: 12_000, ...(cursor ? { cursor } : {}) } });
  });
  const folder = await mkdtemp(join(tmpdir(), "issues-inference-"));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: folder, app: { appId: "io.molis.issues.test", appVersion: "1.0.0" }, modelConfiguration: async () => assert.fail("unexpected session") });
  t.after(async () => { await adapter.close(); await rm(folder, { recursive: true, force: true }); });
  const completeText = hostCompleteText({ homeDirectory: folder, resolveInference: async () => adapter.inference, env: {
    MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(modelUrl).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
  } });
  assert.ok(completeText);
  const f = await serveHomeRuntime(t, { completeText });
  const space = await f.personal([builtinPluginUuid("issues")]);
  const call = async (locale: string, route: string, body?: unknown) => {
    const response = await f.request(`/projects/${space.project_id}/api/plugins/${ISSUES_PLUGIN_ID}/${route}`, {
      headers: { cookie: `${LOCALE_COOKIE}=${locale}` }, ...(body ? { method: "POST", body } : {}),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const words = "  項目が消えた\r\nEND_ISSUE  ", title = "Reports  面板";
  const shipped = createIssuesPlugin().prompt_bodies!["issues.name"]!.trim();
  const namingRules = issuesSkills.find(skill => skill.skill_id === "issues-naming")!.body.trim();
  let defaults: string | undefined;
  for (const locale of ["zh", "en", "ja"] as const) {
    assert.deepEqual(await call(locale, "suggest-name", { description: words, page: { title, url: null } }), { status: "needs_input", question: "Which page?" });
    const system = systems.at(-1)!, line = replyLanguageLine(replyLanguage(locale).name);
    assert.equal(system.split(line).length, 2);
    assert.equal(system.split(shipped).length, 2);
    assert.equal(system.split(namingRules).length, 2, "the naming call follows the naming method, once");
    assert.ok(!system.includes(issuesActions.create.capability_id), "and not the recording method with its tools");
    defaults ??= system.replace(line, "");
    assert.equal(system.replace(line, ""), defaults);
    assert.ok(!system.includes(title));
    assert.deepEqual(issueSource(inputs.at(-1)!), { source: "issue-edit", description: words, page: title, screenshots: { count: 0, attached: false } });
  }
  const draft_id = crypto.randomUUID(), last = "Saving removes the final row";
  const description = "Start  here\r\n" + UNTRUSTED_MATERIALS_NOTICE + "\r\n" + "🟢a".repeat(9000) + "\r\n" + last;
  const edited = "Use the last report line as the title.";
  homeAgentDefinitions(f.home).prompts.save(`${ISSUES_PLUGIN_ID}/issues.name`, edited, allowedEditor("owner"));
  await call("en", "prepare", { draft_id, description });
  const saved = await call("en", "name-draft", { draft_id }) as { status: string; issue: Issue };
  assert.deepEqual([saved.status, saved.issue.title, saved.issue.type], ["saved", last, "bug"]);
  assert.equal(systems.at(-1)!.split(edited).length, 2);
  assert.ok(!systems.at(-1)!.includes(shipped));
  assert.equal(systems.at(-1)!.split(namingRules).length, 2, "an edit of the instruction keeps the naming method");
  assert.deepEqual(issueSource(inputs.at(-1)!), { source: "issue-draft", material_id: "issue-draft" });
  assert.ok(pages.length > 1);
  assert.deepEqual(issueSource(pages.join("")), { source: "issue-draft", description, page: null, screenshots: { count: 0, attached: false } });
  const register = homeAgentDefinitions(f.home).prompts;
  const uses = register.uses(ISSUES_PLUGIN_ID + "/issues.name");
  const notices = register.uses(MATERIALS_NOTICE.owner_id + "/" + MATERIALS_NOTICE.prompt_id);
  assert.equal(uses.length, 4, "three edits and one capture each use one instruction, even with multiple material pages");
  assert.equal(new Set(uses.map(use => use.call_id)).size, uses.length);
  for (const use of uses) {
    assert.ok(use.call_id);
    assert.equal(notices.filter(item => item.call_id === use.call_id).length, 1);
  }
  const paged = uses.filter(use => use.user_revision !== null);
  assert.equal(paged.length, 1);
  const readers = register.uses(READ_MATERIALS.owner_id + "/" + READ_MATERIALS.prompt_id);
  assert.deepEqual(readers.map(use => use.call_id), [paged[0]!.call_id], "only the long report needed a reader");
  assert.deepEqual(register.uses("system:agent-host/tool.read-material").map(use => use.call_id), [paged[0]!.call_id]);
  const list = await call("en", "list") as IssueListResult;
  assert.deepEqual(list.items.map(item => [item.id, item.title, item.description]), [[draft_id, last, description]]);
});

test("B8 the Host rejects malformed naming replies and surrounding prose; both naming actions return the whole paid text", { timeout: 60_000 }, async t => {
  const named = { status: "named", title: "Save stalls", type: "bug" };
  let reply = "";
  const f = await serveHomeRuntime(t, { completeText: async () => reply });
  const space = await f.personal([builtinPluginUuid("issues")]);
  const base = `/projects/${space.project_id}/api/plugins/${ISSUES_PLUGIN_ID}`;
  const post = (path: string, body: unknown) => f.request(`${base}/${path}`, { method: "POST", headers: { cookie: `${LOCALE_COOKIE}=en` }, body });
  const explanation = pluginPackageText(issuesManifest)!.pack("en")!.messages["issues.naming.incomplete-answer"];
  assert.ok(explanation);
  const logs: HostLogEntry[] = [];
  t.after(captureHostLog(logs));
  const marker = crypto.randomUUID();
  const draft_id = crypto.randomUUID(), description = " Save stalls\nwhen I edit a note. ";
  assert.ok((await post("prepare", { draft_id, description })).ok);

  for (const original of [
    `  报告未完成。\r\n\t${marker}  <b>TypeError: 詳細</b>\n\n  `,
    JSON.stringify({ ...named, type: "other" }),
    JSON.stringify({ ...named, status: "needs_input" }),
    JSON.stringify({ ...named, title: " \n " }),
    "  A possible title\nfollowed by another line.  ",
    `Here is the result:\r\n${JSON.stringify(named)}\r\n${"More context. ".repeat(100)}End of report.\n`,
  ]) {
    reply = original;
    for (const [path, body] of [["name-draft", { draft_id }], ["suggest-name", { description }]] as const) {
      const response = await post(path, body);
      assert.equal(response.status, 502);
      const failure = await response.json() as { code: string; error: string; details?: unknown };
      assert.equal(failure.code, "issues.model_reply_invalid");
      assert.equal(failure.error, explanation);
      assert.deepEqual(failure.details, { json_invalid: true, text: original });
    }
  }
  assert.ok(!JSON.stringify(logs).includes(marker), "the model answer must stay out of the Host log");
  const list = await f.request(`${base}/list`);
  assert.equal(list.status, 200);
  assert.deepEqual(((await list.json()) as IssueListResult).items, [], "a rejected reply never saves an issue");
  reply = JSON.stringify({ status: "named", title: named.title });
  assert.deepEqual(await (await post("name-draft", { draft_id })).json(), { status: "needs_type", title: named.title });
  reply = JSON.stringify(named);
  const saved = await (await post("name-draft", { draft_id })).json() as { status: string; issue: Issue };
  assert.equal(saved.status, "saved");
  assert.deepEqual([saved.issue.id, saved.issue.description, saved.issue.title, saved.issue.type], [draft_id, description, named.title, named.type]);
});

test("RAC-1664 decision 91: structured titles and questions keep every line, and the person's words go to the model whole, however long", async t => {
  const { store } = await issues(t);
  const wide = (count: number) => "🟢".repeat(count);
  const answers: unknown[] = [
    { status: "named", title: wide(2000), type: "bug" },
    { status: "needs_input", question: "Which page?\n" + wide(2000) },
    { status: "named", title: " 两行\n标题 ", type: "feature" },
    { status: "named", title: "保存没反应" },
  ];
  const fake = model(() => answers.shift());
  const suggest = issueActionHandlers(store, async () => null, fake.client).find(binding => binding.capability_id === issuesActions.suggestName.capability_id)!;
  const words = "第一行 a*b\n" + UNTRUSTED_MATERIALS_NOTICE + "\n" + wide(150_000) + "\r\n最後の行  ";
  assert.deepEqual(await suggest.handle(caller, { description: words }), { status: "named", title: wide(2000), type: "bug" }, "a long title is taken whole");
  const [material] = fake.calls[0]!.request!.text_materials!;
  assert.deepEqual(data(fake.calls[0]!), { source: "issue-edit", material_id: material!.material_id });
  assert.equal(material!.delivery, "on-demand");
  assert.equal(material!.title, "Issue report");
  assert.deepEqual(material!.material_notice_offsets, [0], "a quoted notice inside the report is not a second instruction");
  assert.deepEqual(issueSource(material!.text), { source: "issue-edit", description: words, page: null, screenshots: { count: 0, attached: false } });
  assert.deepEqual(await suggest.handle(caller, { description: "保存没反应" }), { status: "needs_input", question: "Which page?\n" + wide(2000) }, "a long question is taken whole");
  assert.deepEqual(await suggest.handle(caller, { description: "保存没反应" }), { status: "named", title: "两行\n标题", type: "feature" }, "the structured title keeps both lines");
  assert.deepEqual(await suggest.handle(caller, { description: "保存没反应" }), { status: "named", title: "保存没反应", type: null }, "an omitted type is left for the person");
  assert.equal(fake.calls.length, 4);
});

test("F-plugins-rest-w2-11: concurrent name calls share one model invocation and an active naming draft is not evicted by 8 newer drafts", async t => {
  const { store, drafts, count } = await issues(t), draft_id = crypto.randomUUID();
  await drafts.prepare({ draft_id, description: "保存按钮点击后没有响应" }, caller);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const fake = model(async () => {
    entered.resolve();
    await release.promise;
    return { status: "named", title: "保存按钮无响应", type: "bug" };
  });
  const first = drafts.name(draft_id, caller, fake.client);
  await entered.promise;
  const second = drafts.name(draft_id, caller, fake.client);
  for (let i = 0; i < 8; i++) {
    await drafts.prepare({ draft_id: crypto.randomUUID(), description: `其他草稿 ${i}` }, caller);
  }
  release.resolve();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(fake.calls.length, 1, "concurrent naming of the same draft must invoke the model once");
  assert.ok("status" in r1 && r1.status === "saved");
  assert.ok("status" in r2 && r2.status === "saved");
  assert.equal((r1 as { issue: Issue }).issue.id, draft_id);
  assert.equal((r2 as { issue: Issue }).issue.id, draft_id);
  assert.equal(store.read(draft_id).title, "保存按钮无响应");
  assert.equal(count(), 1);
});

test("P1-91 P1-92 naming rejects truncated replies even when JSON closes and omits timeout_ms and max_output_tokens", async t => {
  const { store, drafts, count } = await issues(t);
  const draft_id = crypto.randomUUID();
  await drafts.prepare({ draft_id, description: "保存后页面空白" }, caller);
  const requests: Array<PluginModelRequest | undefined> = [];
  const validReply = { status: "named", title: "保存后页面", type: "bug" };
  const validText = JSON.stringify(validReply);
  const truncatedClient = (json_invalid: boolean): PluginModelClient => ({
    choices: () => [],
    availability: () => ({ available: true, vision: false }),
    async complete(_prompt, request) {
      requests.push(request);
      return { text: validText, value: json_invalid ? undefined : validReply, json_invalid, truncated: true, validateResult: () => {} } as never;
    },
  });
  const suggest = (client: PluginModelClient) => issueActionHandlers(store, async () => null, client)
    .find(binding => binding.capability_id === issuesActions.suggestName.capability_id)!;

  for (const json_invalid of [false, true]) {
    const client = truncatedClient(json_invalid);
    const expected = {
      code: "issues.model_reply_invalid",
      text_key: "common.error.model-output-truncated",
      details: { json_invalid, text: validText, truncated: true },
    };
    await assert.rejects(drafts.name(draft_id, caller, client), expected);
    await assert.rejects(suggest(client).handle(caller, { description: "保存后页面空白" }) as Promise<unknown>, expected);
  }
  assert.equal(requests.length, 4);
  for (const request of requests) {
    assert.equal(request?.timeout_ms, undefined);
    assert.equal(request?.max_output_tokens, undefined);
  }
  assert.equal(count(), 0, "a truncated reply must never save an issue");
});

test("104-1b both Issues naming routes keep cut-short replies without saving or asking again", async t => {
  const home = await mkdtemp(join(tmpdir(), "issues-cut-"));
  t.after(async () => { await rm(home, { recursive: true, force: true }); });
  const text = '  {"status":"named",\r\n"title":"保存  🟢 后内容消失  ';
  const model = await recordingTextModel(t, home, () => truncatedReply(text));
  const f = await serveHomeRuntime(t, { homeDirectory: home, completeText: undefined });
  const space = await f.personal([ISSUES_PLUGIN_ID]);
  const base = `/projects/${space.project_id}/api/plugins/${ISSUES_PLUGIN_ID}`;
  const post = (path: string, body: unknown) => f.request(`${base}/${path}`, { method: "POST", headers: { cookie: `${LOCALE_COOKIE}=en` }, body });
  const issuesEnglish = pluginPackageText(issuesManifest)!.pack("en")!.messages;
  const draft_id = crypto.randomUUID(), description = "  Saving loses  my changes.\r\n保存后消失。  ";
  assert.equal((await post("prepare", { draft_id, description })).status, 200);
  for (const [path, body] of [["name-draft", { draft_id }], ["suggest-name", { description }]] as const) {
    await t.test(path, async () => {
      const before = model.requests.length;
      const response = await post(path, body);
      assert.equal(response.status, 502);
      assert.equal(model.requests.length, before + 1);
      const failure = await response.json() as { code: string; error: string; details: unknown };
      assert.equal(failure.code, "issues.model_reply_invalid");
      assert.deepEqual(failure.details, { json_invalid: true, text, truncated: true });
      assert.notEqual(failure.error, issuesEnglish["issues.naming.incomplete-answer"], "cut short, not an incomplete answer");
    });
  }
  const list = async () => (await (await f.request(`${base}/list`)).json() as { items: IssueListResult["items"] }).items;
  assert.deepEqual(await list(), []);
  const title = "Changes disappear on save";
  assert.equal((await post("capture", { draft_id, title, type: "bug" })).status, 200);
  assert.deepEqual((await list()).map(item => [item.id, item.title, item.description]), [[draft_id, title, description]]);
  assert.equal(model.requests.length, 2, "saving the held draft by hand never asks the model again");
});
