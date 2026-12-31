import assert from "node:assert/strict";
import test from "node:test";
import { type Blueprint, type BlueprintPart, type BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { RoleTemplate } from "@molis-ai/molis-work-contracts/modules/characters";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { blueprintInWords, inspectBlueprint, inspectBlueprintLocales } from "@molis-ai/molis-work-plugin-sdk";
import { platformTextOwner, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

// The package's words, from its Manifest: keyed `notes.*` (`ui.locales.text_prefix`).
const packageOptions = { source: "package", owner: pluginTextOwner({ plugin_uuid: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c", ui: { locales: { text_prefix: "notes" } } }) } as const;
const draftOptions = { source: "draft" } as const;

function fixture(options: Parameters<typeof inspectBlueprint>[1] = packageOptions) {
  const text = (name: string): TextRef => options.source === "draft" ? { literal: name } : { key: `notes.${name}` };
  const plugin: Extract<BlueprintProposal, { kind: "plugin" }> = { kind: "plugin", plugin_uuid: "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11", name: text("plugin.name") };
  const skill = { kind: "skill", skill: { pack: "74de4257-5505-4bb9-ab36-716512d925ac", skill_id: "find-input" }, state: "manual" } satisfies BlueprintProposal;
  const editor: RoleTemplate = {
    title: text("role.editor"), instructions: "Prepare a draft.", materials: text("role.materials"),
    outputs: text("role.outputs"), works_with: ["reviewer"], host_tools: null,
    action_tools: [{ capability_id: "future-plugin.search", provider_id: "system.connectors#mcp:future" }],
  };
  const reviewer: RoleTemplate = { title: text("role.reviewer"), instructions: "Review the draft.", works_with: ["editor"] };
  const setting = { kind: "setting", key: "future-setting", value: { view: { title: "Fixed", instructions: "Fixed", body: ["Fixed"], count: 0 } } } satisfies BlueprintProposal;
  const connection = { kind: "connection", category: "future-service", purpose: text("connection.purpose") } satisfies BlueprintProposal;
  const content: Extract<BlueprintProposal, { kind: "content" }> = { kind: "content", type: "molis.home-page.v1", body: { title: "Draft" } };
  const part = (part_id: string, proposal: BlueprintProposal, required = true, layer: BlueprintPart["layer"] = "project"): BlueprintPart => (
    { part_id, required, layer, proposal }
  );
  const blueprint: Blueprint & Required<Pick<Blueprint, "purpose" | "example_task">> = {
    title: text("blueprint.title"),
    parts: [
      part("publication", plugin, false), part("search", skill), part("editor", { kind: "role", template: editor }),
      part("reviewer", { kind: "role", template: reviewer }, false, "personal"), part("settings", setting),
      part("account", connection, false), part("home", content),
    ],
    purpose: { audience: text("purpose.audience"), work: text("purpose.work"), inputs: text("purpose.inputs"),
      outputs: text("purpose.outputs"), first_result: text("purpose.first-result") },
    steps: [
      { step_id: "prepare", title: text("step.prepare"), part_ids: ["editor", "search", "settings", "home"] },
      { step_id: "publish", title: text("step.publish"), part_ids: ["account", "publication"] },
    ],
    example_task: { title: text("example.title"), input: text("example.input"), step_ids: ["prepare"],
      result: { part_id: "home", location: text("example.result") } },
  };
  return { blueprint, plugin, skill, editor, reviewer, setting, connection, content };
}

function rejectAt(value: unknown, path: string, reason?: RegExp): void {
  const problems = inspectBlueprint(value, packageOptions);
  const problem = problems.find(problem => problem.path === path);
  assert.ok(problem, `Expected ${path}, got ${JSON.stringify(problems)}`);
  if (reason) assert.match(problem.reason, reason);
}

const PANE = "11111111-1111-4111-8111-111111111111";

test("SPC-C03: all six proposals validate without installed providers or implicit collaborator dependencies", () => {
  for (const options of [packageOptions, draftOptions]) {
    const { blueprint, connection } = fixture(options);
    if (options.source === "package") connection.purpose = { key: "common.connect" };
    const before = structuredClone(blueprint);
    assert.deepEqual(inspectBlueprint(blueprint, options), []);
    assert.deepEqual(blueprint, before);

    blueprint.example_task.step_ids = ["publish"];
    blueprint.example_task.result.part_id = "publication";
    assert.deepEqual(inspectBlueprint(blueprint, options), []);
    blueprint.parts[0].required = true;
    assert.deepEqual(inspectBlueprint(blueprint, options), []);
  }
});

test("SPC-C03: structural objects are closed to installation identity, credentials and other extra fields", () => {
  const { blueprint, plugin, skill, editor, connection, content, setting } = fixture();
  const cases = [
    [blueprint, "source", "$.source"],
    [blueprint.purpose, "owner", "$.purpose.owner"],
    [blueprint.parts[0], "install_id", "$.parts[0].install_id"],
    [plugin, "install_id", "$.parts[0].proposal.install_id"],
    [plugin, "version", "$.parts[0].proposal.version"],
    [skill.skill, "project_id", "$.parts[1].proposal.skill.project_id"],
    [editor, "actor_id", "$.parts[2].proposal.template.actor_id"],
    [setting, "approval", "$.parts[4].proposal.approval"],
    [connection, "credential", "$.parts[5].proposal.credential"],
    [content, "owner", "$.parts[6].proposal.owner"],
    [blueprint.steps[0], "install_id", "$.steps[0].install_id"],
    [blueprint.example_task, "request_id", "$.example_task.request_id"],
    [blueprint.example_task.result, "object_id", "$.example_task.result.object_id"],
  ] as const;
  for (const [target, key, path] of cases) {
    Reflect.set(target, key, "forged");
    rejectAt(blueprint, path);
    Reflect.deleteProperty(target, key);
  }
  rejectAt(null, "$", /Must be an object/);
  rejectAt({ ...blueprint, parts: [] }, "$.parts", /at least/);
  rejectAt({ ...blueprint, purpose: {} }, "$.purpose.first_result");
  rejectAt({ ...blueprint, steps: Array(1) }, "$.steps[0]");
  rejectAt({ ...blueprint, example_task: null }, "$.example_task");
});

test("SPC-C03: each proposal checks its own fields and reuses role and bounded JSON validation", () => {
  const { blueprint, plugin, skill, editor, connection, content, setting } = fixture();
  let deep: unknown = null;
  for (let depth = 0; depth < 34; depth++) deep = [deep];
  const cases = [
    [blueprint.parts[0], "required", "yes", "$.parts[0].required"],
    [blueprint.parts[0], "layer", "task", "$.parts[0].layer"],
    [plugin, "kind", "capability", "$.parts[0].proposal.kind"],
    [plugin, "plugin_uuid", "future-plugin", "$.parts[0].proposal.plugin_uuid"],
    [plugin, "name", " ", "$.parts[0].proposal.name"],
    [skill.skill, "pack", "other", "$.parts[1].proposal.skill.pack"],
    [skill.skill, "skill_id", "Find_Input", "$.parts[1].proposal.skill.skill_id"],
    [skill, "state", "off", "$.parts[1].proposal.state"],
    [editor, "instructions", 42, "$.parts[2].proposal.template.instructions"],
    [editor, "action_tools", [{ capability_id: "future-plugin.search" }], "$.parts[2].proposal.template.action_tools"],
    [setting, "key", "  ", "$.parts[4].proposal.key"],
    [setting, "value", undefined, "$.parts[4].proposal.value"],
    [setting, "value", { invalid: Infinity }, "$.parts[4].proposal.value"],
    [connection, "category", "  ", "$.parts[5].proposal.category"],
    [content, "type", "home-page.v1", "$.parts[6].proposal.type"],
    [content, "type", "molis.home-page.v0", "$.parts[6].proposal.type"],
    [content, "body", deep, "$.parts[6].proposal.body"],
  ] as const;
  for (const [target, key, value, path] of cases) {
    const previous = Reflect.get(target, key);
    Reflect.set(target, key, value);
    rejectAt(blueprint, path);
    Reflect.set(target, key, previous);
  }
});

test("SPC-C03: all declared parts and steps can be referenced", () => {
  const { blueprint } = fixture();
  while (blueprint.parts.length < 130) {
    blueprint.parts.push({ ...blueprint.parts[5], part_id: `part-${blueprint.parts.length}` });
  }
  while (blueprint.steps.length < 131) {
    blueprint.steps.push({ ...blueprint.steps[0], step_id: `step-${blueprint.steps.length}` });
  }
  blueprint.steps[0].part_ids = blueprint.parts.map(part => part.part_id);
  blueprint.example_task.step_ids = blueprint.steps.map(step => step.step_id);
  assert.deepEqual(inspectBlueprint(blueprint, packageOptions), []);
});

test("SPC-C03: ids and references are unique and resolve within their declared sets", () => {
  const { blueprint, editor } = fixture();
  blueprint.parts[1].part_id = "publication";
  rejectAt(blueprint, "$.parts[1].part_id", /repeated/);
  blueprint.parts[1].part_id = "search";
  blueprint.steps[1].step_id = "prepare";
  rejectAt(blueprint, "$.steps[1].step_id", /repeated/);
  blueprint.steps[1].step_id = "publish";

  blueprint.steps[0].part_ids.push("home", "unknown");
  rejectAt(blueprint, "$.steps[0].part_ids[4]", /repeated/);
  rejectAt(blueprint, "$.steps[0].part_ids[5]", /was not found/);
  blueprint.steps[0].part_ids.splice(4);
  blueprint.example_task.step_ids.push("prepare", "unknown");
  rejectAt(blueprint, "$.example_task.step_ids", /cannot be more/);
  rejectAt(blueprint, "$.example_task.step_ids[1]", /repeated/);
  rejectAt(blueprint, "$.example_task.step_ids[2]", /was not found/);
  blueprint.example_task.step_ids.splice(1);

  editor.works_with = ["editor"];
  rejectAt(blueprint, "$.parts[2].proposal.template.works_with[0]", /itself/);
  editor.works_with = ["publication"];
  rejectAt(blueprint, "$.parts[2].proposal.template.works_with[0]", /another role/);
  editor.works_with = ["reviewer", "unknown"];
  rejectAt(blueprint, "$.parts[2].proposal.template.works_with", /cannot be more/);
  rejectAt(blueprint, "$.parts[2].proposal.template.works_with[1]", /another role/);
  editor.works_with = ["reviewer", "reviewer"];
  rejectAt(blueprint, "$.parts[2].proposal.template.works_with[1]", /repeated/);
});

test("SPC-C03: the example result must be a plugin or content used by a selected step", () => {
  const { blueprint } = fixture();
  blueprint.example_task.result.part_id = "editor";
  rejectAt(blueprint, "$.example_task.result.part_id", /plugin or content/);
  blueprint.example_task.result.part_id = "unknown";
  rejectAt(blueprint, "$.example_task.result.part_id", /existing/);
  blueprint.example_task.result.part_id = "publication";
  rejectAt(blueprint, "$.example_task.result.part_id", /steps chosen/);
});

test("SPC-C05: TextRef mode and key ownership come from the caller", () => {
  const { blueprint, editor, connection } = fixture();
  editor.title = { literal: "Editor" };
  rejectAt(blueprint, "$.parts[2].proposal.template.title", /literal/);
  editor.title = { key: "notes.role.editor" };
  connection.purpose = { key: "another.connection.use" };
  rejectAt(blueprint, "$.parts[5].proposal.purpose", /this pack's/);
  connection.purpose = { key: "common.connect" };
  assert.deepEqual(inspectBlueprint(blueprint, packageOptions), []);
  Reflect.set(blueprint.title, "owner", packageOptions.owner.owner);
  rejectAt(blueprint, "$.title", /cannot write owner/);
  assert.deepEqual(inspectBlueprint(blueprint, { source: "package", owner: platformTextOwner("notes") }).map(problem => problem.path), ["$"]);

  const draft = fixture(draftOptions).blueprint;
  draft.example_task.input = { key: "notes.example.input" };
  assert.deepEqual(inspectBlueprint(draft, draftOptions).map(problem => problem.path), ["$.example_task.input"]);
});

test("SPC-C05: locale comparison allows declared text, role instructions and content body values to differ", () => {
  const { blueprint } = fixture();
  const translated = fixture();
  translated.blueprint.title = { key: "notes.blueprint.title-zh", fallback: "标题" };
  translated.blueprint.purpose.inputs = { key: "notes.purpose.inputs-zh" };
  translated.blueprint.steps[0].title = { key: "notes.step.prepare-zh" };
  translated.blueprint.example_task.result.location = { key: "notes.example.result-zh" };
  translated.connection.purpose = { key: "common.connect" };
  translated.editor.title = { key: "notes.role.editor-zh" };
  translated.editor.materials = { key: "notes.role.materials-zh" };
  translated.editor.outputs = { key: "notes.role.outputs-zh" };
  translated.editor.instructions = "准备草稿。";
  translated.content.body = ["起步内容"];
  translated.setting.value.view = { count: 0, body: ["Fixed"], instructions: "Fixed", title: "Fixed" };
  const reordered = Object.fromEntries(Object.entries(translated.blueprint).reverse());
  assert.deepEqual(inspectBlueprintLocales(blueprint, [{ locale: "zh", blueprint: reordered }], packageOptions), []);
});

test("SPC-C05: each structural difference names the translation file and first differing field", () => {
  const { blueprint } = fixture();
  const changes: ReadonlyArray<readonly [(translation: ReturnType<typeof fixture>) => void, string]> = [
    [draft => { draft.plugin.plugin_uuid = "1d7f6a52-6a0e-4b39-9f5b-7a1e0c9d4b22"; }, "$.parts[0].proposal.plugin_uuid"],
    [draft => { draft.skill.skill.skill_id = "alternative-input"; }, "$.parts[1].proposal.skill.skill_id"],
    [draft => { delete draft.editor.materials; }, "$.parts[2].proposal.template.materials"],
    [draft => { draft.reviewer.outputs = { key: "notes.role.new-output" }; }, "$.parts[3].proposal.template.outputs"],
    [draft => { draft.setting.value.view.title = "Translated"; }, "$.parts[4].proposal.value.view.title"],
    [draft => { draft.setting.value.view.instructions = "Translated"; }, "$.parts[4].proposal.value.view.instructions"],
    [draft => { draft.setting.value.view.body[0] = "Translated"; }, "$.parts[4].proposal.value.view.body[0]"],
    [draft => { draft.setting.value.view.count = -0; }, "$.parts[4].proposal.value.view.count"],
    [draft => { draft.blueprint.parts[5].required = true; }, "$.parts[5].required"],
    [draft => { draft.blueprint.steps[0].part_ids.reverse(); }, "$.steps[0].part_ids[0]"],
    [draft => { draft.blueprint.steps.reverse(); }, "$.steps[0].step_id"],
    [draft => { draft.blueprint.example_task.step_ids.push("publish"); }, "$.example_task.step_ids[1]"],
  ];
  for (const [change, path] of changes) {
    const translated = fixture();
    change(translated);
    assert.deepEqual(inspectBlueprint(translated.blueprint, packageOptions), []);
    assert.deepEqual(inspectBlueprintLocales(blueprint, [{ locale: "zh", blueprint: translated.blueprint }], packageOptions)
      .map(problem => problem.path), [`blueprint.zh.json:${path}`]);
  }
});

test("SPC-C05: invalid package text in either file retains its own field path", () => {
  const original = fixture();
  original.blueprint.title = { literal: "Invalid in a package" };
  const translated = fixture();
  translated.editor.outputs = { key: "another.role.outputs" };
  const problems = inspectBlueprintLocales(original.blueprint, [{ locale: "zh", blueprint: translated.blueprint }], packageOptions);
  assert.deepEqual(problems.map(problem => problem.path), ["blueprint.json:$.title", "blueprint.zh.json:$.parts[2].proposal.template.outputs"]);
});

test("118-3 a scene may say where it goes and ask one thing; what it asks is checked like every other word of it", () => {
  const { blueprint } = fixture(), key = (name: string): TextRef => ({ key: `notes.${name}` });
  const ask = { prompt: key("ask.prompt"), options: [key("ask.ai"), key("ask.energy")], title: key("ask.title"), first_task: key("ask.first") };
  const asking = { ...blueprint, place: "personal", ask } as Blueprint;
  assert.deepEqual(inspectBlueprint(asking, packageOptions), []);
  assert.deepEqual(inspectBlueprint({ ...asking, ask: { ...ask, options: [] } }, packageOptions), [], "without options it is written");
  rejectAt({ ...asking, place: "project" }, "$.place", /personal/);
  assert.deepEqual(inspectBlueprint({ ...asking, ask: { ...ask, first_task_on_skip: "blank" } }, packageOptions), []);
  rejectAt({ ...asking, ask: { ...ask, first_task_on_skip: "choose" } }, "$.ask.first_task_on_skip");
  rejectAt({ ...asking, ask: { ...ask, required: true } }, "$.ask.required");
  rejectAt({ ...asking, ask: { ...ask, options: [{ literal: "AI" }] } }, "$.ask.options[0]");
  rejectAt({ ...asking, ask: { prompt: ask.prompt } }, "$.ask.first_task");
  const own = (title: string) => ({ ...fixture(draftOptions).blueprint, ask: { prompt: { literal: "盯哪个行业？" }, options: [], title: { literal: title }, first_task: { literal: "写写{answer}" } } });
  assert.deepEqual(inspectBlueprint(own("{answer}观察"), draftOptions), []);
  assert.deepEqual(inspectBlueprint(own("观察"), draftOptions).map(problem => problem.path), ["$.ask.title"], "the answer has to go somewhere");
  // The same scene in another language may only say it differently.
  const other = { ...asking, ask: { ...ask, prompt: key("ask.other"), options: [key("ask.other"), key("ask.energy")] } };
  assert.deepEqual(inspectBlueprintLocales(asking, [{ locale: "en", blueprint: other }], packageOptions), []);
  assert.deepEqual(inspectBlueprintLocales(asking, [{ locale: "en", blueprint: { ...other, ask: { ...other.ask, options: [key("ask.ai")] } } }], packageOptions).map(problem => problem.path), ["blueprint.en.json:$.ask.options[1]"]);
});

test("118-3 what a scene asks is said with its slot still open, and a scene that asks nothing says nothing of it", () => {
  const { blueprint } = fixture(), dictionary: Record<string, string> = { "notes.ask.title": "{answer}观察", "notes.ask.first": "先看看{answer}" };
  const say = (ref: TextRef) => "literal" in ref ? ref.literal : (dictionary[ref.key] ?? ref.key).replace("{answer}", () => ref.args?.flatMap(arg => arg.name === "answer" && arg.kind === "text" ? [arg.text] : []).join("") ?? "");
  const ask = { prompt: { key: "notes.ask.prompt" }, options: [{ key: "notes.ask.ai" }], title: { key: "notes.ask.title" }, first_task: { key: "notes.ask.first" }, first_task_on_skip: "blank" as const };
  const said = blueprintInWords({ ...blueprint, place: "personal", ask }, say);
  assert.deepEqual([said.place, said.ask], ["personal", { prompt: { literal: "notes.ask.prompt" }, options: [{ literal: "notes.ask.ai" }], title: { literal: "{answer}观察" }, first_task: { literal: "先看看{answer}" }, first_task_on_skip: "blank" }]);
  const plain = blueprintInWords(blueprint, say);
  assert.ok(!("ask" in plain) && !("place" in plain));
});

test("118-4: a draft or a saved setup may say neither what it is for nor a first task, and may keep an off Skill and its panes; a package may not", () => {
  const { blueprint } = fixture(draftOptions), { purpose: _purpose, example_task: _example, ...plain } = blueprint;
  assert.deepEqual(inspectBlueprint(plain, draftOptions), []);
  const { blueprint: packaged } = fixture(), { purpose: _without, example_task: _none, ...bare } = packaged;
  assert.deepEqual(new Set(inspectBlueprint(bare, packageOptions).map(problem => problem.path)), new Set(["$.purpose", "$.example_task"]));

  const off = { part_id: "off", required: false, layer: "project" as const, proposal: { kind: "skill" as const, skill: { pack: PANE, skill_id: "one" }, state: "off" as const } };
  assert.deepEqual(inspectBlueprint({ ...plain, parts: [...plain.parts, off] }, draftOptions), []);
  assert.match(inspectBlueprint({ ...packaged, parts: [...packaged.parts, off] }, packageOptions)[0]?.path ?? "", /state$/);

  const problems = (opening: unknown) => inspectBlueprint({ ...plain, opening } as Blueprint, draftOptions).map(problem => problem.path);
  assert.deepEqual(problems({ direction: "row", ratio: .5, panes: [{ plugins: [PANE], shown: PANE }, { plugins: [] }] }), []);
  assert.deepEqual(problems({ plugins: ["pages"] }), ["$.opening.plugins"]);
  assert.deepEqual(problems({ plugins: [], shown: PANE }), ["$.opening.shown"]);
  assert.deepEqual(problems({ direction: "row", ratio: 1, panes: [{ plugins: [] }] }), ["$.opening.ratio", "$.opening.panes"]);
  assert.deepEqual(problems({ plugins: [], document: "note-1" }), ["$.opening.document"], "which record was open is never kept");
});
