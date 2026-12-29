import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import type { PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { CODING_DATABASE, CodingSessionStore } from "@molis-ai/molis-work-plugin-coding";
import { codingModule } from "./coding-piece.js";
import { codingFixtureRoutes } from "./fixtures/coding-surface.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import type { PromptCommands } from "../plugins/native/coding/src/browser/main/prompt-commands.js";

const row = (text = "First $ARGUMENTS", origin = "project") => ({
  name: "example", description: "Review", text, takes_arguments: true, origin, location: ".molis/commands", path: "example.md", argument_hint: null,
});
const words = "Title\n  keep   spacing";
const commands = codingModule("main/prompt-commands"), composer = codingModule("main/composer-mount"), codingModuleHelpers = codingModule("main/helpers");

async function mount(locale: "zh" | "en" | "ja" = "zh", active = true) {
  const packs = ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale)), readText = pageTextForPacks(locale, packs);
  const reads: { path: string; resolve(value: unknown): void; reject(reason: Error): void }[] = [];
  const tasks: unknown[][] = [], scopes: string[] = [];
  const waiting = Promise.withResolvers<void>();
  let mounted!: ComposerOptions, input!: () => void, hold = false, refreshes = 0;
  const ctx = createContext({
    window: { molisComposer(_el: unknown, options: ComposerOptions) {
      mounted = options;
      return { files: () => [], materials: () => [], hold() {}, setRunning() {}, focus() {}, refresh() { refreshes++; } };
    } },
    navigator: { platform: "MacIntel" }, document: { documentElement: {} }, structuredClone,
    molisWorkRequest: async (path: string) => {
      if (path.endsWith("/scope-check")) { scopes.push(path); if (hold) await waiting.promise; return { overlaps: [] }; }
      if (!path.startsWith("/commands")) throw new Error("Unrelated page refresh");
      const request = Promise.withResolvers();
      reads.push({ path, ...request });
      return request.promise;
    },
  });
  runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const s = {
    current: "one", workspaceId: "a", generation: 1, sessionOnShow: true, intent: "execute", writes: true, stateLoaded: true,
    lastRun: active ? { phase: "running", ref: { run_id: "run" }, frozen: {} } : null, allRuns: [],
    materialSelections: new Map(), characterSelections: new Map(), methodSelections: new Map(), mcpSourceSelections: new Map(),
    characterSkills: new Map(), configurations: new Map(), follow: { resume() {} },
    state: { models: [{ provider_id: "p", model_id: "m" }], sessions: [], workspaces: ["a", "b"].map(workspace_id => ({ workspace_id })) },
  };
  const lifetime = { alive: true, visible: true, listen(_node: unknown, event: string, callback: () => void) { if (event === "input") input = callback; }, whenVisible() {} };
  const page = {
    s, lifetime, readText, input: { value: words }, root: { dataset: {}, querySelectorAll: () => [] },
    host: { pluginRoute: (p: string) => p },
    turns: { querySelector: () => null },
    q: () => ({ dataset: {}, querySelector: () => null, querySelectorAll: () => [] }),
    refs: {
      prompts: null as PromptCommands | null, nextRound: undefined,
      composerModels: { current: () => "", summary: () => "", controls() {}, value: () => '["p","m"]', effort: () => ({}) },
      draft: { owns: () => true, adapter: () => ({}), sending() {}, flush: async () => {} },
      inputEditor: { accepted() {} },
      inputReceipts: {
        inDoubt: () => false,
        steer: async (id: string, run: string, task: string, _delivery: unknown, _given: unknown, arrived: () => void, prompt?: true) => {
          tasks.push([id, run, task, prompt]); lifetime.alive = false; arrived(); return "ok";
        },
        open: (_id: string, _task: string, _arrived: unknown, start: () => Promise<boolean>) => start(),
        start: async (id: string, request: { workspace_id: string; task: string; command_prompt?: true }) => {
          tasks.push([id, request.workspace_id, request.task, request.command_prompt]); lifetime.alive = false; return {};
        },
      },
    },
  };
  const prompts: PromptCommands = runInContext(commands, ctx).promptCommands(page);
  page.refs.prompts = prompts;
  runInContext(composer, ctx).mountCodingComposer(page, s.current);
  page.refs.nextRound = undefined;
  const list = () => prompts.commands(new Set());
  const send = () => mounted.submit({ text: words, materials: [], controls: {}, request_id: "one" }, new AbortController().signal, () => {});
  list();
  reads[0]!.resolve({ commands: [row()] });
  await setImmediate();
  const first = list()[0]!;
  const draw = runInContext(codingModuleHelpers, ctx).drawComposer;
  return { list, send, first, prompts, reads, tasks, scopes, page, s, mounted, readText, input,
    holdScope() { hold = true; return waiting.resolve; }, draw() { draw(page); return refreshes; } };
}

test("a folder switch drops the old menu immediately and never substitutes a namesake for the chosen prompt", async () => {
  const { first, prompts, list, reads, s, send, tasks, page } = await mount();
  first.run();
  assert.equal(prompts.chip()?.prompt?.text, "First " + words);
  s.workspaceId = "b";
  assert.equal(list().length, 0);
  assert.equal(prompts.chip()?.prompt, undefined);
  assert.equal((await send()).state, "failed");
  reads[1]!.resolve({ commands: [row("Other $ARGUMENTS")] });
  await setImmediate();
  assert.equal(prompts.chip()?.name, "example");
  assert.equal(prompts.chip()?.prompt, undefined);
  assert.equal((await send()).state, "failed");
  assert.deepEqual(tasks, []);
  prompts.chip()!.remove.run();
  first.run();
  assert.equal(prompts.chip(), null, "even the palette's former row is stale");
  list()[0]!.run();
  assert.equal(prompts.chip()?.prompt?.text, "Other " + words);
  assert.equal(page.input.value, words);
});

test("sending a selected command rechecks its file, including source and location, without sending the argument alone", async () => {
  for (const files of [[], [row("Changed $ARGUMENTS")], [row(undefined, "mine")], [{ ...row(), location: ".claude/commands" }]]) {
    const { first, prompts, send, tasks, reads, mounted } = await mount();
    first.run();
    const sending = send();
    assert.equal(reads.length, 2);
    reads[1]!.resolve({ commands: files });
    assert.equal((await sending).state, "failed");
    assert.deepEqual(tasks, []);
    assert.equal(prompts.chip()?.name, "example");
    assert.equal(prompts.chip()?.prompt, undefined);
    assert.ok(mounted.required?.());
    prompts.chip()!.remove.run();
    assert.equal(mounted.required?.(), null);
  }
});

test("only a custom prompt needs an extra read, for a new round as well as a supplement", async () => {
  for (const active of [true, false]) {
    const { first, prompts, send, tasks, reads, scopes } = await mount("zh", active);
    first.run();
    const sending = send();
    assert.equal(reads.length, 2);
    assert.equal(reads[1]!.path, "/commands?workspace=a");
    assert.deepEqual(tasks, []);
    assert.deepEqual(scopes, []);
    reads[1]!.resolve({ commands: [row()] });
    assert.equal((await sending).state, "sent");
    assert.deepEqual(tasks, [["one", active ? "run" : "a", "First " + words, true]]);
    assert.equal(prompts.chip(), null);
  }
  for (const builtin of [true, false]) {
    const { prompts, send, tasks, reads } = await mount("en", false);
    if (builtin) prompts.init().run();
    const text = prompts.chip()?.prompt?.text ?? words;
    assert.equal((await send()).state, "sent");
    assert.equal(reads.length, 1);
    assert.deepEqual(tasks, [["one", "a", text, builtin ? true : undefined]]);
  }
});

test("a delayed check never sends after switching sessions, rounds or directories, or after removing the choice", async () => {
  for (const changed of ["session", "returned", "round", "directory", "removed", "revoked"]) {
    const { s, prompts, send, first, reads, tasks, list } = await mount();
    first.run();
    const sending = send();
    assert.equal(reads.length, 2);
    if (changed === "session") s.current = "two";
    if (changed === "returned") s.generation += 2;
    if (changed === "round") s.lastRun!.ref.run_id = "next";
    if (changed === "directory") s.workspaceId = "b";
    if (changed === "removed") prompts.chip()!.remove.run();
    if (changed === "revoked") s.state.workspaces = [];
    if (changed === "directory" || changed === "revoked") {
      list();
      assert.equal(reads[2]!.path, changed === "directory" ? "/commands?workspace=b" : "/commands");
      reads[2]!.resolve({ commands: changed === "directory" ? [row("Other $ARGUMENTS")] : [] });
      await setImmediate();
    }
    reads[1]!.resolve({ commands: [row()] });
    assert.equal((await sending).state, "failed", changed);
    assert.deepEqual(tasks, []);
    if (changed === "directory") {
      list()[0]!.run();
      assert.equal(prompts.chip()?.prompt?.text, "Other " + words);
    }
    if (changed === "revoked") assert.equal(list().length, 0);
    if (changed === "session") assert.equal(prompts.chip(), null);
  }
});

test("a failed source differs from an empty one and retry only reads, keeping the argument and the chosen file", async () => {
  for (const locale of ["en", "zh", "ja"] as const) {
    const { first, prompts, send, tasks, reads, mounted, page, list, readText } = await mount(locale);
    first.run();
    const sending = send();
    assert.equal(reads.length, 2);
    if (locale === "en") reads[1]!.reject(new Error("temporary"));
    else reads[1]!.resolve({ commands: [row(undefined, "mine")], unread: ["project"] });
    assert.equal((await sending).state, "failed");
    assert.equal(prompts.chip()?.prompt, undefined);
    if (locale !== "en") assert.equal(list().length, 1, "the other source still works");
    const blocked = mounted.required?.();
    assert.ok(blocked && typeof blocked === "object");
    assert.equal(blocked.text, readText("coding.commands.read-failed"));
    blocked.run();
    assert.equal(reads.length, 3);
    assert.equal(prompts.chip()?.prompt, undefined);
    reads[2]!.resolve({ commands: [row()] });
    await setImmediate();
    assert.equal(mounted.required?.(), null);
    assert.equal(page.input.value, words);
    assert.equal(prompts.chip()?.prompt?.text, "First " + words);
    assert.deepEqual(tasks, []);
  }
});

test("an authorized folder replaced in a list of the same length also clears the preview on redraw", async () => {
  const { s, first, draw, prompts, reads, list } = await mount();
  first.run();
  const before = draw();
  assert.equal(draw(), before);
  s.state.workspaces[0] = { workspace_id: "other" };
  assert.ok(draw() > before);
  assert.equal(prompts.chip()?.prompt, undefined);
  list();
  assert.equal(reads[1]!.path, "/commands");
});

test("typing slash while a failed request was pending retries promptly, using only the current folder", async () => {
  const { s, reads, input, page, list } = await mount();
  s.workspaceId = "b";
  list();
  page.input.value = "/";
  input();
  reads[1]!.reject(new Error("temporary"));
  await setImmediate();
  assert.equal(reads.length, 3);
  assert.equal(reads[2]!.path, "/commands?workspace=b");
  reads[2]!.resolve({ commands: [row("Other $ARGUMENTS")] });
  await setImmediate();
  assert.equal(list().length, 1);
});

test("a choice checked for one folder is not applied after leaving during the overlap check", async () => {
  const { first, prompts, send, tasks, reads, scopes, s, holdScope } = await mount("ja", false);
  first.run();
  const release = holdScope();
  const sending = send();
  reads[1]!.resolve({ commands: [row()] });
  await setImmediate();
  assert.deepEqual(scopes, ["/sessions/one/scope-check"]);
  s.workspaceId = "b";
  release();
  assert.equal((await sending).state, "failed");
  assert.deepEqual(tasks, []);
  assert.equal(prompts.chip()?.name, "example");
});

test("the command route reports only the source that failed, preserving the other source and normal empty folders", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  let failed = true;
  const calls: string[] = [];
  const actions = { invoke: async ({ capability_id }: { capability_id: string }) => {
    calls.push(capability_id);
    if (capability_id === "commands.personal.list") return { commands: [row()] };
    if (failed) throw new Error("temporary");
    return { commands: [] };
  } };
  const routes = codingFixtureRoutes({ project_id: "board", services: { actions, storage: { get: () => null } } } as unknown as PluginStartContext, new CodingSessionStore(db));
  const read = async (query: Record<string, string>) => {
    const response = await routes.find(route => route.route_id === "coding.commands")!.handle({ query } as PluginRouteRequest);
    assert.equal(response.status, 200);
    return response.body;
  };
  const mine = { commands: [row(undefined, "mine")] };
  assert.deepEqual(await read({ workspace: "a" }), { ...mine, unread: ["project"] });
  failed = false;
  assert.deepEqual(await read({ workspace: "a" }), mine);
  calls.length = 0;
  assert.deepEqual(await read({}), mine);
  assert.deepEqual(calls, ["commands.personal.list"]);
});
