import assert from "node:assert/strict";
import { isAssetUuid } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { SKILL_AUTHORED_PLUGIN_UUIDS, SKILLS_PERMISSIONS, skillAuthoringActions, skillCatalogActions, type SkillAuthoredFields, type SkillAuthoredSaveResult, type SkillAuthoredSource,
  type SkillCatalogEntry, type SkillFieldsProposal, type SkillScope } from "@molis-ai/molis-work-contracts/services/skills";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, PLUGIN_INSTALL_PERMISSIONS, handlePluginTrustHttp, homeAgentDefinitions, molisWorkHostProjectReference, pluginInstallActions, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { contentBundle } from "./fixtures/content-package.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { caller } from "./fixtures/installed-package-host.js";

// S-skill-authoring. Batch 41, 41-2 (specs/prologue-strategies/skill.md §10, 定样 docs/design/skill-authoring 方案 B): the person writes Skills of their own in
// settings. A scope's own Skills are one locally authored content package installed through the one
// install path; a new Skill is `off` until the person says otherwise; saving a change is the Skill's next version and keeps every
// other Skill as it was; removing the last one takes the package off, through the project settings door (S-94). A draft is the text
// model's proposal for the form and writes nothing. Saving takes effect at once (decision 70): `/api/plugin-trust/skills/authored/save`.

const ref = (action: { capability_id: string }) => ({ capability_id: action.capability_id });
const fields = (name: string, extra: Partial<SkillAuthoredFields> = {}): SkillAuthoredFields =>
  ({ name, description: `用户要${name}时使用。`, applies_to: "assistant", body: `# ${name}\n\n1. 先问清楚。\n2. 再动手。`, ...extra });
const refused = (code: string, field?: string) => (error: unknown) => error instanceof ActionError && error.code === code
  && (field === undefined || (error.details as { field?: string } | undefined)?.field === field);

async function harness(completeText: ((prompt: unknown) => Promise<string>) | null = null) {
  const base = await mkdtemp(join(tmpdir(), "molis-work-skill-authoring-")), home = join(base, "home");
  await mkdir(home);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: completeText as never });
  const databasePath = join(home, "project.sqlite"); seedDemoBoard(databasePath);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: DEMO_PROJECT_ID });
  const client = host.actionClient(reference);
  const person = { ...caller, permissions: [...SKILLS_PERMISSIONS, ...PLUGIN_INSTALL_PERMISSIONS, "model:invoke"], user_action: { source: "management" as const, conversation_ref: "41-2:authoring", message_ref: "41-2:save" } };
  // The page's own routes: saving, drafting and removing go through `/api/plugin-trust/skills/authored/*`, removing under the settings
  // door's entry.
  const server: Server = createServer((request, response) => {
    handlePluginTrustHttp(request, response, new URL(request.url ?? "/", "http://127.0.0.1"), { localHost: host, projectRef: reference })
      .then(handled => { if (!handled) { response.statusCode = 404; response.end(); } }, error => { response.statusCode = 500; response.end(String(error)); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const post = async <Result>(route: "save" | "draft" | "remove", input: object): Promise<Result> => {
    const text = await new Promise<string>((resolve, reject) => {
      const sent = httpRequest(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugin-trust/skills/authored/${route}`, { method: "POST", headers: { "content-type": "application/json" } }, response => {
        const chunks: Buffer[] = []; response.on("data", chunk => chunks.push(chunk)); response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); response.on("error", reject);
      });
      sent.on("error", reject); sent.end(JSON.stringify(input));
    });
    const body = JSON.parse(text) as Result | { error: string; code: string; details?: unknown };
    if (body && typeof body === "object" && "code" in body) throw new ActionError(body.code, body.error, { text_key: "", details: body.details as never });
    return body as Result;
  };
  const mine = async () => (await client.invoke(person, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.filter(skill => skill.pack.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.project);
  const source = (entry: SkillCatalogEntry) => client.invoke(person, ref(skillAuthoringActions.read), { ref: entry.ref }) as Promise<SkillAuthoredSource>;
  const installed = async () => (await client.invoke(person, ref(pluginInstallActions.installed), {}) as { plugins: Array<{ plugin_id: string }> }).plugins.filter(row => row.plugin_id === SKILL_AUTHORED_PLUGIN_UUIDS.project);
  /** Writing a Skill as the page does: a new one or one of one's own, with these fields, saved. */
  const save = async <Result = SkillAuthoredSaveResult>(input: SkillAuthoredFields & { scope: SkillScope; skill_id?: string }): Promise<Result> => {
    const { scope, skill_id, ...written } = input;
    return post<Result>("save", { scope, ...(skill_id ? { skill_id } : {}), fields: written });
  };
  return { client, person, post, save, mine, source, installed, reference, host, home,
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await host.close(); await rm(base, { recursive: true, force: true }); } };
}

test("SKL-41-2-AU-01 a Skill the person writes is in use once saved (user decision 12-05), from this machine, readable back as written; saving replaces latest in place, same-name Skills are allowed with distinct UUIDs, and an empty field is refused", { timeout: 90_000 }, async () => {
  const h = await harness();
  try {
    const first = await h.save({ ...fields("周报整理", { when_not_to_use: "只是闲聊时不用。", argument_hint: "哪一周" }), scope: "project" });
    assert.equal(first.plugin_id, SKILL_AUTHORED_PLUGIN_UUIDS.project);
    assert.ok(isAssetUuid(first.skill_id), "a new authored Skill receives a UUID");
    const [entry] = await h.mine();
    assert.ok(entry);
    assert.deepEqual([entry.name, entry.state, entry.applies_to, entry.pack.authored_here], ["周报整理", "auto", "assistant", true]);
    const read = await h.source(entry);
    assert.deepEqual({ name: read.name, description: read.description, when_not_to_use: read.when_not_to_use, argument_hint: read.argument_hint, applies_to: read.applies_to, body: read.body, mine: read.mine, scope: read.scope },
      { ...fields("周报整理"), when_not_to_use: "只是闲聊时不用。", argument_hint: "哪一周", mine: true, scope: "project" });

    const second = await h.save({ ...fields("Meeting notes"), scope: "project" });
    assert.ok(isAssetUuid(second.skill_id));
    assert.notEqual(second.skill_id, first.skill_id);

    // The person switches the first off; saving a change keeps that choice and replaces the body in place (versionless, decision 70).
    const off = await h.client.invoke(h.person, ref(skillCatalogActions.setState), { scope: "project", install_id: entry.ref.install_id, skill_id: first.skill_id, state: "off" }) as SkillCatalogEntry;
    assert.equal(off.state, "off");
    const changed = await h.save({ ...fields("周报整理", { body: "改过的做法。" }), scope: "project", skill_id: first.skill_id });
    assert.equal(changed.skill_id, first.skill_id);
    const after = await h.mine();
    assert.deepEqual(after.map(skill => [skill.ref.skill_id, skill.state]).sort(), [[second.skill_id, "auto"], [first.skill_id, "off"]].sort());
    assert.equal((await h.source(after.find(skill => skill.ref.skill_id === first.skill_id)!)).body, "改过的做法。");
    assert.equal((await h.installed()).length, 1, "one package holds the scope's own Skills");

    // Decision 70: same-name Skills are allowed and identified by unique UUID.
    const sameName = await h.save({ ...fields("Meeting notes", { body: "另一份同名技能做法。" }), scope: "project" });
    assert.ok(isAssetUuid(sameName.skill_id));
    assert.notEqual(sameName.skill_id, second.skill_id);
    assert.equal((await h.mine()).filter(skill => skill.name === "Meeting notes").length, 2, "two distinct Skills can share the same display name");

    await assert.rejects(h.save({ ...fields("空的", { body: "  \n " }), scope: "project" }), refused("skills.authored_invalid", "body"));
    // A7 / sweep-16: retired non-L5 line/text caps (>500 lines, >80 name, >500 when_not_to_use, >80 argument_hint) are accepted.
    const manyLines = await h.save({
      ...fields("名".repeat(120), {
        description: "说".repeat(1200),
        when_not_to_use: "不".repeat(600),
        argument_hint: "参".repeat(120),
        body: Array.from({ length: 505 }, () => "x").join("\n"),
      }),
      scope: "project",
    });
    assert.ok(isAssetUuid(manyLines.skill_id), "skills with >500 lines and long metadata save cleanly after A7");
    const original = "x".repeat(20_000) + "终";
    const saved = await h.save({ ...fields("超过旧预算", { body: original }), scope: "project" });
    assert.equal((await h.source((await h.mine()).find(skill => skill.ref.skill_id === saved.skill_id)!)).body, original);
    await assert.rejects(h.save({ ...fields("没有的"), scope: "project", skill_id: "nope" }), refused("skills.authored_unknown"));
    assert.equal((await h.source((await h.mine()).find(skill => skill.ref.skill_id === first.skill_id)!)).body, "改过的做法。", "a refused save leaves the package as it was");
  } finally { await h.close(); }
});

// UUID-07 covers rebuilding with another Skill still installed and after the last Skill is removed.
test("SKL-41-2-AU-02 B42-F06 B42-F07 B42-F08 removal takes only the settings door, and no Agent or plugin can write or remove one. A same-name rebuild has its own identity.", { timeout: 90_000 }, async () => {
  const h = await harness();
  try {
    const a = await h.save({ ...fields("alpha"), scope: "project" }), b = await h.save({ ...fields("beta"), scope: "project" });
    // Outside the settings door — the action called directly, even by the person — nothing is removed.
    await assert.rejects(h.client.invoke(h.person, ref(skillAuthoringActions.remove), { scope: "project", skill_id: a.skill_id }), refused("actions.forbidden"));
    // Every authored action is the person's alone: no Agent, plugin, workflow or MCP caller can save, remove or draft.
    for (const audience of ["agent", "plugin", "workflow", "mcp"] as const) {
      for (const [action, input] of [
        [skillAuthoringActions.save, { scope: "project", fields: fields("别人写的") }],
        [skillAuthoringActions.remove, { scope: "project", skill_id: a.skill_id }],
        [skillAuthoringActions.draft, { intent: "帮我写一个技能" }],
      ] as const) {
        await assert.rejects(h.client.invoke({ ...h.person, audience }, ref(action), input), { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" },
          `${action.capability_id} must be refused for ${audience}`);
      }
    }
    const before = await h.mine();
    assert.equal(before.length, 2);
    const old = before.find(skill => skill.ref.skill_id === a.skill_id)!;
    const uses = homeAgentDefinitions(h.home).skills;
    uses.recordUse({ ref: old.ref, name: old.name, scope_ref: DEMO_PROJECT_ID, caller: "assistant", at: new Date().toISOString() });
    assert.deepEqual((await h.mine()).find(skill => skill.ref.skill_id === a.skill_id)!.recent_uses, { assistant: 1 });

    assert.deepEqual(await h.post("remove", { scope: "project", skill_id: a.skill_id }), { skill_id: a.skill_id, remaining: 1 });
    assert.deepEqual((await h.mine()).map(skill => skill.ref.skill_id), [b.skill_id]);
    const written = fields("alpha", { body: "恢复的正文。" });
    const rebuilt = await h.save({ ...written, scope: "project" });
    const fresh = (await h.mine()).find(skill => skill.ref.skill_id === rebuilt.skill_id)!;
    assert.equal(fresh.ref.install_id, old.ref.install_id, "the other Skill kept the original installation in place");
    assert.notEqual(fresh.ref.skill_id, old.ref.skill_id);
    assert.equal("version" in (await h.source(fresh)), false);
    assert.equal(fresh.recent_uses, undefined);
    assert.deepEqual(uses.uses(old.ref.install_id, old.ref.skill_id).map(use => use.ref), [old.ref]);
    // A save that names the removed Skill is refused: it is gone, and the same name made a new Skill instead.
    await assert.rejects(h.save({ ...written, scope: "project", skill_id: a.skill_id }), refused("skills.authored_unknown"));
    assert.equal((await h.source(fresh)).body, written.body);

    await h.post("remove", { scope: "project", skill_id: rebuilt.skill_id });
    assert.deepEqual(await h.post("remove", { scope: "project", skill_id: b.skill_id }), { skill_id: b.skill_id, remaining: 0 });
    assert.deepEqual([await h.mine(), await h.installed()], [[], []]);
    await assert.rejects(h.post("remove", { scope: "project", skill_id: b.skill_id }), refused("skills.authored_unknown"));

    // After the package was taken off the person writes again: a new package, the Skill in use at once (user decision 12-05).
    const again = await h.save({ ...fields("alpha"), scope: "project" });
    assert.ok(![a.skill_id, rebuilt.skill_id].includes(again.skill_id));
    assert.deepEqual((await h.mine()).map(skill => [skill.name, skill.state]), [["alpha", "auto"]]);
  } finally { await h.close(); }
});

test("SKL-41-2-AU-03 a draft is the text model's proposal, kept whole, and writes nothing; an answer that is not the fields as JSON is kept as the body of an empty form; a Home with no text model is refused", { timeout: 90_000 }, async () => {
  const answers: string[] = [], prompts: string[] = [];
  const h = await harness(async prompt => { prompts.push(JSON.stringify(prompt)); return answers.shift() ?? ""; });
  try {
    answers.push(JSON.stringify({ name: "周报  整理", description: "用户要整理周报时使用。", when_not_to_use: "", applies_to: "nobody", body: "1. 收集。\r\n2. 汇总。" }));
    const draft = await h.post<SkillFieldsProposal>("draft", { intent: "帮我把一周的工作整理成周报" });
    assert.deepEqual(draft, { truncated: false, name: "周报 整理", description: "用户要整理周报时使用。", applies_to: "assistant", body: "1. 收集。\n2. 汇总。" });
    assert.ok(prompts[0]!.includes("帮我把一周的工作整理成周报"));
    assert.deepEqual(await h.mine(), [], "a draft writes nothing");

    // Decision 70, D-34: an answer that came back is the person's to look over. Nothing is cut to the form's limits (saving checks them),
    // a missing field stays empty for the person to fill, and an answer that is not the fields as JSON opens as the body, marked.
    const longName = "名".repeat(120), longBody = "行。\n".repeat(510) + "正".repeat(20_001);
    answers.push(JSON.stringify({ name: longName, description: "用户要写长文时使用。", applies_to: "assistant", body: longBody }));
    const long = await h.post<SkillFieldsProposal>("draft", { intent: "写长文" });
    assert.deepEqual([long.name, long.body], [longName, longBody.trim()], "the draft is not cut to the form's limits");
    answers.push(JSON.stringify({ name: "只有名字" }));
    assert.deepEqual(await h.post<SkillFieldsProposal>("draft", { intent: "随便" }), { truncated: false, name: "只有名字", description: "", applies_to: "assistant", body: "" });
    for (const answer of [JSON.stringify({ name: "周报", body: ["列出进度"] }), '  建议如下：\n{"name":"周报"}\n供你参考。  ']) {
      answers.push(answer);
      assert.deepEqual(await h.post<SkillFieldsProposal>("draft", { intent: "随便" }),
        { name: "", description: "", applies_to: "assistant", body: answer, truncated: false, json_invalid: true });
    }
    assert.deepEqual(await h.mine(), [], "a kept draft still writes nothing");
  } finally { await h.close(); }
  const none = await harness(null);
  try { await assert.rejects(none.post("draft", { intent: "帮我写周报" }), (error: unknown) => error instanceof ActionError && (error.code.startsWith("skills.") || error.code.startsWith("model.") || error.code.startsWith("actions.")), "no text model, no draft"); }
  finally { await none.close(); }
});

test("SKL-41-2-AU-04 a package installed under the personal UUID is the person's own Skills whoever wrote it: it reads as mine and the person writes into it (decision 70)", { timeout: 90_000 }, async () => {
  const h = await harness();
  try {
    // Decision 70: the UUID is the identity, and the person confirmed this install; who may change a Skill is the permission service's
    // answer (the person may; an Agent or a plugin reaches no authoring action at all, S-skill-authoring).
    const bundle = contentBundle(packageAuthor("someone else"), { pluginId: SKILL_AUTHORED_PLUGIN_UUIDS.project, skills: [{ id: "foreign", body: "# 别人的\n\n照做。\n" }] });
    const preview = await h.client.invoke(h.person, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await h.client.invoke(h.person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    const [entry] = await h.mine();
    assert.ok(entry, "the package's Skill is in the catalog");
    assert.equal(entry.pack.authored_here, true);
    assert.equal((await h.source(entry)).mine, true);
    await h.save({ ...fields("mine"), scope: "project" });
    const after = await h.mine();
    assert.ok(after.some(skill => skill.ref.skill_id === "foreign"), "the earlier Skill stays as it was");
    assert.equal(after.length, 2, "the person's new Skill joins it");
    assert.equal((await h.installed()).length, 1);
  } finally { await h.close(); }
});

test("SKL-41-2-AU-07 reading an authored Skill back keeps a leading horizontal rule as the body's own text", { timeout: 90_000 }, async () => {
  const h = await harness();
  try {
    const saved = await h.save({ ...fields("横线开头", { body: "---\n\n# 正文\n" }), scope: "project" });
    const [entry] = await h.mine();
    assert.ok(entry);
    const read = await h.source(entry);
    assert.equal(saved.skill_id, read.skill_id);
    assert.equal(read.body, "---\n\n# 正文", "the authored body is not treated as frontmatter");

    // Decision 91: the body is kept as written, its own line ends included, even across a model budget.
    const crlf = "# 周报 🙂\r\n\r\n1. 收集。\r\n2. 汇总。\r3. 发出。";
    const windows = await h.save({ ...fields("换行原样", { body: crlf }), scope: "project" });
    assert.equal((await h.source((await h.mine()).find(skill => skill.ref.skill_id === windows.skill_id)!)).body, crlf);
    const full = "段落\r\n".repeat(17_000) + "长文末句📚";
    const longForm = await h.save({ ...fields("满额", { body: full }), scope: "project" });
    assert.equal((await h.source((await h.mine()).find(skill => skill.ref.skill_id === longForm.skill_id)!)).body, full);
  } finally { await h.close(); }
});

test("SKL-41-2-AU-05 the project's own Skills and the personal space's are two packages: writing in one scope does not shut the other out", { timeout: 90_000 }, async () => {
  const h = await harness();
  try {
    const inProject = await h.save({ ...fields("项目里的"), scope: "project" });
    const atHome = await h.save({ ...fields("个人空间的"), scope: "home" });
    assert.deepEqual([inProject.plugin_id, atHome.plugin_id], [SKILL_AUTHORED_PLUGIN_UUIDS.project, SKILL_AUTHORED_PLUGIN_UUIDS.home]);
    const listed = (await h.client.invoke(h.person, ref(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills.filter(skill => skill.pack.authored_here);
    assert.deepEqual(listed.map(skill => [skill.name, skill.pack.scope, skill.pack.plugin_id]).sort(), [["个人空间的", "home", SKILL_AUTHORED_PLUGIN_UUIDS.home], ["项目里的", "project", SKILL_AUTHORED_PLUGIN_UUIDS.project]]);
    for (const entry of listed) assert.equal((await h.source(entry)).mine, true, entry.name);
    await h.post("remove", { scope: "home", skill_id: atHome.skill_id });
    assert.deepEqual((await h.mine()).map(skill => skill.name), ["项目里的"], "taking the personal one off leaves the project's");
  } finally { await h.close(); }
});

test("a body the person wrote that opens like a header is shown and read whole, in the install preview as well", { timeout: 90_000 }, async () => {
  const h = await harness();
  try {
    const written = "---\nOwner: me\nDue: Friday\n---\n\n1. 收集。";
    // A package under the personal UUID is the person's own Skills (decision 70), here one installed from a file.
    const bundle = contentBundle(packageAuthor("me"), { pluginId: SKILL_AUTHORED_PLUGIN_UUIDS.project, skills: [{ id: "weekly", body: written }] });
    const preview = await h.client.invoke(h.person, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string; skills: Array<{ excerpt: string }> };
    assert.equal(preview.skills[0]!.excerpt, written);
    await h.client.invoke(h.person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    const [entry] = await h.mine();
    assert.equal(entry!.excerpt, written);
    assert.equal((await h.source(entry!)).body, written);
  } finally { await h.close(); }
});
