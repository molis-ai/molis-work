import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintPartOrigin, ContentAdoptionInput } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { carriedOf, workflowsActions, workflowsManifest, type CarriedWorkflow, type WorkflowStep } from "@molis-ai/molis-work-plugin-workflows";
import { deskAction, DESK_PROVIDER, openWorkflowsHome } from "./fixtures/workflows-home.js";

const action = { capability_id: "fixture.desk.write", provider_id: DESK_PROVIDER };
const target = deskAction("write", ["fixture:write"], { input_subject: { id: "resource" }, subject_kinds: ["note"], input_schema: { type: "object", properties: { id: { type: "string" }, resource: { type: "string" }, title: { type: "string" }, account: { type: "string" } }, required: ["id"] } });
const time = { rule: { unit: "week", every: 1, weekdays: [1] }, start: "2026-12-21", time: "09:00", time_zone: null } as never;
const origin: BlueprintPartOrigin = { source: { kind: "saved", setup_id: "setup-1" }, part_id: "content-1" };

/** A judge step with a path, a step for each, a picked object, an account, words with a result in them and a role of this space. */
const flow = (role: object): object[] => [
  { step_id: "first-step", type: "ability", action, title: "写一条", group: "台面", subject: { owner: DESK_PROVIDER, kind: "note", id: "note-1", title: "报名表" },
    input: { id: { value: "note-1", label: "报名表" }, account: { value: "me@example.test" }, title: { value: "周五发排片" } } },
  { step_id: "write-step", type: "ai", how: "write", instructions: "用您，不用感叹号", uses: [{ step: "first-step", path: "note" }], role },
  { step_id: "judge-step", type: "judge", uses: [{ step: "write-step", path: "text" }], test: { operator: "contains", than: "排片" }, paths: [{ path_id: "yes-path-1", when: ["yes"], steps: [
    { step_id: "inner-step", type: "ability", action, title: "写一条", group: "台面", input: { title: { text: ["给：", { step: "write-step", path: "title" }] } } }] }] },
];

test("the declaration carries the platform's fixed envelope", () => {
  assert.equal(parsePluginManifest(workflowsManifest).adopts?.length, 1);
});

test("what the person picked, their account and what it watches stay; steps, judgments and written words go along", () => {
  const steps = flow({ ref: { kind: "project", member_id: "member-1" }, title: "编辑" }) as unknown as WorkflowStep[];
  const said = carriedOf({ title: "排片", steps, start: { time, watch: { owner: "x", kind: "note", id: "note-1", title: "报名表" } } }, () => ["id"]);
  const text = JSON.stringify(said);
  for (const left of ["note-1", "报名表", "me@example.test", "member-1", "first-step"]) assert.ok(!text.includes(left), left);
  for (const kept of ["周五发排片", "用您，不用感叹号", "排片", "给：", "编辑"]) assert.ok(text.includes(kept), kept);
  assert.deepEqual(said.time, time);
  assert.deepEqual(carriedOf({ ...said, start: { time } }, () => []), said, "taking it along twice changes nothing");
  // A blank its owner declares for an object counts even when nobody named it; so does one that is called an id, or is the picked object itself.
  const loose = [{ ...steps[0], subject: undefined, input: { form: { value: "f-1" }, sheet_id: { value: "s-1" }, material_ids: { value: ["m-1", "m-2"] }, material_refs: { value: [{ id: "m-1", revision: 1 }] }, title: { value: "照旧" } } }] as unknown as WorkflowStep[];
  assert.deepEqual((carriedOf({ title: "", steps: loose }, () => ["form"]).steps[0] as { input: unknown }).input, { title: { value: "照旧" } });
});

test("a workflow goes to another project: roles by name, one that is missing is said and keeps it from running, and it comes back out unless changed", { timeout: 120_000 }, async t => {
  const s = await openWorkflowsHome(t, { targets: [target] }), other = await s.createProject("读书会", [workflowsManifest.plugin_uuid]);
  const clientOf = async (reference: typeof other.reference) => { const caller = await s.host.localPersonContext(reference); return bindActionClient(s.host.actionClient(reference), () => caller); };
  const here = await clientOf(s.project.reference), there = await clientOf(other.reference);
  const role = (client: typeof here, title: string) => client.invoke(characterRoleActions.fromTemplate, { request_id: randomUUID(), origin, layer: "project", selection: { kind: "create" }, template: { title: { literal: title }, instructions: "写短句" } } as never);
  await role(here, "编辑"); await role(here, "制片"); await role(there, "编辑");
  const members = (await here.invoke(characterRoleActions.list, {})).members, ref = (title: string) => ({ ref: { kind: "project", member_id: members.find(one => one.title === title)!.role.current.member_id }, title });
  await s.save("排片", flow(ref("编辑")), { time });
  await s.save("催场地", [{ step_id: "write-step", type: "ai", how: "write", instructions: "催一下", uses: [], role: ref("制片") }]);
  await s.save("跑场地", [{ step_id: "work-step", type: "ai", how: "work", instructions: "跑一趟", uses: [], role: ref("制片") }]);

  const { items } = await here.invoke(workflowsActions.carriedOffer, {});
  assert.deepEqual(items.map(item => item.name).sort(), ["催场地", "排片", "跑场地"].sort());
  const mine = items.find(item => item.name === "排片")!, [missing, works] = ["催场地", "跑场地"].map(name => items.find(item => item.name === name)!);
  assert.equal(mine.lines.length, 5, "one line for when it starts, one for each step");
  assert.match(mine.lines.join("\n"), /周五发排片[\s\S]*编辑 · 用您，不用感叹号[\s\S]*3\.1/u);
  assert.ok(["member-", "note-1", "报名表"].every(left => !JSON.stringify(items).includes(left)), "a role goes by its name, and what was picked is not even named");

  const adopt = (body: CarriedWorkflow, request_id: string, selection: ContentAdoptionInput["selection"] = { kind: "create" }) => there.invoke(workflowsActions.carriedAdopt, { request_id, blueprint: origin, selection, body } as never);
  const made = await adopt(mine.body, "adoption-1:content-1"), again = await adopt(mine.body, "adoption-1:content-1");
  assert.deepEqual([made.outcome, again.subject], ["created", made.subject], "asked again, it is the same one");
  const { workflow, gaps, auto } = await there.invoke(workflowsActions.get, { id: made.subject.id });
  const member = (await there.invoke(characterRoleActions.list, {})).members[0]!.role.current.member_id;
  assert.deepEqual(workflow.steps.map(step => step.type === "ai" ? step.role : undefined).filter(Boolean), [{ title: "编辑", ref: { kind: "project", member_id: member } }]);
  assert.deepEqual([workflow.start, auto?.on ?? false], [{ time }, false], "when it starts is written down; nothing starts by itself");
  assert.deepEqual(Object.keys(gaps).length, 2, "each step whose object was left behind asks for one");

  const bare = await adopt(missing!.body, "adoption-1:content-2");
  for (const { subject: { id } } of [bare, await adopt(works!.body, "adoption-1:content-4")]) {
    const alone = await there.invoke(workflowsActions.get, { id });
    assert.deepEqual([alone.workflow.steps.map(step => step.type === "ai" && step.role), Object.keys(alone.gaps).length], [[{ title: "制片" }], 1]);
    await assert.rejects(there.invoke(workflowsActions.start, { id }), { text_key: "workflows.ready.role-missing" });
    assert.deepEqual((await there.invoke(workflowsActions.runs, { id })).items, []);
  }
  assert.deepEqual((await s.web.get<{ items: unknown[] }>(`/projects/${other.project_id}/api/assistant/works`)).items, [], "never the Assistant in its place");

  // Two roles of one name: whichever came first is not taken for the one that was meant.
  await role(there, "编辑");
  const either = await adopt(mine.body, "adoption-1:content-3"), unsure = await there.invoke(workflowsActions.get, { id: either.subject.id });
  assert.deepEqual(unsure.workflow.steps.map(step => step.type === "ai" ? step.role : undefined).filter(Boolean), [{ title: "编辑" }]);
  await assert.rejects(there.invoke(workflowsActions.start, { id: either.subject.id }), { code: "workflows.not_ready" });
  await there.invoke(workflowsActions.delete, { id: either.subject.id });

  const { results } = await there.invoke(workflowsActions.carriedRead, { queries: [
    { by: "proposal", type: "workflows.workflow.v1", blueprint: origin, body: mine.body }, { by: "subject", subject: made.subject }, { by: "subject", subject: { kind: "workflow", id: "gone" } },
    { by: "request", operation: "adopt", request_id: "adoption-1:content-1" }, { by: "request", operation: "adopt", request_id: "never" }] } as never);
  assert.deepEqual(results.map(result => result.kind === "proposal" ? result.candidates.map(one => one.subject.id) : result.kind === "missing" ? "missing" : result.current.state), [[made.subject.id], "present", "missing", "present", "missing"]);
  const reuse = (request: string) => adopt(mine.body, request, { kind: "reuse", subject: made.subject, expected_revision: made.revision });
  const reused = await reuse("adoption-2:content-1");
  assert.equal(reused.outcome, "reused");
  assert.notEqual(reused.revision, made.revision);
  assert.deepEqual(await reuse("adoption-2:content-1"), reused);
  await assert.rejects(reuse("adoption-3:content-3"), { code: "workflows.conflict", text_key: "workflows.error.reuse-changed" });
  await assert.rejects(adopt(missing!.body, "adoption-1:content-1"), { code: "actions.request_reused" });

  const refused = { code: "workflows.invalid" };
  // What it refuses: a body that brings along what stays behind, or steps that are none.
  await assert.rejects(adopt({ title: "带着对象", steps: [{ ...(mine.body.steps[0] as object), input: { id: { value: "note-9", label: "别人的" } } } as never] }, "adoption-3:content-1"), refused);
  await assert.rejects(adopt({ title: "坏的", steps: [{ type: "nothing" } as never] }, "adoption-3:content-2"), refused);

  // Only a visible action can tell Workflows that this otherwise ordinary field names a local object.
  s.reoffer([{ ...target, action: { ...target.action, permissions: [] } }]);
  const updated = await clientOf(s.project.reference);
  assert.deepEqual((await updated.discoverOne(action))?.action.input_subject, { id: "resource" });
  const hidden = { title: "指定对象", steps: [{ ...(mine.body.steps[0] as object), input: { resource: { value: "no-label" } } }] };
  await assert.rejects(updated.invoke(workflowsActions.carriedAdopt, { request_id: "with-resource", blueprint: origin, selection: { kind: "create" }, body: hidden } as never), refused);

  const revert = (adopt_request_id: string, receipt: typeof made, request_id = "undo-" + adopt_request_id) =>
    there.invoke(workflowsActions.carriedRevert, { adopt_request_id, request_id, subject: receipt.subject, expected_revision: receipt.revision } as never);
  const mismatch = { code: "workflows.conflict", text_key: "workflows.error.no-receipt" };
  await assert.rejects(revert("adoption-1:content-1", bare), mismatch, "a different creation does not authorize removal");
  await assert.rejects(revert("adoption-2:content-1", reused), mismatch, "reuse grants no right to remove");
  await assert.rejects(revert("adoption-1:content-1", made), { code: "workflows.conflict", text_key: "workflows.error.changed-since" }, "reuse protects the shared workflow");
  const edited = await adopt(works!.body, "adoption-1:content-4");
  await there.invoke(workflowsActions.update, { id: edited.subject.id, title: "我改过" });
  await assert.rejects(revert("adoption-1:content-4", edited), { code: "workflows.conflict" }, "one the person changed is theirs");
  assert.deepEqual(await adopt(works!.body, "adoption-1:content-4"), edited, "replay returns the original revision");
  const restored = await revert("adoption-1:content-2", bare);
  assert.equal(restored.outcome, "restored");
  assert.deepEqual(await revert("adoption-1:content-2", bare), restored);
  assert.equal((await revert("adoption-1:content-2", bare, "another-undo")).outcome, "detached");

  const history = await there.invoke(workflowsActions.carriedRead, { queries: [
    { by: "request", operation: "adopt", request_id: "adoption-1:content-1" },
    { by: "request", operation: "adopt", request_id: "adoption-2:content-1" },
    { by: "request", operation: "adopt", request_id: "adoption-1:content-2" },
    { by: "request", operation: "revert", request_id: "undo-adoption-1:content-2" },
  ] } as never);
  assert.deepEqual(history.results.map(row => row.kind === "receipt" && [row.receipt, row.current.state === "present" ? row.current.revision : row.current.state]),
    [[made, reused.revision], [reused, reused.revision], [bare, "missing"], [restored, "missing"]]);
});
