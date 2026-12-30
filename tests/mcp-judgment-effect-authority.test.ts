import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError, bindActionClient, type JudgmentSlot } from "@molis-ai/molis-work-contracts/platform/actions";
import { withCallId, type subjectOfferChoices } from "@molis-ai/molis-work-kernel";
import { functionContextActions, ruleFunctionAction } from "@molis-ai/molis-work-module-judgment-rules";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { revokeMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { judgeWith } from "./fixtures/judgment-provider.js";
import { openTestHome } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

// The time limit only catches a hang: 13-16 s on macOS, and Linux CI runs about 2.3-2.5 times slower (user, 2026-10-15).
test("W3-09-AUTH-03 a client whose access is withdrawn while the model answers records nothing on Home, neither the answer nor a failure", { timeout: 90_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let held = false, models = 0;
  const home = await openTestHome(t, { host: { functions: { provider: judgeWith(async () => {
    models++;
    if (held) { entered.resolve(); await release.promise; }
    return { choice: "finish" };
  }) } } });
  t.signal.addEventListener("abort", () => release.resolve(), { once: true });
  const project = await home.createProject("Home judgment authority", ["feed", "inbox"].map(builtinPluginUuid));
  const entry = await home.host.withProject(project.reference, async runtime => {
    const feed = createLocalFeedApplication(runtime.store.db);
    const source = (await createLocalFeedSourceService(runtime.store.db, project.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "example/research", research_source: "effect-authority" } })).source;
    const item = feed.ingestItem({ source, externalId: "home-scene-effect", title: "Actual inbox work", summary: "A real Home subject", body: "Original facts",
      occurredAt: new Date().toISOString(), attention: false }).item;
    return feed.ensureInboxEntryForFeedItem(project.project_id, item.item_id, "manual").entry;
  });
  try {
    const clientId = "runtime:home-judgment-authority", directory = await home.inspect(clientId, project.project_id);
    const evaluate = directory.find(view => view.capability_id === "home.judgment.evaluate");
    assert.ok(evaluate);
    assert.deepEqual([...evaluate.action.permissions].sort(), ["home:read", "model:invoke"].sort());
    const owners = ["feed.subject.read", "inbox.subject.read", "inbox.actions.prepare", "inbox.entry.status"];
    const ownerActions = directory.filter(view => owners.includes(view.capability_id) && view.action.audiences.includes("mcp"));
    assert.deepEqual(ownerActions.map(view => view.capability_id).sort(), owners.sort());
    const personActions = home.host.actionClient(project.reference);
    const { choices } = await personActions.invoke(await home.host.localPersonContext(project.reference), { capability_id: "home.actions.choices" }, { subject_kind: "inbox_entry" }) as { choices: ReturnType<typeof subjectOfferChoices> };
    const choice = choices.find(value => value.offer_id === "inbox.done");
    assert.ok(choice?.availability.available);
    const dismiss = choices.find(value => value.offer_id === "inbox.dismiss");
    assert.ok(dismiss?.availability.available);
    const functionsPath = `/projects/${project.project_id}/api/functions`;
    const { function: draft } = await home.web.post<{ function: JudgmentRuleRecord }>(functionsPath, { primitive: "choice", function_key: "effect_home_rule", name: "Actual Home rule" });
    const { function: rule } = await home.web.post<{ function: JudgmentRuleRecord }>(`${functionsPath}/${draft.id}`, { instructions: "Recommend the available finish action", criteria: [{ key: "finish", description: "Finish this entry" }, { key: "dismiss", description: "Dismiss this entry" }],
      use_id: "home.dock", use_owner: "system.home", subject_kinds: ["inbox_entry"],
      option_map: { finish: choice.key, dismiss: dismiss.key } });
    const judgment = ruleFunctionAction(rule);
    assert.deepEqual(judgment.action.permissions, ["functions:invoke"], "the judgment does not itself grant Home's independent permissions");
    const person = await home.host.localPersonContext(project.reference);
    await personActions.invoke(person, { capability_id: "home.judgment.write" }, { function_key: rule.function_key });
    const configured = await personActions.invoke(person, { capability_id: "home.judgment.read" }, {}) as { slot: JudgmentSlot };
    assert.ok(configured.slot.enabled);
    const used = [...ownerActions, judgment, evaluate, functionContextActions.history];
    const savedGrants = await home.grant(clientId, project.project_id, used.filter(view => view.action.scope !== "home"));
    const granted = savedGrants.find(grant => grant.capability_id === evaluate.capability_id && grant.provider_id === evaluate.provider.provider_id);
    assert.ok(granted?.enabled);
    const mcp = await home.mcp(clientId, project.project_id), actions = bindActionClient(mcp.client, () => mcp.caller);
    const input = { subjects: [{ kind: "inbox_entry", id: attentionEntryKey(entry) }] };
    const before = (await actions.invoke(functionContextActions.history, {})).judgments;
    held = true;
    const callId = randomUUID();
    const pending = withCallId(callId, async () => {
      try { await mcp.client.invoke(mcp.caller, evaluate, input); return undefined; } catch (error) { return error; }
    });
    await Promise.race([entered.promise, pending.then(error => { throw new Error("Settled before the model was asked", { cause: error }); })]);
    await revokeMcpAction(home.web, { clientId, projectId: granted.project_id, action: granted });
    held = false; release.resolve();
    const refused = await pending;
    assert.ok(refused instanceof ActionError);
    assert.match(refused.code, /^mcp\.(?:action|permission)_revoked$/u);
    // RAC-2671: across the MCP process hop the client reads it as a refusal (403, so `forbidden`), no longer as a mistake in its input (400).
    assert.equal(refused.kind, "forbidden");
    assert.deepEqual((await actions.invoke(functionContextActions.history, {})).judgments, before, "neither the answer nor a failure was saved");
    await home.host.withProject(project.reference, runtime => assert.deepEqual(createLocalFeedApplication(runtime.store.db).getInboxEntry(project.project_id, entry.entry_id), entry));
    assert.deepEqual((await personActions.invoke(person, { capability_id: "home.judgment.read" }, {}) as { slot: JudgmentSlot }).slot, configured.slot);
    assert.ok(home.host.callLog);
    const rows = home.host.callLog.find(callId);
    assert.equal(rows.filter(row => row.capability_id === evaluate.capability_id && !row.ok).length, 1, "the call log keeps that it was refused");
    await home.grant(clientId, project.project_id, [evaluate]);
    await mcp.client.invoke(mcp.caller, evaluate, input);
    const recovered = (await actions.invoke(functionContextActions.history, {})).judgments;
    assert.equal(recovered.length, before.length + 1);
    assert.equal(recovered.at(0)?.function_key, rule.function_key);
    assert.equal(models, 2);
  } finally { held = false; release.resolve(); }
});
