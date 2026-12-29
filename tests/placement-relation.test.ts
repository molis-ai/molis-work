import { fakeActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  defineTaskServesAction,
  ActionError, PERSONAL_SPACE_PROJECT_ID, SUBJECT_CONTEXT_OUTPUT_SCHEMA, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, definePlacementRelationAction, subjectContext,
  type ActionAvailability, type ActionCallContext, type ActionClient, type ActionMetadata, type ActionReference, type ActionSubject, type ActionView, type PlacementRelationRole,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { createContextLedger, createContextLedgerSchema, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import {
  PLACEMENT_LEDGER_ACCESS, PlacementService, carryObjectKeptVersions, discoverConvertTargets,
  prepareCarriedKeptVersions, type KeptVersionLibraryPort, type PlacementPorts, type PlacementScope,
} from "@molis-ai/molis-work-service-placement";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack, pageText } from "./fixtures/page-text.js";

/**
 * PG-032, batch 44 C1: placement keeps the person's relation between an object and a target its owner keeps (a document's Goal) without
 * knowing which plugin owns it. Each part of the owner's relation declares its role (`placement_relation`) in the platform's shape
 * (`definePlacementRelationAction`); placement finds them in the directory by that. These tests run the real service over a hand-made
 * directory, with a relation that is not Goals' (onto `topic`), so what they prove is that no plugin is named.
 */

const NOTE = { kind: "note", id: "n1", project_id: "q4" };
const caller: ActionCallContext = { actor_id: "web-user", project_id: "q4", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
const PART_ACTION: Record<PlacementRelationRole, string> = { list: "attached", bind: "attach", release: "detach", candidates: "pick", create: "make" };
const keyOf = (target: string) => JSON.stringify(["attached", "q4", "topic", target, "note", "n1"]);

const view = (provider: string, title: string, capability: string, operation: "query" | "command", action: ActionMetadata, availability: ActionAvailability = { available: true }): ActionView =>
  ({ capability_id: capability, provider_id: provider, operation, action, provider: { provider_id: provider, plugin_id: provider, title, kind: "plugin" }, availability });

function reader(provider: string, kind: string, title = "笔记"): ActionView {
  return view(provider, title, `${provider}.read.${kind}`, "query", { title: "读取", description: "读取", scope: "project", audiences: ["user"], permissions: [], kind: "query", effect: "read",
    subject_kinds: [kind], input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE, input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA });
}

/**
 * A plugin that keeps a relation onto `kind` (named `relation`, the kind by default): each part it offers declares its role, with
 * `unavailable` ones present but refused. Calls land in `calls` by capability id, and their inputs in `inputs`.
 */
function owner(provider: string, kind: string, parts: readonly PlacementRelationRole[], unavailable: readonly PlacementRelationRole[] = [], relation = kind): ActionView[] {
  return parts.map(role => {
    const definition = definePlacementRelationAction(relation, role, `${provider}.${PART_ACTION[role]}`, { kinds: [], title: PART_ACTION[role], description: PART_ACTION[role],
      permissions: [], audiences: ["user"], ...(role === "list" ? { target: { kind, noun: "话题" } } : {}) });
    return view(provider, "话题", definition.capability_id, definition.operation, definition.action,
      unavailable.includes(role) ? { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件" } : { available: true });
  });
}

function directory(views: readonly ActionView[], calls: string[], notes: { attached_to?: ActionSubject[] } = {}, inputs: Map<string, unknown> = new Map()): ActionClient {
  const t1 = { kind: "topic", id: "t1" };
  const reply = (reference: ActionReference, input: unknown): unknown => {
    const id = reference.capability_id;
    if (id.endsWith(".attached")) return { targets: [t1] };
    if (id.endsWith(".attach")) return { targets: [t1, (input as { target: ActionSubject }).target] };
    if (id.endsWith(".detach")) return { targets: [] };
    if (id.endsWith(".pick")) return { items: [{ subject: t1, current: true }], next_cursor: null };
    if (id.endsWith(".make")) return { targets: [{ kind: "topic", id: "t9" }, t1] };
    const subject = (input as { subject_id: string }).subject_id;
    if (id.endsWith(".read.topic")) return subjectContext({ subject: { kind: "topic", id: subject }, revision: "1", title: "第一个话题", content: "" });
    return subjectContext({ subject: { kind: "note", id: subject }, revision: "r7", title: "一份笔记", content: "正文", ...(notes.attached_to ? { attached_to: notes.attached_to } : {}) });
  };
  return fakeActionClient({
    discover: async () => views,
    invoke: async (_context, reference, input) => { calls.push(reference.capability_id); inputs.set(reference.capability_id, input); return reply(reference, input); },
  });
}

function ledgerDatabase(db: DatabaseSync): ContextLedgerDatabase {
  const run = <T>(operation: () => T): T => {
    if (db.isTransaction) return operation();
    db.exec("BEGIN IMMEDIATE");
    try { const value = operation(); db.exec("COMMIT"); return value; } catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  return { exec: sql => db.exec(sql), prepare: sql => db.prepare(sql) as never, transaction: <T>(operation: () => T) => Object.assign(() => run(operation), { immediate: () => run(operation) }) };
}

function serviceOver(t: { after(fn: () => void): void }, client: ActionClient): PlacementService {
  const db = new DatabaseSync(":memory:");
  createContextLedgerSchema(ledgerDatabase(db));
  t.after(() => db.close());
  const titles = new Map<string, string>();
  const ports: PlacementPorts = {
    ledger: createContextLedger(ledgerDatabase(db), { authorize: access => access.actor_id === PLACEMENT_LEDGER_ACCESS.actor_id }),
    spaces: async () => [{ project_id: "q4", title: "Q4", kind: "project" }],
    scope: async () => ({ client, caller }),
    titles: { get: (kind, id) => titles.get(`${kind}:${id}`) ?? null, set: (kind, id, title) => { titles.set(`${kind}:${id}`, title); } },
    text: pageText("zh"),
  };
  return new PlacementService(ports);
}

const FIVE: readonly PlacementRelationRole[] = ["list", "bind", "release", "candidates", "create"];
const TOPIC = { kind: "topic", id: "t1" };
const makeTopic = (request_id: string) => ({ source: NOTE, to: { attach_kind: "topic" }, to_project_id: "q4", request_id, payload: { title: "一个话题", body: "内容" } });

test("RAC-631 a relation another plugin keeps is listed, attached, released, offered and created by the same code, and the provider is whoever declares it", async t => {
  const calls: string[] = [], inputs = new Map<string, unknown>();
  const first = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"), reader("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", "话题")];
  const service = serviceOver(t, directory(first, calls, {}, inputs));

  const described = await service.describe(NOTE);
  const attached = described.associations.find(item => item.type === "attached");
  assert.deepEqual([attached?.label, attached?.removable, attached?.key], ["话题「第一个话题」", true, keyOf("t1")]);
  assert.deepEqual(attached?.target, { kind: "attached", project_id: "q4", object: TOPIC, noun: "话题", title: "第一个话题" });
  assert.deepEqual(await service.attachTargets("q4", NOTE), [{ kind: "topic", noun: "话题", targets: [{ id: "t1", title: "第一个话题", current: true }] }]);
  assert.deepEqual(inputs.get("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.pick"), { subject: { kind: "note", id: "n1" } }, "the candidates are asked for the object in hand");
  const other = { kind: "topic", id: "t2" };
  assert.deepEqual(await service.attach(NOTE, "q4", other, "r7"), { key: keyOf("t2") });
  assert.deepEqual(inputs.get("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.attach"), { subject: { kind: "note", id: "n1" }, target: other, read: { title: "一份笔记", revision: "r7" } },
    "what the person read goes with it, so the owner can name it and tell later whether it changed");
  assert.deepEqual(await service.unlink(keyOf("t2")), { removed: true });
  assert.deepEqual(inputs.get("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.detach"), { subject: { kind: "note", id: "n1" }, target: other });
  const made = await service.convert(makeTopic("r1"));
  assert.deepEqual([made.object.kind, made.object.id, made.noun], ["topic", "t9", "话题"], "what is made is the target the owner names first, of the kind the declaration names, with its noun");
  assert.deepEqual(inputs.get("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.make"), { subject: { kind: "note", id: "n1" }, name: "一个话题", request_id: "placement:r1",
    read: { title: "一份笔记", revision: "r7", excerpt: "内容" } });
  assert.ok(["attached", "attach", "detach", "pick", "make"].every(action => calls.includes(`d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.${action}`)), calls.join());

  // Another plugin takes the relation over: the old provider is no longer asked anything.
  const after: string[] = [];
  const second = [...owner("a36a3beb-3382-44f1-ada6-9e3afdbb06ae", "topic", FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"), reader("a36a3beb-3382-44f1-ada6-9e3afdbb06ae", "topic", "主题")];
  const replaced = serviceOver(t, directory(second, after));
  await replaced.describe(NOTE); await replaced.attachTargets("q4", NOTE); await replaced.attach(NOTE, "q4", TOPIC);
  assert.ok(after.some(id => id.startsWith("a36a3beb-3382-44f1-ada6-9e3afdbb06ae.")) && !after.some(id => id.startsWith("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.")), after.join());
});

test("RAC-632 a relation whose provider lacks a part, or has it refused, answers target_unavailable for that part and never calls another", async t => {
  const calls: string[] = [];
  // Releasing is refused here and nothing is offered for creating: attaching still works, the other two do not.
  const views = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", ["list", "bind", "candidates", "release"], ["release"]), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")];
  const service = serviceOver(t, directory(views, calls));
  await assert.rejects(service.unlink(keyOf("t1")), { code: "placement.target_unavailable" });
  await assert.rejects(service.convert(makeTopic("r2")), { code: "placement.target_unavailable" });
  assert.deepEqual(calls.filter(id => /\.(detach|make)$/.test(id)), [], "the parts that were refused or not offered were never called");
  assert.deepEqual(await service.attach(NOTE, "q4", TOPIC), { key: keyOf("t1") });
  // Attaching itself is refused: nothing can be attached or offered, while what is attached can still be taken off.
  const refusedBind = serviceOver(t, directory([...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE, ["bind"]), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")], calls));
  await assert.rejects(refusedBind.attach(NOTE, "q4", TOPIC), { code: "placement.target_unavailable" });
  assert.deepEqual(await refusedBind.attachTargets("q4", NOTE), [], "with no attaching part there is nothing to choose");
  assert.deepEqual(await refusedBind.unlink(keyOf("t1")), { removed: true });
  // Its list part is refused: the relation says neither what it ends on nor what is attached, so every part of it is unavailable.
  const refusedList = serviceOver(t, directory([...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE, ["list"]), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")], calls));
  for (const operation of [refusedList.attach(NOTE, "q4", TOPIC), refusedList.unlink(keyOf("t1")), refusedList.convert(makeTopic("r2b"))]) {
    await assert.rejects(operation, { code: "placement.target_unavailable" });
  }
  // A relation kept in another shape (a background task's `serves`, which the mainline service calls itself) is not placement's to offer.
  const otherShape = owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE).map(entry => ({ ...entry, action: { ...entry.action, input_type: undefined, output_type: undefined } }));
  const foreign: string[] = [];
  const unshaped = serviceOver(t, directory([...otherShape, reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")], foreign));
  assert.deepEqual(await unshaped.attachTargets("q4", NOTE), []);
  await assert.rejects(unshaped.attach(NOTE, "q4", TOPIC), { code: "placement.target_unavailable" });
  assert.deepEqual(foreign.filter(id => id.startsWith("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.")), []);
  // Nobody declares the relation at all: nothing is listed, nothing is offered.
  const none = serviceOver(t, directory([reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")], []));
  assert.deepEqual(await none.attachTargets("q4", NOTE), []);
  assert.deepEqual((await none.describe(NOTE)).associations.filter(item => item.type === "attached"), []);
});

test("R-28 an owner that cannot say now what the object is attached to is told apart from one with nothing to say", async t => {
  const views = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"), reader("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", "话题")];
  const whole = await serviceOver(t, directory(views, [], {})).describe(NOTE);
  assert.deepEqual([whole.associations.length, whole.associations_partial], [1, undefined]);
  const broken = directory(views, [], {}), invoke = broken.invoke.bind(broken);
  const partly = await serviceOver(t, { ...broken, invoke: async (...call: Parameters<typeof invoke>) => {
    if (call[1].capability_id.endsWith(".attached")) throw new Error("the owner is not answering");
    return invoke(...call);
  } } as ActionClient).describe(NOTE);
  assert.deepEqual([partly.associations, partly.associations_partial], [[], true]);
});

test("RAC-633 a reader that leaves attached_to out is described as usual; one that gives them still shows the link it keeps itself", async t => {
  const views = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"), reader("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", "话题")];
  const without = await serviceOver(t, directory(views, [])).describe(NOTE);
  assert.equal(without.state, "ok");
  assert.deepEqual(without.associations.filter(item => !item.removable), []);
  const kept = await serviceOver(t, directory(views, [], { attached_to: [{ kind: "topic", id: "t2" }] })).describe(NOTE);
  const own = kept.associations.filter(item => item.type === "attached" && !item.removable);
  assert.equal(own.length, 1);
  assert.equal(own[0]!.label, "话题「第一个话题」 · 在笔记中关联");
  assert.equal(own[0]!.key, null);
});

test("the bar beside an open object asks only about the actions it uses, never about the whole directory", async t => {
  const calls: string[] = [], asked: string[] = [];
  const unrelated = { ...reader("a36a3beb-3382-44f1-ada6-9e3afdbb06ae", "report"), capability_id: "a36a3beb-3382-44f1-ada6-9e3afdbb06ae.unrelated" };
  const views = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"),
    reader("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", "话题"), unrelated];
  const whole = directory(views, calls);
  const selecting: PlacementScope["client"] = { ...whole,
    discover: async () => { throw new Error("the whole directory was read"); },
    discoverMatching: async (_caller, select) => views.filter(view => { const kept = select(view); if (kept) asked.push(view.capability_id); return kept; }) };
  const described = await serviceOver(t, selecting).describe(NOTE);
  assert.equal(described.state, "ok");
  assert.ok(described.associations.some(item => item.type === "attached"));
  assert.deepEqual(described, await serviceOver(t, whole).describe(NOTE), "the answer is the one the whole directory gives");
  assert.ok(asked.length > 0 && !asked.includes(unrelated.capability_id), asked.join());
});

test("RAC-632 a failing owner does not hide the refusal: the error is the owner's own", async t => {
  const calls: string[] = [];
  const views = owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE);
  const refusing: ActionClient = fakeActionClient({ discover: async () => [...views, reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")], invoke: async (_context, reference, input) => {
    if (reference.capability_id.endsWith(".attach")) throw new ActionError("topics.closed", "话题已关闭", { text_key: "" });
    return await directory(views, calls).invoke(caller, reference, input);
  } });
  await assert.rejects(serviceOver(t, refusing).attach(NOTE, "q4", TOPIC), { code: "topics.closed" });
});

test("RAC-639 two providers declaring a relation onto the same kind in one directory is refused by every operation, and none of their actions is called", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [pagePack("workbench", "zh")] }));
  const calls: string[] = [];
  const providers = ["d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "a36a3beb-3382-44f1-ada6-9e3afdbb06ae"];
  const titles = ["话题", "主题"];
  const both = providers.flatMap((id, i) => owner(id, "topic", FIVE).map(part => ({
    ...part, provider: { ...part.provider, title: titles[i]! },
  })));
  both.push(reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"));
  const partial = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", ["list", "bind", "candidates"]), ...owner("a36a3beb-3382-44f1-ada6-9e3afdbb06ae", "topic", ["bind", "release", "create"]), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")];
  for (const views of [both, partial]) {
    const service = serviceOver(t, directory(views, calls));
    const refused = { code: "placement.relation_ambiguous", kind: "conflict", text_key: "workbench.index.more-than-one-plugin-keeps-relation-link-providers" };
    await assert.rejects(service.describe(NOTE), refused);
    await assert.rejects(service.attachTargets("q4", NOTE), refused);
    await assert.rejects(service.attach(NOTE, "q4", TOPIC), refused);
    await assert.rejects(service.unlink(keyOf("t1")), refused);
    await assert.rejects(service.convert(makeTopic("r-ambiguous")), refused);
  }
  assert.deepEqual(calls.filter(id => /^(?:d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87|a36a3beb-3382-44f1-ada6-9e3afdbb06ae)\./.test(id)), [], "neither provider was asked anything");
  // Both provider ids stay in the details. The person sees their names in a localized list.
  await assert.rejects(serviceOver(t, directory(both, calls)).attachTargets("q4", NOTE), {
    code: "placement.relation_ambiguous", details: { relation: "topic", providers },
    text_args: { providers: { kind: "list", items: titles } },
  });
  // A second provider that is not enabled here is not a competitor: the enabled one keeps the relation alone.
  const disabled = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), ...owner("a36a3beb-3382-44f1-ada6-9e3afdbb06ae", "topic", FIVE, FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"), reader("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", "话题")];
  assert.deepEqual(await serviceOver(t, directory(disabled, calls)).attachTargets("q4", NOTE), [{ kind: "topic", noun: "话题", targets: [{ id: "t1", title: "第一个话题", current: true }] }]);
  assert.ok(calls.includes("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.pick") && !calls.some(id => id.startsWith("a36a3beb-3382-44f1-ada6-9e3afdbb06ae.")), calls.join());
  // Two relations, of two names, ending on the same kind: which keeps a binding would be a guess, so that is refused too.
  const twoNames: string[] = [];
  const named = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), ...owner("a36a3beb-3382-44f1-ada6-9e3afdbb06ae", "topic", FIVE, [], "theme"), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note")];
  await assert.rejects(serviceOver(t, directory(named, twoNames)).attachTargets("q4", NOTE), { code: "placement.relation_ambiguous" });
  assert.deepEqual(twoNames.filter(id => /^(?:d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87|a36a3beb-3382-44f1-ada6-9e3afdbb06ae)\./.test(id)), []);
});

test("RAC-638 what a conversion made says which plugin keeps it, from the owner's reader; with no reader to say, it says nothing and names no kind", async t => {
  const calls: string[] = [];
  const views = [...owner("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", FIVE), reader("36c0caec-8f06-4e7a-b6a8-e3842d06334e", "note"), reader("d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", "topic", "话题")];
  const service = serviceOver(t, directory(views, calls));
  await service.convert(makeTopic("r3"));
  const into = () => ((async () => (await service.describe(NOTE)).associations.find(item => item.type === "derived_into"))());
  const kept = await into();
  assert.equal(kept?.target.kind, "object");
  assert.deepEqual(kept?.target.kind === "object" ? kept.target.plugin : undefined, { plugin_id: "d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87", title: "话题" });
  assert.equal(kept?.label, "已创建 话题《第一个话题》 · 项目「Q4」");
  // The keeper is gone (a disabled plugin): the end still shows, with no plugin to name.
  views.splice(views.findIndex(entry => entry.capability_id === "d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87.read.topic"), 1);
  const gone = await into();
  assert.equal(gone?.target.kind === "object" ? gone.target.plugin : undefined, null);
});

test("RAC-638 Lingguang's words carry no other plugin's object kind", () => {
  const messages = readFileSync(new URL("../plugins/native/lingguang/locales/zh.json", import.meta.url), "utf8");
  assert.doesNotMatch(messages, /lingguang\.fate\.(goal|todo|page|jelly)\b/);
  assert.match(messages, /lingguang\.fate\.into/);
});

test("SLIM-20-L1s placement reads titles only for the candidate page requested", async t => {
  const plugin = "d0b39fa6-fa2b-4c6d-aec1-a2f880b55c87";
  const views = [...owner(plugin, "topic", FIVE), reader(plugin, "topic")];
  const base = directory(views, []);
  const pages: unknown[] = [], titles: string[] = [];
  const client = fakeActionClient({ ...base, invoke: async (context, ref, input) => {
    if (ref.capability_id.endsWith(".pick")) {
      const request = input as { cursor?: string };
      pages.push(request.cursor);
      return { items: [{ subject: { kind: "topic", id: request.cursor ? "b" : "a" }, current: false }],
        next_cursor: request.cursor ? null : "continue" };
    }
    if (ref.capability_id.endsWith(".read.topic")) titles.push((input as { subject_id: string }).subject_id);
    return base.invoke(context, ref, input);
  } });
  const service = serviceOver(t, client);
  const [first] = await service.attachTargets("q4", NOTE);
  assert.deepEqual([pages, titles, first?.next_cursor], [[undefined], ["a"], "continue"]);
  const [second] = await service.attachTargets("q4", NOTE, { cursor: first!.next_cursor, target_kind: "topic" });
  assert.deepEqual([pages, titles, second?.targets.map(row => row.id)], [[undefined, "continue"], ["a", "b"], ["b"]]);
});

test("B-05 discoverConvertTargets deduplicates stations, skips ambiguous relations and those placement cannot call, and names the rest in their owners' words", () => {
  const receive = (provider: string, id: string, title: string, available = true, icon = "file-text", receives?: "table"): ActionView =>
    view(provider, title, `${provider}.receive.${id}`, "command", {
      title, description: title, scope: "project", audiences: ["user"], permissions: [], kind: "operation", effect: "local_write",
      subject_kinds: [id], input_schema: {}, output_schema: {}, workflow_content: { protocol: 1, id, role: "receive", title, icon, ...(receives ? { receives } : {}) },
    }, available ? { available: true } : { available: false, code: "actions.plugin_disabled", reason: "disabled" });
  const views: ActionView[] = [
    receive("p-off", "docs", "Docs", false),
    receive("p-docs", "docs", "Docs", true, "file-text"),
    receive("p-docs-dup", "docs", "Docs Duplicate", true),
    // What a person turns into something is text; this one reads nothing but tables.
    receive("p-rows", "rows", "Rows", true, "database", "table"),
    ...owner("p-topic", "topic", ["list", "create"]),
    ...owner("p-nocreate", "board", ["list"]),
    // Ambiguous relation claimed by two providers is skipped.
    ...owner("p-dup-a", "case", ["list", "create"], [], "shared-rel"),
    ...owner("p-dup-b", "case", ["list", "create"], [], "shared-rel"),
    // Two distinct relations targeting the same subject kind are both skipped.
    ...owner("p-kind-a", "bucket", ["list", "create"], [], "rel-a"),
    ...owner("p-kind-b", "bucket", ["list", "create"], [], "rel-b"),
  ];
  const expected = [
    { kind: "station", id: "docs", to: { station: "docs" }, title: "Docs", icon: "file-text" },
    { kind: "attach", id: "topic", to: { attach_kind: "topic" }, title: "话题" },
  ];
  assert.deepEqual(discoverConvertTargets(views), expected);
  // A background task's `serves` relation is kept in another shape, which the mainline service calls itself: nothing is made into its target here.
  const serves = (["list", "create"] as const).map(role => defineTaskServesAction(role, `p-task.serves.${role}`, ["task"], role, []));
  const tasks = serves.map(definition => view("p-task", "Tasks", definition.capability_id, definition.operation, definition.action));
  assert.deepEqual(discoverConvertTargets([...views, ...tasks]), expected);
  assert.deepEqual(discoverConvertTargets(views, { station: () => "文档", noun: list => list.action.placement_relation!.target!.kind === "topic" ? "主题" : undefined }).map(target => target.title), ["文档", "主题"]);

  // An entry that takes a passage is a place too, unless the plugin's station already makes that kind of object, it only proposes, or it cannot fill itself in.
  const entry = (provider: string, intake_id: string, item_kind: string, over: object = {}) => view(provider, provider, `${provider}.${intake_id}`, "command", { title: intake_id, description: intake_id, scope: "project", audiences: ["user"],
    permissions: [], kind: "operation", effect: "local_write", subject_kinds: [item_kind], input_schema: {}, output_schema: {}, intake: { intake_id, item_kind, title: intake_id, verb: intake_id, describe: "", examples: ["x"], ...over } });
  const entries = [entry("p-tasks", "task", "task"), entry("p-docs", "doc", "docs"), entry("p-goals", "plan", "plan", { effect: "proposes" }), entry("p-draft", "issue", "issue"), entry("p-files", "file", "file", { accepts: [{ kind: "file", hint: "", prepare: { capability_id: "x" } }] })];
  const ready = { ready: (view: ActionView) => view.provider.provider_id !== "p-draft", input: async () => undefined };
  assert.deepEqual(discoverConvertTargets([...views, ...entries], { intake: () => "任务" }, ready),
    [expected[0], { kind: "intake", id: "p-tasks/task", to: { intake: { provider_id: "p-tasks", intake_id: "task" } }, title: "任务" }, expected[1]]);
});

test("B-05 prepareCarriedKeptVersions and carryObjectKeptVersions filter published personal versions, clear local refs, and enforce order", () => {
  const mkVersion = (uuid: string, ordinal: number, localRefs: string | null = "{\"a\":1}"): PluginFixedVersion => ({
    version_uuid: uuid, object_kind: "page", object_id: "p1", ordinal, source_revision: "1",
    artifact_type_id: "pages.doc", schema_version: 1, title: uuid, media_type: "application/json",
    sha256: "abc", size: 10, fixed_at: "2026-12-01T00:00:00.000Z", fixed_by: "person",
    withdrawn_at: null, local_refs_json: localRefs,
  });
  const v1 = mkVersion("v-published", 1), v2 = mkVersion("v-movable", 2);
  let pubCalls = 0;
  const fromPersonal = prepareCarriedKeptVersions([v1, v2], PERSONAL_SPACE_PROJECT_ID, ids => {
    pubCalls += 1;
    assert.deepEqual(ids, ["v-published", "v-movable"]);
    return new Set(["v-published"]);
  });
  assert.equal(pubCalls, 1);
  assert.deepEqual(fromPersonal, [{ ...v2, local_refs_json: null }]);
  // Non-personal partitions never query personal-space publications.
  const fromProject = prepareCarriedKeptVersions([v1], "proj-a", () => { throw new Error("unexpected"); });
  assert.deepEqual(fromProject, [{ ...v1, local_refs_json: null }]);

  // Same partition is a no-op.
  assert.equal(carryObjectKeptVersions({
    withLibrary: () => { throw new Error("unexpected"); },
    publishedVersionUuids: () => new Set(),
    relocateBlobs: () => { throw new Error("unexpected"); },
  }, { kind: "page", id: "p1" }, "plugin-a", "proj-a", "proj-a"), false);

  // Missing target library refuses before blob relocation or source deletion.
  const events: string[] = [];
  const makeLib = (partition: string, rows: PluginFixedVersion[]): KeptVersionLibraryPort => ({
    list: () => rows,
    putAndRenumber: (_k, _id, carried) => { events.push(`put:${partition}:${carried.map(v => `${v.version_uuid}:${v.local_refs_json}`).join(",")}`); },
    remove: uuids => { events.push(`remove:${partition}:${uuids.join(",")}`); },
  });
  assert.throws(() => carryObjectKeptVersions({
    withLibrary: (partition, _plugin, use) => partition === PERSONAL_SPACE_PROJECT_ID ? use(makeLib(partition, [v1, v2])) : undefined,
    publishedVersionUuids: () => new Set(["v-published"]),
    relocateBlobs: () => { events.push("relocate"); },
  }, { kind: "page", id: "p1" }, "plugin-a", PERSONAL_SPACE_PROJECT_ID, "proj-b"), {
    code: "placement.target_unavailable", text_key: "workbench.kept-version.error.target-unavailable",
  });
  assert.deepEqual(events, [] as string[]);

  // Successful carry runs target putAndRenumber -> relocateBlobs -> source remove in strict order.
  const moved = carryObjectKeptVersions({
    withLibrary: (partition, _plugin, use) => use(makeLib(partition, partition === PERSONAL_SPACE_PROJECT_ID ? [v1, v2] : [])),
    publishedVersionUuids: () => new Set(["v-published"]),
    relocateBlobs: (_plugin, uuids, to) => { events.push(`relocate:${to}:${uuids.join(",")}`); },
  }, { kind: "page", id: "p1" }, "plugin-a", PERSONAL_SPACE_PROJECT_ID, "proj-b");
  assert.equal(moved, true);
  assert.deepEqual(events, ["put:proj-b:v-movable:null", "relocate:proj-b:v-movable", "remove:personal:v-movable"]);
});
