import { fakeGoalDirectory, pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import test from "node:test";
import type { StagePageModel, UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { parseImports } from "../scripts/test-imports/parse.mjs";

import {
  DEMO_PROJECT_ID,
  ensureProjectPlugins,
  LocalProjectDatabase,
  MolisWorkLocalHost,
  openProjectVersionStores,
  projectPluginPlatform,
  releaseProjectPlugins,
  renderProjectRuntimeStages,
  seedDemoBoard,
} from "@molis-ai/molis-work-app-local-host";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";

// PG-036 C9 / C-10: Coding's page and each companion's stage (Git, Diff) are drawn by their own
// contributions through the Host's generic stage channel in strictly isolated `srcdoc` frames; no plugin splices HTML into another.

type State = Awaited<ReturnType<typeof ensureProjectPlugins>>;
const repoRoot = process.cwd();
const SHOWN = ["coding", "git", "diff"];
const escape = (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** The page's primitives with `text` answering the key itself, so the markup says which stable key each place uses. */
const model = (shown: readonly string[] = SHOWN) => () => ({ route_prefix: "/p", shown_plugins: shown, primitives: { escape, text: (key: string) => key } });

/** One project with its plugins running, and the stages the Host draws for them. */
async function withProject<T>(run: (store: LocalProjectDatabase, state: State) => Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "coding-companions-"));
  try {
    // In a Home, as every project is: Coding keeps a library in each partition (batch 113 B1), so it runs as its own instance there.
    await new MolisWorkLocalHost({ homeDirectory: directory, completeText: null }).close();
    const file = join(directory, "board.db");
    seedDemoBoard(file);
    const store = new LocalProjectDatabase(file);
    try {
      const state = await ensureProjectPlugins({ store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, homeDirectory: directory, membersWithoutCatalog: "every shipped plugin",
        actions: fakeGoalDirectory(pluginActions(store, DEMO_PROJECT_ID), () => ({})), actorId: "web-user" });
      return await run(store, state);
    } finally {
      await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** `target` with the members `override` names replaced; methods stay bound to `target`, whose private state they read. */
function overriding<T extends object>(target: T, override: Record<string, unknown>): T {
  return new Proxy(target, { get: (object, key) => {
    if (typeof key === "string" && key in override) return override[key];
    const value = Reflect.get(object, key, object);
    return typeof value === "function" ? value.bind(object) : value;
  } });
}

type Platform = NonNullable<ReturnType<NonNullable<State["partitions"]>["platform"]>>;
/**
 * The state with `contribution(pluginId)` answered by `change`, which gets the real answer; everything else is the real one. Every platform the
 * state answers is decorated alike: each plugin's own instance in the partition.
 */
function withContribution(state: State, change: (pluginId: string, real: unknown) => unknown): State {
  const decorated = new Map<string, { real: unknown; value: unknown }>(), platforms = new Map<Platform, Platform>();
  const of = (platform: Platform | null | undefined): Platform | undefined => {
    if (!platform) return undefined;
    let wrapped = platforms.get(platform);
    if (!wrapped) {
      const real = platform.supervisor;
      const supervisor = overriding(real, { contribution: (pluginId: string) => {
        const current = real.contribution(pluginId), cached = decorated.get(pluginId);
        if (cached && cached.real === current) return cached.value;
        const value = change(pluginId, current);
        decorated.set(pluginId, { real: current, value });
        return value;
      } });
      platforms.set(platform, wrapped = overriding(platform, { supervisor }));
    }
    return wrapped;
  };
  const partitions = state.partitions;
  return overriding(state, { ...partitions ? { partitions: overriding(partitions, {
    platform: (pluginId: string) => of(partitions.platform(pluginId)), platforms: () => partitions.platforms().map(platform => of(platform)!) }) } : {} });
}

const stageOf = (html: readonly string[], surface: string) => html.find(item => item.includes(`data-work-surface="${surface}"`)) ?? "";
const stageDocumentOf = (stage: string): string => {
  const match = /<script type="application\/json" data-plugin-document>([\s\S]*?)<\/script>/u.exec(stage);
  return match ? JSON.parse(match[1]!) as string : stage;
};

test("RAC-433 C-10 Coding's stage draws only its own isolated page and never splices another plugin's HTML into its frame", async () => {
  await withProject(async (store, state) => {
    const { html, surfaces, unavailable } = renderProjectRuntimeStages(state, store, { shown: SHOWN, drawn: [], model: model() });
    assert.deepEqual(unavailable, []);
    assert.equal(new Set(surfaces.map(item => item.contribution_id)).size, 3, "one stage for each of the three plugins");
    const coding = stageOf(html, "coding");
    assert.match(coding, /data-coding-workbench/);
    assert.match(coding, /data-coding-directory/);
    assert.match(coding, /data-coding-files-face/, "Coding's own files face draws in Coding's stage");
    // C-10 frame isolation: neither Git nor Diff HTML is spliced into Coding's stage; each renders strictly in its own srcdoc frame.
    assert.doesNotMatch(coding, /data-git-browser|data-git-results/, "Git HTML never splices into Coding's frame");
    assert.doesNotMatch(coding, /data-files-browser|data-files-results/, "retired Files markup never appears in Coding's page");
    assert.doesNotMatch(coding, /data-companion=/);
  });
});

test("RAC-434 each companion's own stage keeps the markup the Coding client fills, built from stable keys of the plugin's own words", async () => {
  await withProject(async (store, state) => {
    const { html } = renderProjectRuntimeStages(state, store, { shown: SHOWN, drawn: [], model: model() });
    for (const [surface, label] of Object.entries({ git: "查看工作区的改动", diff: "打开资料" })) {
      const stage = stageOf(html, surface);
      assert.match(stage, /data-plugin-document/, `${surface} renders inside an opaque plugin frame`);
      const doc = stageDocumentOf(stage);
      assert.match(doc, new RegExp(`data-coding-companion="workbench"[^>]*data-companion="${surface}"`), `${surface} keeps its companion hooks`);
      assert.match(stage, /hidden/, `${surface} starts hidden until the client shows it`);
      assert.ok(doc.includes(label), `${surface} draws its own stage words: ${label}`);
      assert.doesNotMatch(doc, new RegExp(`>${surface}\\.stage\\.`));
    }
    const git = stageDocumentOf(stageOf(html, "git"));
    assert.match(git, /data-git-browser/); assert.match(git, /data-git-results/);
    // A list companion reaches the files it compares through the platform's 资料, which every project page has, so the
    // way is the same whichever plugins the project shows (Files, the plugin it used to name, retired in batch 06).
    assert.match(stageDocumentOf(stageOf(html, "diff")), /data-companion-open="materials"/);
    const without = renderProjectRuntimeStages(state, store, { shown: ["coding", "diff"], drawn: [], model: model(["coding", "diff"]) }).html;
    assert.match(stageDocumentOf(stageOf(without, "diff")), /data-companion-open="materials"/);
    assert.equal(stageOf(without, "git"), "", "a plugin the project does not show draws no stage");
  });
});

test("RAC-435 an embedded plugin that is not running leaves its place in Coding's page empty; the page and the other embedded plugins still draw", async () => {
  await withProject(async (store, state) => {
    const stopped = withContribution(state, (pluginId, real) => pluginId === "920e5488-c8d1-41dc-a336-5bcfd3581a69" ? undefined : real);
    const { html } = renderProjectRuntimeStages(stopped, store, { shown: SHOWN, drawn: [], model: model() });
    const coding = stageOf(html, "coding");
    assert.match(coding, /data-coding-workbench/);
    assert.match(coding, /data-coding-files-face/, "Coding's own files face still draws");
    assert.doesNotMatch(coding, /data-git-browser|data-git-results/, "Git's places are empty");
  });
});

test("RAC-436 an embedded surface that fails leaves its place empty and the page draws", async () => {
  await withProject(async (store, state) => {
    const failing = withContribution(state, (pluginId, real) => {
      const contribution = real as { kind?: string; views?: Array<{ descriptor: unknown }> } | undefined;
      if (pluginId !== "920e5488-c8d1-41dc-a336-5bcfd3581a69" || contribution?.kind !== "app") return real;
      return { ...contribution, views: (contribution.views ?? []).map(view => ({ descriptor: view.descriptor, render: () => { throw new Error("the surface failed"); } })) };
    });
    const { html, unavailable } = renderProjectRuntimeStages(failing, store, { shown: SHOWN, drawn: [], model: model() });
    const coding = stageOf(html, "coding");
    assert.match(coding, /data-coding-workbench/);
    assert.doesNotMatch(coding, /data-git-browser|data-git-results/, "Git's places are empty");
    assert.match(coding, /data-coding-files-face/, "Coding's own files face still draws");
    assert.ok(unavailable.some(stage => stage.surface === "git"), "Git's own stage, which fails the same way, is the unavailable shell");
    assert.ok(!unavailable.some(stage => stage.surface === "coding"));
  });
});

test("RAC-437 a companion whose page is not there gets the unavailable shell with the reason, not a stage the Host made up", async () => {
  await withProject(async (store, state) => {
    const missing = withContribution(state, (pluginId, real) => pluginId === "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb" ? undefined : real);
    const { html, unavailable, surfaces } = renderProjectRuntimeStages(missing, store, { shown: SHOWN, drawn: [], model: model() });
    assert.equal(stageOf(html, "diff"), "");
    assert.deepEqual(unavailable.map(stage => stage.surface), ["diff"]);
    assert.ok(unavailable[0]!.reason.length > 0);
    assert.ok(!surfaces.some(item => item.contribution_id === "io.molis.work.native.diff.ui.v1"), "a missing view has no rendered pair; the unavailable stage prevents catalog recovery");
    assert.match(stageOf(html, "coding"), /data-coding-workbench/);
  });
});

// RAC-438 / B27G-08: who in the Host reaches Coding or a companion. Each module specifier of each file (static and type
// imports, re-exports, and literal import() or require() anywhere in the file) that names one of those packages, any subpath, or a
// relative path into its directory; the one allowed edge is the generated registry to the package's own ./registration.
const CODING_PACKAGES = ["coding", "git", "diff", "files"] as const;
const REGISTRY = "plugin-registry.generated.ts";
function hostSources(dir: string): Array<[string, string]> {
  return (readdirSync(dir, { recursive: true }) as string[]).filter(file => /\.(?:ts|mts)$/.test(file))
    .map(file => [file.split("\\").join("/"), readFileSync(join(dir, file), "utf8")] as [string, string]);
}
function codingPluginEdges(files: ReadonlyArray<readonly [string, string]>, hostDir = "apps/local-host/src"): string[] {
  const edges: string[] = [];
  for (const [file, text] of files) {
    for (const { spec, line } of parseImports(file, text, { deep: true }) as Array<{ spec: string; line: number }>) {
      const relativeTarget = spec.startsWith(".") ? posix.normalize(posix.join(hostDir, posix.dirname(file), spec)) : null;
      for (const name of CODING_PACKAGES) {
        const named = spec === `@molis-ai/molis-work-plugin-${name}` || spec.startsWith(`@molis-ai/molis-work-plugin-${name}/`)
          || relativeTarget === `plugins/native/${name}` || Boolean(relativeTarget?.startsWith(`plugins/native/${name}/`));
        if (named && !(file === REGISTRY && spec === `@molis-ai/molis-work-plugin-${name}/registration`)) edges.push(`${file}:${line} ${spec}`);
      }
    }
  }
  return edges;
}

test("B27G-08 a companion reached from any Host subdirectory, by any import form, is caught; the registry's edge and other modules pass", () => {
  const registry: [string, string] = [REGISTRY, 'import { registration as gitRegistration } from "@molis-ai/molis-work-plugin-git/registration";\n'];
  assert.deepEqual(codingPluginEdges([registry, ["deep/nested/other.ts", 'import y from "./local.js";\n']]), []);
  const caught = (text: string, file = "deep/nested/leak.ts") => codingPluginEdges([registry, [file, text]]);
  assert.deepEqual(caught('import { codingManifest } from "@molis-ai/molis-work-plugin-coding";\n'), ["deep/nested/leak.ts:1 @molis-ai/molis-work-plugin-coding"]);
  assert.deepEqual(caught('import type { GitState } from "@molis-ai/molis-work-plugin-git";\n'), ["deep/nested/leak.ts:1 @molis-ai/molis-work-plugin-git"]);
  assert.deepEqual(caught('export { diffLines } from "@molis-ai/molis-work-plugin-diff/contract";\n'), ["deep/nested/leak.ts:1 @molis-ai/molis-work-plugin-diff/contract"]);
  assert.deepEqual(caught('export async function later() { return import("@molis-ai/molis-work-plugin-files"); }\n'), ["deep/nested/leak.ts:1 @molis-ai/molis-work-plugin-files"]);
  assert.deepEqual(caught('const diff = () => require("@molis-ai/molis-work-plugin-diff/registration");\n'), ["deep/nested/leak.ts:1 @molis-ai/molis-work-plugin-diff/registration"]);
  assert.deepEqual(caught('import { x } from "../../../../../plugins/native/git/src/index.js";\n', "a/b/leak.ts"), ["a/b/leak.ts:1 ../../../../../plugins/native/git/src/index.js"]);
  assert.deepEqual(caught('import { registration } from "@molis-ai/molis-work-plugin-git/registration";\n', "deep/registry-copy.ts"), ["deep/registry-copy.ts:1 @molis-ai/molis-work-plugin-git/registration"], "only the generated registry has the allowed edge");
  assert.deepEqual(caught('const text = "import(\\"@molis-ai/molis-work-plugin-git\\")"; // @molis-ai/molis-work-plugin-diff\n'), [], "a string or a comment is not an import");
});

test("RAC-438 the Host has no file of its own for Coding: coding-surface.ts is gone, Coding is no hybrid, and only the supervisor starts the companions", () => {
  assert.equal(existsSync(join(repoRoot, "apps/local-host/src/coding-surface.ts")), false);
  const dir = join(repoRoot, "apps/local-host/src");
  // Since PG-067 the supervisor starts a companion from its registration's `project_runtime`, and the Host reaches that registration
  // only through the generated registry (#1299 PR-B4): no other Host file names Coding or a companion's package. Every file under the Host's
  // src/, at any depth, read from its syntax tree. Files (BL-616, RAC-2530) retired in batch 06: not even the registry names it.
  const host = hostSources(dir);
  assert.deepEqual(codingPluginEdges(host), [], "the registry's ./registration is the Host's only edge to Coding and its companions");
  for (const name of CODING_PACKAGES) {
    const reached = host.some(([file, text]) => file === REGISTRY && text.includes(`"@molis-ai/molis-work-plugin-${name}/registration"`));
    assert.equal(reached, name !== "files", name === "files" ? "the registry no longer reaches the retired Files" : `the registry reaches ${name}`);
  }
  assert.match(readFileSync(join(dir, "project-plugins.ts"), "utf8"), /projectRuntimeDeclarations\(\)[^;]*registeredNativePlugin\(entry,\s*homeDirectory\)/s,
    "the supervisor starts the companions from their registrations' project_runtime");
  // The supervisor's definition runs the bundled built-in in the single ExtensionHost, registered as code the Host owns (X-1a, 113-5 ②).
  assert.match(readFileSync(join(dir, "native-plugin-release-artifact.ts"), "utf8"), /function registeredNativePlugin[\s\S]+const definition = registerHostCode\(builtinCodeDefinition\(/u);
  // The one stage module draws any plugin's page from its declarations: it names no plugin. The Plugin Runtime and the plugin
  // SDK are the platform, not plugins, so their package names are not a plugin's name (#1274 reads the supervisor's state type).
  assert.doesNotMatch(readFileSync(join(dir, "project-plugin-stages.ts"), "utf8"), /molis-work-plugin-(?!runtime"|sdk["/])|["'`](coding|files|git|diff)["'`]/);
});

test("RAC-439 BL-521 the Host has no route hook that reads Files for a consumer of its outputs: a change of the workspace settings reaches Files as an event", () => {
  const dir = join(repoRoot, "apps/local-host/src");
  assert.equal(existsSync(join(dir, "project-plugin-input-refresh.ts")), false, "the file that held the hook is gone");
  const left = readdirSync(dir).filter(file => file.endsWith(".ts")
    && /codingRouteHooks|filesOutputsRefresh|readsFilesOutputs|ProjectPluginRouteHooks/.test(readFileSync(join(dir, file), "utf8")));
  assert.deepEqual(left, [], "no file of the Host names the hook or reads Files' outputs on its own");
  // The route entry takes no hook before a route; it only lets the input graph settle after the plugin answered.
  const entry = readFileSync(join(dir, "project-plugin-http.ts"), "utf8");
  assert.doesNotMatch(entry, /hooks|beforeDispatch/);
  assert.doesNotMatch(readFileSync(join(dir, "plugin-route-operations.ts"), "utf8"), /beforeDispatch/);
});

test("RAC-449 C-10 Coding declares no cross-plugin HTML slots and Git declares no coding-targeted surfaces", async () => {
  await withProject(async (_store, state) => {
    const coding = projectPluginPlatform(state, "4195638c-0ef3-4d89-9f95-e97baad5e8c8")?.supervisor.contribution("4195638c-0ef3-4d89-9f95-e97baad5e8c8");
    const git = projectPluginPlatform(state, "920e5488-c8d1-41dc-a336-5bcfd3581a69")?.supervisor.contribution("920e5488-c8d1-41dc-a336-5bcfd3581a69");
    if (coding?.kind !== "app" || git?.kind !== "app") throw new Error("Coding and Git must be running as apps");
    assert.deepEqual((coding.views ?? []).flatMap(view => view.descriptor.slots), [], "Coding opens no cross-plugin HTML splice slots");
    const gitTargets = (git.views ?? []).flatMap(view => view.descriptor.surfaces ?? []).map(surface => surface.target_slot_id);
    assert.ok(gitTargets.every(target => !target.startsWith("coding.")), `Git targets only workbench slots, got ${gitTargets.join(", ")}`);
  });
});

// RAC-2682: the actual route owner alone may publish; foreign stages cannot inherit the port.
test("RAC-2682 only the actual page owner publishes and a failed main render adopts nothing", async () => {
  await withProject(async (store, state) => {
    for (const fail of [false, true]) {
      const seen: Array<{ pluginId: string; surface: string; page: boolean }> = [];
      const wrapped = withContribution(state, (pluginId, real) => {
        const contribution = real as { kind?: string; views?: UiContribution<StagePageModel>[] } | undefined;
        if (contribution?.kind !== "app") return real;
        return { ...contribution, views: contribution.views?.map(view => ({ ...view, render: (request: Parameters<typeof view.render>[0]) => {
          seen.push({ pluginId, surface: request.surface, page: Boolean(request.model.page) });
          if (pluginId === codingManifest.plugin_uuid && request.surface === "workbench") {
            request.model.page?.publish({ title: "Actual owner" });
            if (fail) throw new Error("main render failed after publication");
          }
          return view.render(request);
        } })) };
      });
      const result = renderProjectRuntimeStages(wrapped, store, { shown: SHOWN, drawn: [], page_owner: codingManifest.plugin_uuid,
        model: () => ({ ...model()(), page: { publish() { assert.fail("caller-supplied publisher escaped"); } } }) });
      assert.ok(seen.some(entry => entry.pluginId !== codingManifest.plugin_uuid), "other stages rendered independently");
      assert.ok(seen.filter(entry => entry.pluginId !== codingManifest.plugin_uuid).every(entry => !entry.page), "no foreign plugin stage receives the publisher");
      if (fail) {
        assert.equal(result.page, undefined);
        assert.ok(result.unavailable.some(entry => entry.surface === "coding"));
      } else {
        assert.equal(result.page?.parts.title, "Actual owner");
        assert.match(result.page!.html, /data-coding-workbench/);
        assert.doesNotMatch(result.html.join(""), /data-coding-workbench/, "the page anchor is its only copy");
      }
    }
  });
});
