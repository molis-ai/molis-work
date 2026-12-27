import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Blueprint, BlueprintProposal, BlueprintSource } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { blueprintActions as a, type BlueprintAdoptionApplyResult, type BlueprintAdoptionPreviewResult, type BlueprintLibraryPack } from "@molis-ai/molis-work-contracts/services/blueprints";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { blueprintProvider, type AdoptionAccess, type ContentOwner } from "@molis-ai/molis-work-service-blueprints";
import { workflowsActions } from "@molis-ai/molis-work-plugin-workflows";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { adopt, hostWithProject, role, states } from "./fixtures/scene-adoption.js";

// 118-4: a project read as a setup, kept by the person, and started from again through a real Host.

const pages = builtinPluginUuid("pages"), risk = builtinPluginUuid("risk"), workflows = builtinPluginUuid("workflows");
type Hosted = Awaited<ReturnType<typeof hostWithProject>>;
type Served = Pick<Hosted, "host" | "home" | "withCatalog" | "web"> & { readonly user: Pick<BoundActionClient, "invoke"> };

async function inSpace({ host, home, withCatalog }: Pick<Served, "host" | "home" | "withCatalog">, projectId: string) {
  const { database_path: databasePath } = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
  const reference = molisWorkHostProjectReference({ projectId, databasePath }), client = host.actionClient(reference);
  // What the person may do here changes with the plugins that are open, so each call is made as they are then, as the pages do.
  const invoke = (async (action: never, input: never) => { const caller = await host.localPersonContext(reference); return bindActionClient(client, () => caller).invoke(action, input); }) as BoundActionClient["invoke"];
  return { invoke, reference };
}

/** A project with Pages and Workflows open, Risk open and closed again, one role, one Skill set by hand and one workflow that role does. */
async function arranged(t: TestContext) {
  const hosted = await hostWithProject(t), user = await inSpace(hosted, hosted.project.project_id), served = { ...hosted, user };
  const set = (changes: { plugin_id: string; enabled: boolean }[]) => user.invoke(partitionPluginActions.set, { changes, request_id: randomUUID() } as never);
  await set([pages, risk, workflows].map(plugin_id => ({ plugin_id, enabled: true })));
  await set([{ plugin_id: risk, enabled: false }]);
  await user.invoke(characterRoleActions.fromTemplate, { request_id: "role", origin: { source: { kind: "package", plugin_id: "zz" }, part_id: "r" }, layer: "project", selection: { kind: "create" },
    template: { title: { literal: "编辑" }, instructions: "文稿先给我一版短的。" } } as never);
  const { skills } = await user.invoke(skillCatalogActions.list, {}), skill = skills.find(one => one.state !== "off")!;
  await user.invoke(skillCatalogActions.setState, { scope: "project", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: "off" });
  const { members } = await user.invoke(characterRoleActions.list, {});
  await user.invoke(workflowsActions.create, { title: "整理名单", steps: [{ step_id: "step-write", type: "ai", how: "write", instructions: "按场次分组", uses: [], role: { title: "编辑", ref: { kind: "project", member_id: members[0]!.role.current.member_id } } }] } as never);
  return { ...served, skill };
}
const kinds = (blueprint: Blueprint) => blueprint.parts.map(({ proposal }) => proposal.kind === "plugin" ? proposal.plugin_uuid : proposal.kind === "role" ? proposal.template.title : proposal.kind === "skill" ? proposal.state : proposal.kind === "content" ? proposal.name : proposal.kind);

/** Taken whole into a new project by the pages' own requests: the project first, then its parts from inside it, in one press. */
async function startFrom(served: Served, source: BlueprintSource, part_ids: readonly string[], display_name: string) {
  const { web } = served, { preview_id } = await web.post<BlueprintAdoptionPreviewResult>("/api/blueprints/preview", { source, target: { kind: "new_project", display_name }, part_ids });
  const request = { preview_id, part_ids, request_id: randomUUID() }, made = await web.post<BlueprintAdoptionApplyResult>("/api/blueprints/apply", request);
  assert.ok(made.target.kind === "project");
  const { steps, adoption_id } = await web.post<BlueprintAdoptionApplyResult>(`/projects/${made.target.project_id}/api/blueprints/apply`, request);
  return { inside: await inSpace(served, made.target.project_id), steps, adoption_id };
}

test("118-4 a project is read as it stands, saved under a name, and another project starts from it with the same plugins, Skill, role and workflow", { timeout: 120_000 }, async t => {
  const served = await arranged(t), { user } = served;
  const { blueprint, missed } = await user.invoke(a.setupCapture, {});
  assert.deepEqual(missed, []);
  const said = kinds(blueprint).filter(one => typeof one === "string"), plugins = said.filter(one => one !== "off");
  assert.ok([pages, workflows, "off"].every(one => said.includes(one)) && !said.includes(risk), "a plugin that is closed here is not how the project stands");
  assert.deepEqual(kinds(blueprint).filter(one => typeof one !== "string"), [{ literal: "编辑" }, { literal: "整理名单" }]);
  assert.ok(!JSON.stringify(blueprint).includes("member_id"), "nothing in it points back into this project");

  const opening = { direction: "row", ratio: 0.5, panes: [{ plugins: [pages] }, { plugins: [workflows] }] } as never;
  const { setup, previous } = await user.invoke(a.setupSave, { blueprint: { ...blueprint, title: { literal: "放映活动" }, opening } });
  assert.equal(previous, null);
  const [row] = (await user.invoke(a.library, {})).packs.filter(pack => pack.source.kind === "saved");
  assert.deepEqual([row!.title, row!.source, row!.opening], [{ literal: "放映活动" }, setup.source, opening]);
  assert.deepEqual(row!.holds?.map(({ kind, count }) => [kind, count]), [["plugin", plugins.length], ["skill", 1], ["role", 1], ["content", 1]]);

  const first = await startFrom(served, setup.source, row!.part_ids, "第一场");
  assert.ok(first.steps.every(step => step.state === "applied"), JSON.stringify(first.steps));
  const here = (await first.inside.invoke(partitionPluginActions.get, {})).plugins;
  assert.ok(here.includes(pages) && here.includes(workflows) && !here.includes(risk));
  const { members } = await first.inside.invoke(characterRoleActions.list, {}), [flow] = (await first.inside.invoke(workflowsActions.list, {})).items;
  assert.deepEqual([members.map(one => one.title), flow!.title], [["编辑"], "整理名单"]);
  assert.deepEqual((flow!.steps[0] as { role?: unknown }).role, { title: "编辑", ref: { kind: "project", member_id: members[0]!.role.current.member_id } }, "the step is done by the role of that name there");
  const skills = async (client: typeof user) => (await client.invoke(skillCatalogActions.list, {})).skills.find(one => one.ref.skill_id === served.skill.ref.skill_id && one.pack.plugin_id === served.skill.pack.plugin_id)?.state;
  assert.equal(await skills(first.inside), "off");

  // Used again, it finds the role the person already has.
  const second = await startFrom(served, setup.source, row!.part_ids, "第二场"), { originals } = await second.inside.invoke(characterRoleActions.list, {});
  assert.equal(originals.filter(one => one.title === "编辑").length, 1, "the library does not fill with copies");

  const undone = await second.inside.invoke(a.revert, { adoption_id: second.adoption_id, request_id: "undo" });
  assert.deepEqual(new Set(Object.values(states(undone.undo.steps as never))), new Set(["restored", "detached"]), JSON.stringify(undone.undo.steps));
  assert.deepEqual([(await second.inside.invoke(characterRoleActions.list, {})).members.length, await skills(second.inside) === "off"], [0, false]);
  assert.equal((await first.inside.invoke(characterRoleActions.list, {})).members.length, 1, "the other project keeps its own");
});

test("118-4 a role the person turned off in the project is said to be off: neither claimed as in use nor made a second time", { timeout: 120_000 }, async t => {
  const { user, web, project } = await hostWithProject(t), blueprint: Blueprint = { title: { literal: "带编辑" }, parts: [{ part_id: "editor", required: false, layer: "project", proposal: role() }], steps: [] };
  assert.deepEqual((await adopt(user, blueprint, "one")).decisions, { editor: "create" });
  const roles = async () => (await user.invoke(characterRoleActions.list, {})).members.map(one => [one.role.current.member_id, one.role.state] as const), [[member_id]] = await roles() as [readonly [string, string]];
  await web.post(`/projects/${project.project_id}/api/platform/characters/members/${member_id}/state`, { state: "disabled" });
  const again = await adopt(user, blueprint, "two");
  assert.deepEqual([again.decisions, states(again.applied.steps)], [{ editor: "owner_disabled" }, { editor: "owner_disabled" }]);
  assert.deepEqual(await roles(), [[member_id, "disabled"]]);
});

test("118-4 a plugin from outside brings its own project setting along, also where the very press that opens it sets it up", { timeout: 120_000 }, async t => {
  const at = (path: string) => new URL("../examples/plugin-sample/" + path, import.meta.url), definition: PluginDefinition = { ...(await import(at("index.mjs").href)).default, prompt_bodies: { "notes-helper": readFileSync(at("prompts/notes-helper.md"), "utf8") } };
  const words = pluginLocaleReader(definition.manifest, path => readFileSync(at(path), "utf8")), sample = definition.manifest.plugin_uuid, { read, write } = definition.manifest.settings_entries!;
  const hosted = await hostWithProject(t, { pluginFixtures: { project: [{ definition, localePacks: () => words }] } }), user = await inSpace(hosted, hosted.project.project_id), served = { ...hosted, user };
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: sample, enabled: true }], request_id: randomUUID() } as never);
  const call = (who: Served["user"], { capability_id }: { capability_id: string }, input: object) => who.invoke({ capability_id, provider_id: sample } as never, input as never) as Promise<{ values: { value: unknown; revision: string }[] }>;
  const { values: [now] } = await call(user, read, { keys: ["greeting"] });
  await call(user, write, { key: "greeting", layer: "project", change: { set: "各位晚上好" }, expected_revision: now!.revision, request_id: "greet" });

  const { blueprint } = await user.invoke(a.setupCapture, {});
  assert.deepEqual(blueprint.parts.flatMap(({ proposal }) => proposal.kind === "setting" ? [[proposal.key, proposal.value]] : []), [["greeting", "各位晚上好"]]);
  const { setup } = await user.invoke(a.setupSave, { blueprint: { ...blueprint, title: { literal: "带问候" } } }), { inside, steps } = await startFrom(served, setup.source, blueprint.parts.map(part => part.part_id), "下一场");
  assert.ok(steps.every(step => step.state === "applied"), JSON.stringify(steps));
  assert.equal((await call(inside, read, { keys: ["greeting"] })).values[0]!.value, "各位晚上好");

  // What a call reaches is settled when it begins. Where the plugin was not there yet, its setting waits for the same request made again, and is never given up.
  const { web } = served, part_ids = blueprint.parts.map(part => part.part_id), greeting = blueprint.parts.find(({ proposal }) => proposal.kind === "setting")!.part_id;
  const { preview_id } = await web.post<BlueprintAdoptionPreviewResult>("/api/blueprints/preview", { source: setup.source, target: { kind: "new_project", display_name: "再下一场" }, part_ids });
  const request = { preview_id, part_ids, request_id: randomUUID() }, made = await web.post<BlueprintAdoptionApplyResult>("/api/blueprints/apply", request);
  assert.ok(made.target.kind === "project");
  const { reference, invoke } = await inSpace(served, made.target.project_id), caller = await served.host.localPersonContext(reference);
  assert.ok(caller.allowed_actions?.some(action => action.provider_id === sample));
  const early = { ...caller, allowed_actions: caller.allowed_actions!.filter(action => action.provider_id !== sample) };
  const standing = ({ steps }: BlueprintAdoptionApplyResult) => [sample, greeting].map(id => steps.find(step => step.part_id === id)!.state);
  assert.deepEqual(standing(await bindActionClient(served.host.actionClient(reference), () => early).invoke(a.apply, request)), ["applied", "not_started"]);
  assert.deepEqual(standing(await invoke(a.apply, request)), ["applied", "applied"]);
});

test("118-4 what is saved is the person's: renamed, copied, deleted and put back, never another person's, and refused without a name or with an account in it", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-saved-setups-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { handlers } = blueprintProvider({ home, locale: () => "zh", access: async () => assert.fail("keeping a setup asks nobody"), packs: () => [], projectExists: async () => true, ensureProject: async () => {}, notify() {} });
  const as = (actor_id: string, more: object = {}) => ({ invoke: async (action: ActionDefinition<never, never>, input: unknown) => handlers.find(handler => handler.capability_id === action.capability_id)!.handle(
    { actor_id, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [], async beforeEffect() {}, assert_authority_current() {}, ...more } as unknown as ActionExecutionContext, input) }) as unknown as BoundActionClient;
  const me = as(LOCAL_PERSON_ACTOR_ID), other = as("somebody-else"), notThem = { code: "actions.forbidden" };
  const setup = (title: string, proposal: BlueprintProposal = { kind: "plugin", plugin_uuid: pages, name: { literal: "Pages" } }): Blueprint => ({ title: { literal: title }, parts: [{ part_id: "one", required: false, layer: "project", proposal }], steps: [] });
  const names = async (who: BoundActionClient) => (await who.invoke(a.library, {})).packs.flatMap(pack => pack.source.kind === "saved" && "literal" in pack.title ? [pack.title.literal] : []);

  const { setup: first } = await me.invoke(a.setupSave, { blueprint: setup("放映活动") }), setup_id = first.source.setup_id;
  await me.invoke(a.setupSave, { blueprint: setup("读书会") });
  assert.deepEqual(await names(me), ["读书会", "放映活动"], "the last one saved comes first");
  const renamed = await me.invoke(a.setupSave, { setup_id, blueprint: setup("放映活动 二") });
  assert.deepEqual([renamed.previous?.blueprint.title, renamed.setup.source], [{ literal: "放映活动" }, first.source]);
  assert.deepEqual(await names(me), ["读书会", "放映活动 二"], "a new name does not move it");

  await assert.rejects(names(other), notThem, "nobody else reads what the person kept");
  for (const action of [a.setupRead, a.setupDelete]) await assert.rejects(other.invoke(action, { setup_id }), notThem);
  await assert.rejects(other.invoke(a.setupSave, { setup_id, blueprint: setup("我的了") }), notThem);
  await assert.rejects(me.invoke(a.setupRead, { setup_id: "gone" }), /not found/u);
  await assert.rejects(as(LOCAL_PERSON_ACTOR_ID, { audience: "agent", principal: { kind: "assistant" } }).invoke(a.setupSave, { blueprint: setup("助理存的") }), notThem, "only the person saves one");

  const gone = await me.invoke(a.setupDelete, { setup_id });
  assert.deepEqual(await names(me), ["读书会"]);
  await me.invoke(a.setupSave, { setup_id, blueprint: gone.blueprint });
  assert.deepEqual([await names(me), (await me.invoke(a.setupRead, { setup_id })).blueprint], [["读书会", "放映活动 二"], gone.blueprint], "put back where it stood");

  const refused = { code: "actions.input_invalid" };
  await assert.rejects(me.invoke(a.setupSave, { blueprint: setup("  ") }), refused);
  await assert.rejects(me.invoke(a.setupSave, { blueprint: { ...setup("空的"), parts: [] } }), refused);
  await assert.rejects(me.invoke(a.setupSave, { setup_id: "one two", blueprint: setup("同步不了的编号") }), refused);
  await assert.rejects(me.invoke(a.setupSave, { blueprint: setup("带账号", { kind: "connection", category: "mail", purpose: { literal: "收信" } } as never) }), refused);
});

test("118-4 an owner that fails or answers badly is named as missing, and the rest is still there to save", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-saved-setups-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const exact = (capability_id: string) => ({ capability_id, provider_id: "notes" });
  const owner = (type: string, title: string, more: Partial<ContentOwner> = {}): ContentOwner => ({ type, title: { literal: title }, schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, offer: exact(type),
    binding: { provider_id: "notes", project_scoped: true, text_owner: "notes", adopt: exact("adopt"), read: exact("read") }, ...more });
  const access = { discover: async () => [], read: async () => [], installedPlugins: () => new Map(), connected: async () => false, contentOwners: () => [], write: async () => assert.fail("reading writes nothing"),
    offeringOwners: () => [owner("good.v1", "提纲"), owner("crash.v1", "看板"), owner("wrong.v1", "清单"), owner("off.v1", "画板", { unavailable: "owner_unavailable" })],
    async invoke(action: { capability_id: string }) {
      if (action.capability_id === partitionPluginActions.get.capability_id) return { partition_id: "p", plugins: [], revision: "0" };
      if (action.capability_id === characterRoleActions.list.capability_id) throw new Error("the role service is down");
      if (action.capability_id === skillCatalogActions.list.capability_id) return { skills: [], next_cursor: null };
      if (action.capability_id === "crash.v1") throw new Error("the plugin crashed");
      return { items: [{ name: "周会", lines: ["一"], body: action.capability_id === "good.v1" ? { text: "一" } : { text: 1 } }] };
    } } as unknown as AdoptionAccess;
  const { handlers } = blueprintProvider({ home, locale: () => "zh", access: async () => access, packs: () => [], projectExists: async () => true, ensureProject: async () => {}, notify() {} });
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p", permissions: [], async beforeEffect() {}, assert_authority_current() {} } as unknown as ActionExecutionContext;
  const { blueprint, missed } = await handlers.find(handler => handler.capability_id === a.setupCapture.capability_id)!.handle(caller, {}) as { blueprint: Blueprint; missed: unknown[] };
  assert.deepEqual(blueprint.parts.map(({ proposal }) => proposal.kind === "content" && [proposal.type, proposal.name, proposal.kind_name, proposal.lines]), [["good.v1", { literal: "周会" }, { literal: "提纲" }, ["一"]]]);
  assert.deepEqual(missed, [{ kind: "role" }, ...["看板", "清单", "画板"].map(literal => ({ kind: "content", title: { literal } }))]);
});

// P2-14: onboarding/setups.ts tick() rolls back trim.left and re-renders when save() fails.
test("P2-14: saved setup tick() rolls back trim.left and re-renders if save() fails", async () => {
  const words = (literal: string) => ({ literal });
  const baseBlueprint: Blueprint = {
    title: words("Screening"),
    steps: [],
    parts: [
      { part_id: "p0", required: false, layer: "project", proposal: { kind: "plugin", plugin_uuid: pages, name: words("Pages") } },
      { part_id: "r1", required: false, layer: "project", proposal: { kind: "role", template: { title: words("Editor"), instructions: "Keep it short." } } },
      { part_id: "c1", required: false, layer: "project", proposal: { kind: "content", type: "x.y.v1", body: {}, kind_name: words("Workflow"), name: words("Checklist"), lines: ["1. Check"] } },
    ],
  };
  const kept = new Map<string, Blueprint>([["one", structuredClone(baseBlueprint)]]);
  let failSave = false;
  const renders: Array<{ left: string[]; error: string }> = [];
  const page: { error: unknown; sorting: { at: string; trim: { id: string; whole: Blueprint; left: Set<string>; open: string; shown: boolean } | null } | null } = { error: "", sorting: null };
  const { createSetups } = browserModule("onboarding/setups", {
    URL,
    encodeURIComponent,
    window: { molisToast: () => {} },
    document: { querySelector: () => null },
    CSS: { escape: (value: string) => value },
    t: { text: (key: string) => key },
    molisWorkRequest: Object.assign(
      async (path: string, { body }: { body?: { setup_id?: string; blueprint?: Blueprint } } = {}) => {
        await new Promise<void>(resolve => setImmediate(resolve));
        const id = body?.setup_id ?? new URL(path, "http://local").searchParams.get("id") ?? "one";
        if (path.endsWith("/save")) {
          if (failSave) throw new Error("disk full");
          const before = kept.get(id);
          kept.set(id, structuredClone(body!.blueprint!));
          return { setup: { source: { kind: "saved", setup_id: id }, blueprint: structuredClone(body!.blueprint!), locale: "en" }, previous: before ? { source: { kind: "saved", setup_id: id }, blueprint: before, locale: "en" } : null };
        }
        return { source: { kind: "saved", setup_id: id }, blueprint: structuredClone(kept.get(id)!), locale: "en" };
      },
      { text: (error: unknown) => (error instanceof Error ? error.message : String(error)) },
    ),
  }) as {
    createSetups(host: {
      page: typeof page;
      render(): void;
      words(ref: { literal: string }): string;
      readPacks(): Promise<void>;
      packs(): readonly BlueprintLibraryPack[];
    }): {
      sort(): void;
      trim(id: string): Promise<void>;
      tick(parts: readonly string[], on: boolean): void;
      kept(): Promise<void>;
    };
  };

  const errorText = (err: unknown) => err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : String(err ?? "");
  const setups = createSetups({
    page,
    render: () => {
      renders.push({ left: [...(page.sorting?.trim?.left ?? [])].sort(), error: errorText(page.error) });
    },
    words: ref => ref.literal,
    readPacks: async () => {},
    packs: () => [...kept].map(([setup_id, { title }]) => ({ source: { kind: "saved", setup_id }, title, part_ids: [], plugins: [] }) as BlueprintLibraryPack),
  });

  setups.sort();
  await setups.trim("one");
  renders.length = 0;

  // 1. Single tick failure rolls back trim.left to empty and re-renders with error.
  failSave = true;
  setups.tick(["r1"], true);
  assert.deepEqual([...page.sorting!.trim!.left], ["r1"], "optimistic update applies immediately");
  await setups.kept();
  assert.deepEqual([...page.sorting!.trim!.left], [], "failed save rolls back trim.left");
  assert.equal(errorText(page.error), "disk full");
  assert.deepEqual(renders.at(-1), { left: [], error: "disk full" }, "re-renders after rolling back trim.left");

  // 2. Tick 1 succeeds, Tick 2 fails: rolls back only to Tick 1's committed state.
  failSave = false;
  setups.tick(["r1"], true);
  await setups.kept();
  assert.deepEqual([...page.sorting!.trim!.left], ["r1"]);
  failSave = true;
  setups.tick(["c1"], true);
  await setups.kept();
  assert.deepEqual([...page.sorting!.trim!.left], ["r1"], "failed second tick restores last committed left set");
  assert.equal(renders.at(-1)?.error, "disk full");

  // 3. Two queued ticks that both fail roll back to the last committed set.
  setups.tick(["c1"], true);
  setups.tick(["r1"], false);
  await setups.kept();
  assert.deepEqual([...page.sorting!.trim!.left], ["r1"], "queued failures restore last committed left set");
});
