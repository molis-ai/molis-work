import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { mcpActionReference } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, bindActionClient, retainActionAuthority, type ActionDefinition, type ActionSceneBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { recordedCallId, subjectOfferChoices, withCallId } from "@molis-ai/molis-work-kernel";
import { functionContextActions, ruleFunctionAction } from "@molis-ai/molis-work-module-judgment-rules";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { revokeMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { allowClientActions, clientGrants } from "./fixtures/mcp-client-grants.js";
import { openTestHome } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

// The time limit only catches a hang: 13-16 s on macOS, and Linux CI runs about 2.3-2.5 times slower (user, 2026-10-15).
test("W3-09-AUTH-03 a real published function cannot consume Home Dock after its independent scene permission is revoked", { timeout: 90_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let returned = false, scenePermissionsChecked = false, held = true, models = 0;
  const call: ActionDefinition = { capability_id: "fixture.home.consume", operation: "command", action: {
    title: "Consume the configured Home judgment", description: "Call the real scene with an originating function permission", kind: "operation", effect: "local_write",
    scope: "project", scheduling: "concurrent", audiences: ["mcp"], permissions: ["functions:invoke"], subject_kinds: [],
    required_scene: { scene_id: "home.dock", version: 1 }, input_schema: { type: "object" },
  } };
  const home = await openTestHome(t, { host: {
    functions: { env: { TYPESAFE_API_KEY: "fixture-only" }, provider: { async evaluate(_key, record) {
      models++; returned = true;
      return { primitive: record.primitive, choice: "finish", probabilities: { finish: 1, dismiss: 0 }, confidence: null, model: record.model, noul: null, score: null, legend: null };
    } } },
    actionAvailability: async (caller, action) => {
      // This is the real Home consumer's later directory/policy wait, after Kernel's scene permission check.
      // Raw MCP authority inspection has no allowed_actions and cannot enter this barrier.
      if (held && returned && scenePermissionsChecked && action.capability_id === call.capability_id
        && caller.allowed_actions?.some(reference => reference.capability_id === call.capability_id)) {
        entered.resolve(); await release.promise;
      }
      return { available: true };
    },
  } });
  t.signal.addEventListener("abort", () => release.resolve(), { once: true });
  const project = await home.createProject("Home scene authority", ["feed", "inbox"].map(builtinPluginUuid));
  const entry = await home.host.withProject(project.reference, async runtime => {
    const feed = createLocalFeedApplication(runtime.store.db);
    const source = (await createLocalFeedSourceService(runtime.store.db, project.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "example/research", research_source: "effect-authority" } })).source;
    const item = feed.ingestItem({ source, externalId: "home-scene-effect", title: "Actual inbox work", summary: "A real Home subject", body: "Original facts",
      occurredAt: new Date().toISOString(), attention: false }).item;
    return feed.ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual").entry;
  });
  let bindingId: string | undefined;
  const dispose = home.host.actionRegistry(project.reference).registerProvider({ provider: {
    provider_id: "a8d18c48-31da-4c87-bb71-fadc57cda2e8", title: "Real scene caller", kind: "system", project_id: project.project_id,
  }, definitions: [call], handlers: [{ ...call, handle: caller => {
    assert.ok(bindingId);
    const origin = retainActionAuthority(caller, { ...call, provider_id: "a8d18c48-31da-4c87-bb71-fadc57cda2e8" }, caller.beforeEffect);
    return home.host.sceneClient(project.reference).runScene({ ...origin, validate_permissions: async permissions => {
      await origin.validate_permissions?.(permissions);
      if (returned && permissions.includes("home:read")) scenePermissionsChecked = true;
    } }, { scene_id: "home.dock", version: 1 }, bindingId, { kind: "inbox_entry", id: attentionEntryKey(entry) });
  } }] });
  try {
    const clientId = "runtime:home-scene-authority", directory = await home.inspect(clientId, project.project_id);
    const scenePermission = directory.find(view => view.capability_id === "home.judgment.evaluate");
    assert.ok(scenePermission);
    assert.deepEqual([...scenePermission.action.permissions].sort(), ["home:read", "model:invoke"].sort());
    const owners = ["feed.subject.read", "inbox.subject.read", "inbox.actions.prepare", "inbox.entry.status"];
    const ownerActions = directory.filter(view => owners.includes(view.capability_id) && view.action.audiences.includes("mcp"));
    assert.deepEqual(ownerActions.map(view => view.capability_id).sort(), owners.sort());
    assert.ok(ownerActions.every(view => !view.action.permissions.includes("home:read")));
    const { choices } = await home.web.post<{ choices: ReturnType<typeof subjectOfferChoices> }>(`/projects/${project.project_id}/api/home/actions/choices`, { subject_kind: "inbox_entry" });
    const choice = choices.find(value => value.offer_id === "inbox.done");
    assert.ok(choice?.availability.available);
    const dismiss = choices.find(value => value.offer_id === "inbox.dismiss");
    assert.ok(dismiss?.availability.available);
    // Prepare the real binding through protected owner HTTP first: a scene-dependent MCP grant cannot create that binding.
    const functionsPath = `/projects/${project.project_id}/api/functions`;
    const { function: draft } = await home.web.post<{ function: JudgmentRuleRecord }>(functionsPath, { primitive: "choice", function_key: "effect_home_scene", name: "Actual Home scene rule" });
    const { function: rule } = await home.web.post<{ function: JudgmentRuleRecord }>(`${functionsPath}/${draft.id}`, { instructions: "Recommend the available finish action", criteria: [{ key: "finish", description: "Finish this entry" }, { key: "dismiss", description: "Dismiss this entry" }],
      scene_id: "home.dock", scene_version: 1, scene_provider_id: "system.home", subject_kinds: ["inbox_entry"],
      scene_map: { finish: choice.key, dismiss: dismiss.key }, action_map: { finish: choice.action, dismiss: dismiss.action } });
    await home.web.post(`${functionsPath}/${draft.id}/preview`, { input: "Original inbox work" });
    const judgment = ruleFunctionAction(rule);
    assert.deepEqual(judgment.action.permissions, ["functions:invoke"], "the judgment does not itself grant Home's independent permissions");
    const configured = await home.web.post<{ binding: ActionSceneBinding }>(`/projects/${project.project_id}/api/home/dock-judgment`, { function_key: rule.function_key });
    assert.ok(configured.binding.enabled); bindingId = configured.binding.binding_id;
    // The client's switch in the project is turned on with these allows; a Home-wide action among them (the published judgment) passes on
    // that switch, since the access settings keep an outside client's allows per space (batch 113 BLIND-14).
    const used = [...ownerActions, judgment, scenePermission, functionContextActions.history, call];
    assert.ok(used.some(view => view.action.scope === "home"));
    const savedGrants = await home.grant(clientId, project.project_id, used.filter(view => view.action.scope !== "home"));
    const sceneGrant = savedGrants.find(grant => grant.capability_id === scenePermission.capability_id && grant.provider_id === scenePermission.provider.provider_id);
    assert.ok(sceneGrant?.enabled);
    const mcp = await home.mcp(clientId, project.project_id), actions = bindActionClient(mcp.client, () => mcp.caller);
    const before = (await actions.invoke(functionContextActions.history, {})).judgments;
    const modelCount = models;
    returned = false; scenePermissionsChecked = false;
    const callId = randomUUID();
    const pending = withCallId(callId, async () => {
      try { return { result: await mcp.client.invoke(mcp.caller, call, {}), error: undefined, recorded: recordedCallId() }; }
      catch (error) { return { result: undefined, error, recorded: recordedCallId() }; }
    });
    await Promise.race([entered.promise, pending.then(() => { throw new Error("Scene settled before its real consumer's later availability wait"); })]);
    // A client holds a permission through the actions it may call (batch 113 BLIND-14), so the scene's own `home:read` is withdrawn by
    // turning off every action that carries it: the scene's action through the access settings, and the others (a Home-wide one included)
    // as the same settings store them. The originating action itself stays on. What is stored is read from the permission service itself,
    // since loading a directory here would wait on the test's held availability check.
    await revokeMcpAction(home.web, { clientId, projectId: sceneGrant.project_id, action: sceneGrant });
    const carriers = directory.filter(view => view.action.permissions.includes("home:read") && view.capability_id !== scenePermission.capability_id);
    assert.ok(carriers.every(view => !call.action.permissions.includes("home:read") && view.capability_id !== call.capability_id));
    await allowClientActions(home.host, clientId, project.project_id, carriers, false);
    const current = new Map((await clientGrants(home.host, clientId)).flatMap(row => {
      const action = mcpActionReference(row.capability);
      return action ? [[action.capability_id, row.effect] as const] : [];
    }));
    assert.equal(current.get(call.capability_id), "allow");
    assert.equal(current.has(judgment.capability_id), false, "the Home-wide judgment passes on the switch, no allow of its own");
    assert.equal(current.get(scenePermission.capability_id), "deny");
    for (const view of carriers) assert.equal(current.get(view.capability_id), "deny", view.capability_id);
    held = false; release.resolve(); const outcome = await pending;
    assert.ok(outcome.error instanceof ActionError);
    assert.equal(outcome.error.code, "mcp.permission_revoked");
    // RAC-2671: across the MCP process hop the client reads it as a refusal (403, so `forbidden`), no longer as a mistake in its input (400).
    assert.equal(outcome.error.kind, "forbidden");
    assert.equal(outcome.recorded, callId);
    assert.deepEqual((await actions.invoke(functionContextActions.history, {})).judgments, before, "neither successful consumption nor failure bookkeeping was saved");
    await home.host.withProject(project.reference, runtime => assert.deepEqual(createLocalFeedApplication(runtime.store.db).getInboxEntry(project.project_id, entry.entry_id), entry));
    assert.deepEqual((await home.web.get<{ binding: ActionSceneBinding }>(`/projects/${project.project_id}/api/home/dock-judgment`)).binding, configured.binding);
    assert.ok(home.host.callLog);
    const rows = home.host.callLog.find(callId);
    assert.equal(rows.filter(row => row.capability_id === call.capability_id && row.code === "mcp.permission_revoked" && !row.ok && !row.refused).length, 1);
    assert.equal(rows.filter(row => row.capability_id === judgment.capability_id && row.ok).length, 1, "the lawful completed judgment is a diagnostic row, not a saved scene fact");
    await home.grant(clientId, project.project_id, [scenePermission]);
    await mcp.client.invoke(mcp.caller, call, {});
    const recovered = (await actions.invoke(functionContextActions.history, {})).judgments;
    assert.equal(recovered.length, before.length + 1);
    assert.equal(recovered.at(0)?.function_key, rule.function_key);
    assert.equal(models, modelCount + 2);
    await home.host.withProject(project.reference, runtime => assert.deepEqual(createLocalFeedApplication(runtime.store.db).getInboxEntry(project.project_id, entry.entry_id), entry));
  } finally { held = false; release.resolve(); dispose(); }
});
