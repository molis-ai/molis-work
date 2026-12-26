import assert from "node:assert/strict";
import test from "node:test";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Blueprint } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { carriedOf, type WorkflowStep } from "@molis-ai/molis-work-plugin-workflows";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { adopt, hostWithProject, plugin, scene, states } from "./fixtures/scene-adoption.js";

test("S-blueprint-consent-context: a scene never installs a missing plugin, never turns on one the person switched off here, and never connects an account", async t => {
  const { user, open, home, withCatalog, project } = await hostWithProject(t);
  const pages = builtinPluginUuid("pages"), missing = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: pages, enabled: true }] });
  const disabled = () => withCatalog({ homeDirectory: home }, catalog => catalog.disabledPartitionPlugins(project.project_id));
  await withCatalog({ homeDirectory: home }, catalog => catalog.setPartitionPluginDisabled(project.project_id, pages, LOCAL_PERSON_ACTOR_ID, true));
  const before = await open();
  const result = await adopt(user, scene({ off: plugin(pages), gone: plugin(missing, "看板"), calendar: { kind: "connection", category: "calendar", purpose: { literal: "查空闲" } } }), "bounds");
  assert.deepEqual(result.decisions, { off: "owner_disabled", gone: "not_installed", calendar: "needs_connection" });
  assert.deepEqual(result.applied.steps, [
    { part_id: "off", state: "skipped", reason: "owner_disabled" }, { part_id: "gone", state: "skipped", reason: "not_installed" },
    { part_id: "calendar", state: "needs_connection", category: "calendar" },
  ]);
  assert.deepEqual([await open(), await disabled()], [before, [pages]], "nothing in the space changed");
});

test("S-blueprint-consent-context: undoing a scene that put a plugin away leaves off what the person brought back and switched off since", async t => {
  const { user, home, withCatalog, project } = await hostWithProject(t), pages = builtinPluginUuid("pages");
  const add = () => user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: pages, enabled: true }] });
  await add();
  const { applied } = await adopt(user, scene({ away: { ...plugin(pages), put_away: true } as never }), "put-away");
  await add();
  await withCatalog({ homeDirectory: home }, catalog => catalog.setPartitionPluginDisabled(project.project_id, pages, LOCAL_PERSON_ACTOR_ID, true));
  const { undo } = await user.invoke(blueprintActions.revert, { adoption_id: applied.adoption_id, request_id: "undo" });
  assert.deepEqual(states(undo.steps), { away: "revision_changed" });
  assert.deepEqual(await withCatalog({ homeDirectory: home }, catalog => catalog.disabledPartitionPlugins(project.project_id)), [pages]);
  // The person adding it again is what switches it on.
  await add();
  assert.deepEqual(await withCatalog({ homeDirectory: home }, catalog => catalog.disabledPartitionPlugins(project.project_id)), []);
});

test("S-blueprint-consent-context: a saved setup is read, kept and deleted only by its person and carries no account, and a workflow in it leaves behind what was picked and starting by itself", async t => {
  const { user, host, project } = await hostWithProject(t), client = host.actionClient(project.reference), person = await host.localPersonContext(project.reference);
  const setup = (proposal: Blueprint["parts"][number]["proposal"]): Blueprint => ({ title: { literal: "放映活动" }, parts: [{ part_id: "one", required: false, layer: "project", proposal }], steps: [] });
  const pages = setup(plugin(builtinPluginUuid("pages"))), { setup: { source: { setup_id } } } = await user.invoke(blueprintActions.setupSave, { blueprint: pages });
  await assert.rejects(user.invoke(blueprintActions.setupSave, { blueprint: setup({ kind: "connection", category: "mail", purpose: { literal: "收信" } }) }), { code: "actions.input_invalid" });
  const assistant = bindActionClient(client, () => ({ ...person, audience: "agent", principal: { kind: "assistant" } })), attempts = [
    assistant.invoke(blueprintActions.setupCapture, {}), assistant.invoke(blueprintActions.setupRead, { setup_id }), assistant.invoke(blueprintActions.setupSave, { setup_id, blueprint: pages }), assistant.invoke(blueprintActions.setupDelete, { setup_id })];
  for (const attempt of await Promise.allSettled(attempts)) assert.ok(attempt.status === "rejected" && /^actions\.(forbidden|missing)$/u.test(attempt.reason.code), JSON.stringify(attempt));
  assert.deepEqual((await user.invoke(blueprintActions.setupRead, { setup_id })).blueprint, pages, "nothing of it changed");

  const steps: WorkflowStep[] = [{ step_id: "step-send1", type: "ability", action: { capability_id: "mail.send", provider_id: "mail" }, title: "发信", group: "邮箱", subject: { owner: "mail", kind: "thread", id: "thread-1", title: "报名" },
    input: { thread_id: { value: "thread-1" }, account: { value: "me@example.test" }, to: { value: "contact-9", label: "林澈" }, body: { value: "您好" } } }];
  const carried = carriedOf({ title: "回信", steps, start: { watch: { owner: "mail", kind: "thread", id: "thread-1", title: "报名" } } }, () => []);
  assert.deepEqual([(carried.steps[0] as { input: unknown }).input, "subject" in carried.steps[0]!, carried.time], [{ body: { value: "您好" } }, false, undefined]);
});
