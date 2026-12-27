import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ActionDefinition, ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginInteractionClient, PluginInteractionNextSteps } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantCard } from "@molis-ai/molis-work-contracts/services/assistant";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { renderInteractionNextSteps, renderInteractionOperation, renderInteractionQuestion } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InteractionOperationView, InteractionQuestionView, InteractionStepRow } from "@molis-ai/molis-work-contracts/platform/ui";
import { createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { codePackageServices, serviceAction, servicesCode } from "./fixtures/code-package-services.js";

// S-56 (specs/archive/repository-anti-corruption/privileges.md PG-062): `services.interaction` draws the platform's question card, action card
// and next-step row for a plugin's own page. It is given to every activation without a permission because it only draws: every string
// the plugin passes comes out escaped, a result link leaving this Home is not drawn, a value of another shape is refused rather than drawn
// half, and drawing writes no record. An installed code package gets the same client across the ExtensionHost, with no grant either.

const PROBE = "15cbf9b2-cc90-4952-a861-7869ca887d0b", ACTOR = "tester", HAN = /[一-鿿]/u;
const HOSTILE = `<script>alert("x")</script>`;
const raw = <T>(value: unknown) => value as T;
const refused = (code: string) => (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === code);

const card = (change: Partial<AssistantCard> = {}): AssistantCard => ({
  card_id: "rename-1", revision: 1, run_id: null, title: "Rename", summary: "Renames the note", provider: "Probe", capability_title: "Rename note",
  capability_id: "probe.rename", effect: "local_write", fields: [{ key: "name", label: "Name", value: "Plan", editable: false }], missing: [], status: "ready",
  created_at: "2026-10-23T00:00:00.000Z", updated_at: "2026-10-23T00:00:00.000Z", ...change });
const question = (change: Partial<AgentPendingQuestion> = {}): AgentPendingQuestion => ({
  pending_id: "ask-1", kind: "clarification", prompt: "Which plan?", options: [{ value: "a", label: "Plan A" }], allows_free_text: true, ...change });
const hostileCard = card({ card_id: `c1" onclick="steal()`, title: `Rename ${HOSTILE}`, summary: `<img src=x onerror=steal()>`, capability_title: `<b>bold</b>`,
  fields: [{ key: "name", label: `<i>label</i>`, value: `<svg onload=steal()>`, editable: false }], status: "done", outcome: { literal: `<u>done</u>` },
  presentation: { summary: "Renamed", title: `<h1>t</h1>`, text: `<iframe src=x>`, link: { label: "Open", href: "javascript:steal()" } } });
const hostileQuestion = question({ pending_id: `q" autofocus onfocus="steal()`, prompt: HOSTILE, options: [{ value: `"><script>`, label: `<img src=x onerror=steal()>` }] });
const hostileSteps: PluginInteractionNextSteps = { questions: [hostileQuestion], cards: [hostileCard], finished: true,
  follow_ups: [{ id: `"><script>x</script>`, label: `<img src=x onerror=steal()>`, source: HOSTILE }] };
const MARKUP = [`<script>alert`, `<script>x`, `<img src=x`, `<svg onload`, `<iframe src`, `<h1>t`, `<b>bold`, `<i>label`, `<u>done`, `onclick="steal`, `onfocus="steal`, "javascript:"];

const draw: ActionDefinition<Record<string, never>, Controls> = { capability_id: "interaction-probe.draw", operation: "query",
  action: { title: "画交互件", description: "用平台的交互渲染画一张操作卡、一个问题和下一步行", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" } } };

/** A plugin that declares no permission at all: what its activation is given, and an action drawing in the language of its call. */
function probe() {
  const given: { interaction?: PluginInteractionClient } = {};
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: PROBE, name: "Interaction probe",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: [] }, actions: [draw], artifacts: { produces: [], consumes: [] }, ui: { contributions: [], views: [] } },
    async start(context) {
      given.interaction = context.services?.interaction;
      const interaction = given.interaction;
      return { views: [], actions: [{ ...draw, handle: async () => {
        assert.ok(interaction);
        return { card: await interaction.card(card()), question: await interaction.question(question()),
          next: await interaction.nextSteps({ questions: [], cards: [card()], follow_ups: [{ id: "again", label: "Again", source: "Probe" }] }) };
      } }] };
    },
  };
  return { definition, given };
}

type Controls = { card: InteractionOperationView; question: InteractionQuestionView; next: InteractionStepRow };
const renderSteps = (row: InteractionStepRow) => renderInteractionNextSteps(row.steps, row.label, { max: row.steps.length });

async function withProbe(run: (rig: { interaction: PluginInteractionClient; drawIn(locale: ActionLocale): Promise<Controls>; cursor(): unknown }) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), "plugin-interaction-")), databasePath = join(directory, "project.db");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const options = { db: store.db, appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const actions = pluginActions(store, DEMO_PROJECT_ID), plugin = probe();
  const platform = createPluginPlatform({ actions, db: store.db, project_id: DEMO_PROJECT_ID, actor_id: ACTOR, artifacts: new ArtifactsModule(options), processItems: new ProcessItemsModule(options),
    ui: new UiHost(), home: null, privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  try {
    const report = await platform.start([{ definition: plugin.definition }]);
    assert.deepEqual(report.failed, []); assert.deepEqual(report.blocked, []);
    assert.ok(plugin.given.interaction, "an activation that declared no permission is given the drawings");
    const caller = { actor_id: ACTOR, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
    const view = (await actions.client.discover(caller)).find(value => value.capability_id === draw.capability_id);
    assert.ok(view, "the running plugin publishes its drawing action in the directory");
    const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    await run({ interaction: plugin.given.interaction,
      drawIn: async locale => await actions.client.invoke({ ...caller, locale }, reference, {}) as Controls,
      cursor: () => store.eventCursor(DEMO_PROJECT_ID) });
  } finally {
    await platform.closeCoordination();
    for (const record of platform.runtime.list()) if (record.state === "running") await platform.runtime.stop(record.install_id, { preserve_enabled: true });
    store.close(); rmSync(directory, { recursive: true, force: true });
  }
}

test("S-56 every string a plugin passes is escaped, and a result link leaving this Home is not drawn", async () => {
  await withProbe(async ({ interaction, cursor }) => {
    const before = cursor();
    const drawn = [
      renderInteractionOperation(await interaction.card(hostileCard)),
      renderInteractionQuestion(await interaction.question(hostileQuestion)),
      renderSteps(await interaction.nextSteps(hostileSteps)),
    ];
    for (const html of drawn) {
      assert.ok(html.length > 0);
      for (const markup of MARKUP) assert.equal(html.includes(markup), false, `${markup} is drawn as text, not markup`);
    }
    assert.match(drawn[0]!, /&lt;script&gt;alert/u);
    assert.match(drawn[2]!, /&lt;img src=x onerror=steal\(\)&gt;/u);
    // Off this Home is not drawn as a link; a path on it is (the check is not vacuous).
    const away = await interaction.card(card({ status: "done", presentation: { summary: "Renamed", link: { label: "Open", href: "//evil.example/x" } } }));
    assert.equal(renderInteractionOperation(away).includes("evil.example"), false);
    const home = await interaction.card(card({ status: "done", presentation: { summary: "Renamed", link: { label: "Open", href: "/projects/p/notes/1" } } }));
    assert.match(renderInteractionOperation(home), /href="\/projects\/p\/notes\/1"/u);
    assert.deepEqual(cursor(), before, "drawing writes no record");
    assert.ok(Object.isFrozen(interaction));
  });
});

test("S-56 a value of another shape is refused, not drawn half", async () => {
  await withProbe(async ({ interaction }) => {
    const invalid = refused("host.plugin_interaction_invalid");
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), status: "pwned" })), invalid);
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), effect: "<b>" })), invalid);
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), fields: "Name" })), invalid);
    await assert.rejects(interaction.card(raw<AssistantCard>(null)), invalid);
    await assert.rejects(interaction.question(raw<AgentPendingQuestion>({ prompt: "Which plan?" })), invalid);
    await assert.rejects(interaction.question(raw<AgentPendingQuestion>({ ...question(), questions: "all" })), invalid);
    await assert.rejects(interaction.nextSteps(raw<PluginInteractionNextSteps>(null)), invalid);
    await assert.rejects(interaction.nextSteps(raw<PluginInteractionNextSteps>({ questions: [], cards: [{}] })), invalid);
    await assert.rejects(interaction.nextSteps(raw<PluginInteractionNextSteps>({ questions: [], cards: [], follow_ups: [{ id: "again", label: 1, source: "Probe" }] })), invalid);
    // Nested fields are where a top-level check would let a value through and the drawing would throw or draw half (the P3).
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), fields: [{ key: "name", label: "Name", value: "Plan", editable: "yes" }] })), invalid);
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), fields: [{ ...card().fields[0]!, options: [{ value: "a", label: 1 }] }] })), invalid);
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), missing: [{ field: "name" }] })), invalid);
    await assert.rejects(interaction.card(raw<AssistantCard>({ ...card(), status: "done", presentation: { summary: "Renamed", link: { label: "Open" } } })), invalid);
    await assert.rejects(interaction.question(raw<AgentPendingQuestion>({ ...question(), options: [{ value: "a", label: 1 }] })), invalid);
    await assert.rejects(interaction.question(raw<AgentPendingQuestion>({ ...question(), questions: [{ prompt: "Which?" }] })), invalid);
    await assert.rejects(interaction.nextSteps(raw<PluginInteractionNextSteps>({ questions: [], cards: [], finished: "yes" })), invalid);
  });
});

test("S-56 drawn in the language of the plugin's call", async () => {
  await withProbe(async ({ drawIn }) => {
    const render = async (locale: ActionLocale) => {
      const { card, question, next } = await drawIn(locale);
      assert.ok(card.target && question.footer && next.steps.length, "the action returns localized data");
      return runWithLocale(locale, () => [renderInteractionOperation(card), renderInteractionQuestion(question), renderSteps(next)]);
    };
    const zh = await render("zh"), en = await render("en");
    for (const html of Object.values(zh)) assert.match(html, HAN);
    for (const html of Object.values(en)) { assert.ok(html.length > 0); assert.doesNotMatch(html, HAN); }
  });
});

test("S-56 an installed code package draws through the same client across the ExtensionHost, with no grant, and a value of another shape is refused with the Host's code", { timeout: 60_000 }, async t => {
  await withProbe(async ({ interaction, cursor }) => {
    const before = cursor();
    const plugin = await (await codePackageServices(t)).start(servicesCode({
      draw: `const out = { card: await services.interaction.card(input.card), steps: await services.interaction.nextSteps(input.steps) };
        try { await services.interaction.card({ ...input.card, status: "pwned" }); out.shape = "drawn"; } catch (error) { out.shape = error.code; }
        return out;`,
    }), { interaction });
    const drawn = await plugin.call("draw", { card: hostileCard, steps: hostileSteps }, { definition: serviceAction("draw", { operation: "query" }) }) as { card: InteractionOperationView; steps: InteractionStepRow; shape: string };
    assert.ok(drawn.card.target && drawn.steps.steps.length);
    const rendered = renderInteractionOperation(drawn.card);
    for (const html of [rendered, renderSteps(drawn.steps)]) {
      assert.ok(html.length > 0);
      for (const markup of MARKUP) assert.equal(html.includes(markup), false, `${markup} is drawn as text, not markup`);
    }
    assert.match(rendered, /&lt;script&gt;alert/u);
    assert.equal(drawn.shape, "host.plugin_interaction_invalid");
    assert.deepEqual(cursor(), before, "drawing writes no record");
  });
});
