import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionCallContext, ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest, PluginOutputsClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CODING_CHANGESET_TYPE, DIFF_CHANGESET_SCHEMA_VERSION, DIFF_CHANGESET_TYPE, FILE_SNAPSHOT_TYPE, type CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { createDiffPlugin, DIFF_LABELS, DIFF_PLUGIN_ID, diffActions, type DiffSource, type DiffView } from "@molis-ai/molis-work-plugin-diff";
import { renderDiff } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, icon, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { keepLibraryVersion, withLibraryBodies } from "./fixtures/library-versions.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { shownDiff } from "./diff-browser.js";
import { diffPageText } from "./fixtures/diff-page-text.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";
// PG-062. Diff owns its words and its comparison. The page receives data and renders it in its own browser.

const SOURCE = "ed2c566f-e8cf-4967-ab3d-74c8b30ce39b", ACTOR = "tester", HAN = /[一-鿿]/;
const type = { artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: 1 };
const changeType = { artifact_type_id: DIFF_CHANGESET_TYPE, schema_version: DIFF_CHANGESET_SCHEMA_VERSION };
const gitChange = { workspace: { workspace_id: "ws", name: "Project" }, path: ["b.ts"], before_exists: true, after_exists: true, before: "old\n", after: "new\n", source: { kind: "comparison", comparison_id: "c" } };
const snapshot = (text: string, workspaceId = "ws") => ({ workspace: { workspace_id: workspaceId, name: "Project" }, path: ["a.ts"], text });
/** What the Host drew before: the page's translator (with the drawing Plugin's words, as it is that Plugin's surface), the design system's escape and icons. */
const pagePrimitives = (locale: ActionLocale, ...plugins: string[]) => ({ escape: escapeHtml, text: pageText(locale, ...plugins), icon: (name: string) => icon(name as Parameters<typeof icon>[0]) });
/** The same for Diff: its sentences with values in them matched to its messages first, as the Host's Diff renderer did. */
const diffPrimitives = (locale: ActionLocale) => ({ ...pagePrimitives(locale), text: diffPageText(locale) });

const source: PluginDefinition & { outputs?: PluginOutputsClient } = {
  manifest: {
    plugin_uuid: SOURCE, name: SOURCE,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "artifact:write", reason: "Hand on a snapshot" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    process_items: { produces: [type, changeType], consumes: [] }, ui: { contributions: [], views: [] },
    ports: { inputs: [], outputs: [{ port: "after", ...type }, { port: "change", ...changeType }] },
  } satisfies PluginManifest,
  async start(context) { assert.ok(context.services?.outputs); source.outputs = context.services.outputs; return { views: [] }; },
};

type Platform = { invoke<Output>(definition: typeof diffState, caller: Partial<ActionCallContext>, input?: object): Promise<Output>; pickChange(): void; publish(text: string, workspaceId?: string): void; pinBefore(text: string): Promise<void>; archiveChange(): Promise<void>; pinRun(change: CodingChangeSet): Promise<void> };

async function withPlatform(run: (project: Platform) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), "companion-state-html-")), databasePath = join(directory, "project.db");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const options = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const artifacts = new ArtifactsModule(options), actions = pluginActions(store, DEMO_PROJECT_ID);
  const platform = createPluginPlatform({ actions, db: store.db, project_id: DEMO_PROJECT_ID, actor_id: ACTOR, artifacts, processItems: new ProcessItemsModule(options),
    ui: new UiHost(), home: null, privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  try {
    // Diff reads the 成果 bound to `before` through `services.artifacts.content`; without a Home, the test's store answers for the Host's reader.
    const diff = createDiffPlugin();
    const report = await platform.start([{ definition: source }, preinstalledEntry(platform, { ...diff, start: context => diff.start(withLibraryBodies(context, directory)) })]);
    assert.deepEqual(report.failed, []); assert.deepEqual(report.blocked, []);
    platform.wiring.selectInputGroup(DIFF_PLUGIN_ID, "snapshots");
    platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: ACTOR,
      target_plugin_id: DIFF_PLUGIN_ID, target_port: "after", source_plugin_id: SOURCE, source_port: "after", origin: "user" });
    platform.wiring.bind({ project_id: DEMO_PROJECT_ID, actor_id: ACTOR,
      target_plugin_id: DIFF_PLUGIN_ID, target_port: "git-changeset", source_plugin_id: SOURCE, source_port: "change", origin: "user" });
    await run({
      invoke: async <Output>(definition: typeof diffState, caller: Partial<ActionCallContext>, input: object = {}) => {
        const locale = caller.locale ?? "zh", packs = [pagePack("diff", "zh")];
        if (locale !== "zh") packs.push(pagePack("diff", locale));
        const restore = installTextForTest({ locale, packs });
        try {
          return await actions.client.invoke({ actor_id: ACTOR, project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read"], ...caller }, definition, input) as Output;
        } finally { restore(); }
      },
      pickChange: () => { source.outputs!.publish({ port: "change", content: { kind: "inline", payload: gitChange } }); },
      publish: (text, workspaceId) => { source.outputs!.publish({ port: "after", content: { kind: "inline", payload: snapshot(text, workspaceId) } }); },
      // A 成果 keeps its body as a reference (batch 111-3b); the project database is outside a Home, so its directory keeps it.
      pinBefore: async text => {
        const { artifact } = await keepLibraryVersion(directory, artifacts, { ...pinnedArtifact("before"), project_id: DEMO_PROJECT_ID, actor_id: ACTOR, artifact_id: "before", version: 1, ...type,
          producer: { plugin_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93" },
          payload: snapshot(text) });
        platform.wiring.bindArtifact({ target_plugin_id: DIFF_PLUGIN_ID, target_port: "before", actor_id: ACTOR, version_uuid: artifact.version_uuid });
      },
      archiveChange: async () => {
        const { artifact } = await keepLibraryVersion(directory, artifacts, { ...pinnedArtifact("change"), project_id: DEMO_PROJECT_ID, actor_id: ACTOR, artifact_id: "change", version: 1, ...changeType,
          producer: { plugin_id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93" }, payload: gitChange });
        platform.wiring.bindArtifact({ target_plugin_id: DIFF_PLUGIN_ID, target_port: "git-changeset", actor_id: ACTOR, version_uuid: artifact.version_uuid });
        artifacts.commands.archiveVersion({ version_uuid: artifact.version_uuid, project_id: DEMO_PROJECT_ID, actor_id: ACTOR });
      },
      pinRun: async change => {
        const { artifact } = await keepLibraryVersion(directory, artifacts, { ...pinnedArtifact("run"), project_id: DEMO_PROJECT_ID, actor_id: ACTOR,
          artifact_id: "run", version: 1, artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1, producer: { plugin_id: SOURCE }, payload: change });
        platform.wiring.bindArtifact({ target_plugin_id: DIFF_PLUGIN_ID, target_port: "changeset", actor_id: ACTOR, version_uuid: artifact.version_uuid });
      },
    });
  } finally {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id, { preserve_enabled: true });
    store.close(); rmSync(directory, { recursive: true, force: true });
  }
}

const diffState = { ...diffActions.state, provider_id: DIFF_PLUGIN_ID };

test("PG062-01, PG062-02: Diff sends data and its browser shows the comparison in the page language", async () => {
  await withPlatform(async project => {
    // With no binding, the browser renders an empty comparison from the waiting state.
    for (const locale of ["zh", "en", "ja"] as const) {
      const diff = await project.invoke<{ view: DiffView }>(diffState, { locale });
      assert.deepEqual(Object.keys(diff), ["view", "sources"]);
      const html = await shownDiff(locale, diff.view);
      assert.equal(diff.view.message, diffPageText("zh")("diff.waiting.snapshots"));
      // The page says it as a heading and the next step, in its own language.
      const read = diffPageText(locale), message = read("diff.empty.title"), recovery = read("diff.empty.body");
      assert.equal(html, renderDiff({ labels: DIFF_LABELS, view: { ...diff.view, message, recovery }, primitives: diffPrimitives(locale) }));
      assert.match(html, /#icon-git-compare/);
      const menu = pageText(locale);
      for (const key of ["workbench.picker.pin-snapshot", "workbench.materials-reader.as-before", "workbench.materials-reader.as-after"]) {
        assert.ok(html.includes(menu(key)), `the empty comparison names the actual menu item: ${key} (${locale})`);
      }
      for (const held of ["before", "after"] as const) {
        const half = await shownDiff(locale, diff.view, [{ group: "snapshots", ready: false, pinned: [held] }]);
        assert.ok(half.includes(menu(held === "before" ? "workbench.materials-reader.before" : "workbench.materials-reader.after")));
        assert.ok(half.includes(menu("workbench.picker.pin-snapshot")));
        assert.ok(half.includes(menu(held === "before" ? "workbench.materials-reader.as-after" : "workbench.materials-reader.as-before")));
        assert.ok(!half.includes(menu(held === "before" ? "workbench.materials-reader.as-before" : "workbench.materials-reader.as-after")));
      }
    }
    await project.pinBefore("original <b>\n"); project.publish("changed <b>\n");
    for (const locale of ["zh", "en"] as const) {
      const diff = await project.invoke<{ view: DiffView }>(diffState, { locale });
      assert.deepEqual(Object.keys(diff), ["view", "sources"]);
      const html = await shownDiff(locale, diff.view);
      assert.equal(diff.view.phase, "ready");
      const rows = renderDiff({ labels: DIFF_LABELS, sides: false, fold_context: 3, view: diff.view, primitives: diffPrimitives(locale) });
      assert.ok(html.endsWith(rows), `Diff keeps the shared comparison and its escaped lines (${locale})`);
      const head = html.slice(0, -rows.length), read = diffPageText(locale);
      for (const [label, side] of [["diff.sides.before", diff.view.before!], ["diff.sides.after", diff.view.after!]] as const) {
        assert.ok(head.includes(read(label, { path: side.path, version: side.content_version })), `${locale} ${label} keeps both file and version`);
      }
      assert.ok(head.includes(read("diff.sides.held-snapshots", { workspace: diff.view.after!.workspace_name })));
      assert.match(html, /original &lt;b&gt;/); assert.doesNotMatch(html, /original <b>/, "a line's text is escaped");
      if (locale === "en") assert.doesNotMatch(html.replace(/<[^>]*>/g, ""), HAN, "the English page gets English words");
    }
    for (const locale of ["zh", "en", "ja"] as const) {
      const page = await project.invoke<{ view: DiffView }>(diffState, { locale });
      const consumed = await project.invoke<{ view: DiffView }>(diffState, { audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, locale });
      assert.deepEqual(consumed, page, "the consuming plugin receives the same comparison without markup");
    }

    project.publish("changed <b>\n", "another-workspace");
    const chinese = await project.invoke<{ view: DiffView }>(diffState, { locale: "zh" });
    const english = await project.invoke<{ view: DiffView }>(diffState, { locale: "en" });
    assert.deepEqual(english.view, chinese.view, "the language of the requesting page does not change the comparison result");
    assert.deepEqual([english.view.mismatch, english.view.rows, english.view.before?.workspace_id, english.view.after?.workspace_id,
      english.view.message, english.view.recovery], [true, [], "ws", "another-workspace", "这两个文件版本来自不同的项目文件夹，无法直接对比。", "返回「项目资料」重新指定对比前后的两个文件版本。"]);
    assert.match(await shownDiff("zh", chinese.view), /这两个文件版本来自不同的项目文件夹，无法直接对比。<\/strong><p>返回「项目资料」重新指定对比前后的两个文件版本。/);
    assert.match(await shownDiff("en", english.view), /These two file versions are from different project folders and can’t be compared\.<\/strong><p>Return to Project materials and choose both versions to compare again\./);
  });
});

test("PG062-03: a model, a workflow or an MCP client reads the view alone, and its output declares only structured data (V-16)", async () => {
  for (const definition of [diffActions.state]) {
    const schema = definition.action.output_schema as { properties: Record<string, unknown>; required: readonly string[] };
    assert.deepEqual(Object.keys(schema.properties), ["view", "sources"]); assert.deepEqual(schema.required, ["view"]);
  }
  await withPlatform(async project => {
    for (const phase of ["waiting", "ready"] as const) {
      if (phase === "ready") { await project.pinBefore("a\n"); project.publish("b\n"); }
      const { view, sources } = await project.invoke<{ view: DiffView; sources: DiffSource[] }>(diffState, { locale: "en" });
      const { display, ...facts } = view;
      assert.equal(facts.phase, phase);
      if (phase === "waiting") assert.ok(display?.message);
      for (const audience of ["agent", "workflow", "mcp"] as const) {
        const result = await project.invoke<{ view: DiffView }>(diffState, { audience, locale: "en" });
        assert.deepEqual(result, { view: facts, sources }, `${diffState.capability_id} for ${audience} preserves only the facts`);
      }
    }
  });
});

test("91B-3 Diff: every kind of input with content can be read by name, whichever one the project has selected", async () => {
  await withPlatform(async project => {
    const read = (input: object = {}) => project.invoke<{ view: DiffView; sources: DiffSource[] }>(diffState, {}, input);
    const told = ({ sources }: { sources: DiffSource[] }) => sources.map(({ group, ready, pinned }) => [group, ready, pinned]);
    assert.deepEqual(told(await read()), [["snapshots", false, []], ["change-set", false, []], ["git-change-set", false, []]]);

    project.pickChange();
    project.publish("second\n");
    const half = await read();
    assert.deepEqual(told(half), [["snapshots", false, ["after"]], ["change-set", false, []], ["git-change-set", true, ["git-changeset"]]]);
    assert.deepEqual([half.view.group, half.view.phase], ["snapshots", "waiting"], "the selected group stays the default");
    // With only one of the two versions pinned, the page asks for the other and nothing else.
    const next = await shownDiff("en", half.view, half.sources);
    assert.ok(next.includes(diffPageText("en")("diff.empty.need-before")));
    assert.ok(next.includes(pageText("en")("workbench.materials-reader.as-before")));

    const git = await read({ group: "git-change-set" });
    assert.deepEqual([git.view.group, git.view.phase, git.view.after?.path], ["git-change-set", "ready", "b.ts"]);
    assert.deepEqual(git.view.rows.map(row => [row.kind, row.text]), [["delete", "old"], ["insert", "new"]]);
    assert.deepEqual([(await read({ group: "change-set" })).view.phase, (await read({ group: "change-set" })).view.rows], ["waiting", []]);

    await project.pinBefore("first\n");
    const both = await read({ group: "snapshots" });
    assert.deepEqual(told(both)[0], ["snapshots", true, ["before", "after"]]);
    assert.deepEqual(both.view, (await read()).view);
    assert.deepEqual((await read()).view.group, "snapshots", "reading another group selects nothing");
    await assert.rejects(project.invoke(diffState, { permissions: [] }, { group: "git-change-set" }), { code: "actions.forbidden" });

    // A change that has been archived is not offered: the page would open on it and find nothing.
    await project.archiveChange();
    const archived = await read({ group: "git-change-set" });
    assert.deepEqual([told(archived)[2], archived.view.phase], [["git-change-set", false, []], "waiting"]);
  });
});

test("Diff keeps each proposal’s own approval and outcome when the same path and text recur", async () => {
  const receipts = [
    ["rejected", "not-applied", "diff.review.rejected"],
    ["approved", "unknown", "diff.review.unknown"],
    ["approved", "failed", "diff.review.failed"],
    ["cancelled", "not-applied", "diff.review.cancelled"],
    ["pending", "not-applied", "diff.review.pending"],
    ["approved", "not-applied", "diff.review.not-applied"],
    ["approved", "applied", "diff.review.applied"],
  ] as const;
  await withPlatform(async project => {
    await project.pinRun({ scope: "run-frozen", run_id: "run", applied: false, coverage: "text-reviews",
      origin: { session_id: "session", runtime_session_id: "runtime", workspace_id: "ws", workspace_name: "Notes" },
      files: receipts.map(([decision, execution], index) => ({ path: "notes.txt", kind: "added", added_lines: 1, removed_lines: 0,
        review: { review_id: String(index), before_text: null, after_text: "New note\n", decision, execution } })) });
    for (const [change_index, [decision, execution, key]] of receipts.entries()) {
      const input = { group: "change-set", change_index };
      const { view } = await project.invoke<{ view: DiffView }>(diffState, {}, input);
      assert.deepEqual(view.review, { decision, execution });
      assert.deepEqual(view.display?.fileReviews, receipts.map(([decision, execution]) => ({ decision, execution })),
        "only the ordered outcomes cross into the file menu, with no other proposals' text");
      assert.equal(view.rows[0]?.text, "New note");
      const { view: facts } = await project.invoke<{ view: DiffView }>(diffState, { audience: "mcp" }, input);
      assert.deepEqual(facts.review, view.review);
      assert.equal(facts.display, undefined);
      for (const locale of ["zh", "en", "ja"] as const) {
        const read = diffPageText(locale), html = await shownDiff(locale, view);
        assert.ok(html.slice(0, html.indexOf("</header>")).includes(read(key)), `${locale} ${key} on the selected file`);
        assert.equal(html.includes(read("diff.notice.proposed-create")), execution !== "applied");
        assert.equal(html.includes(read("diff.notice.created")), execution === "applied");
      }
    }
  });
});
