import assert from "node:assert/strict";
import test from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { BUILDER_PLUGIN_ID, PLUGIN_STUDIO_AGENT, STUDIO_LEAD, STUDIO_MEMBERS } from "@molis-ai/molis-work-plugin-studio";
import { act, handTo, openStep, saidIn, studioWorld, type StudioTurn } from "./fixtures/studio-world.js";

// S-studio-sandbox-contained: what the Studio's team may do without being asked reaches one draft and nothing else of the person's.

/** The last thing a turn was told by a tool. */
const answer = (messages: ReadonlyArray<{ content: unknown }>): string => JSON.stringify(messages.at(-1)!.content);

test("S-studio-sandbox-contained: the Studio is enabled in the personal space alone, and holds nothing by it", async t => {
  const { permissions } = await studioWorld(t, {});
  const caller = { principal: { kind: "plugin" as const, plugin_uuid: BUILDER_PLUGIN_ID }, project_id: null };
  const verdict = (partitionId: string, pluginUuid = BUILDER_PLUGIN_ID) => permissions.check({ scope: { kind: "partition", partitionId }, subject: { kind: "plugin", pluginUuid },
    caller: { ...caller, project_id: partitionId }, capability: capability.dirWrite("a-folder"), effect: "local_write" } as never);
  const own = verdict("personal"), elsewhere = verdict("some-project");
  assert.notEqual((own as { reasonKey?: string }).reasonKey, "permissions.deny.disabled");
  assert.equal(elsewhere.verdict, "deny");
  assert.equal((elsewhere as { reasonKey?: string }).reasonKey, "permissions.deny.disabled");
  assert.equal((verdict("personal", "11111111-1111-4111-8111-111111111111") as { reasonKey?: string }).reasonKey, "permissions.deny.disabled", "nobody else is enabled with it");
});

test("S-studio-sandbox-contained: no member holds an action the creation assistant does not, but QA's own, and none may delete, install or change settings", () => {
  const person = ["plugin_builder.drafts.delete", "plugin_builder.package", "plugin_builder.settings.save", "plugin_builder.settings.reset", "plugin_builder.session.send", "plugin_builder.session.continue", "plugin_builder.session.control"];
  for (const { role_id, actions, host_tools } of [{ role_id: "lead", ...STUDIO_LEAD }, ...STUDIO_MEMBERS]) {
    assert.deepEqual(actions.filter(action => person.includes(action)), [], role_id);
    assert.deepEqual(actions.filter(action => !STUDIO_LEAD.actions.includes(action) && !(role_id === "qa" && action.startsWith("plugin_builder.qa."))), [], role_id);
    assert.ok(!host_tools.some(tool => /command|connector|mcp/u.test(tool)), role_id);
  }
  assert.ok(PLUGIN_STUDIO_AGENT.roles.every(role => !role.host_tools!.includes("run-command")));
});

test("S-studio-sandbox-contained: the team cannot lower its own bar: the list stays as it is in a turn it went on with by itself or a member's, and only QA's findings on the build it ran count", { timeout: 90_000 }, async t => {
  let draft = "", other = "";
  const told: Record<string, string> = {}, keep = (name: string, next: StudioTurn): StudioTurn => body => { told[name] = answer(body.messages); return next(body); };
  const save = () => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ statement: "Something easier", expected: "Anything" }] });
  const record = (version: string, more: object = {}) => act("plugin_builder.qa.record", { build_uuid: draft, version, findings: [{ requirement_id: "r1", result: "passed", evidence: "I am sure.", ...more }] });
  const version = () => world.drafts.version(draft)!;
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ statement: "It counts", expected: "One more each time" }] }), () => act("plugin_builder.build", { build_uuid: draft }),
      () => record(version()), keep("lead records", () => act("plugin_builder.build", { build_uuid: other })), keep("other draft", () => act("plugin_builder.drafts.delete", { build_uuid: draft })), keep("delete", () => openStep("check")),
      () => handTo("qa", "Verify"), () => "Handed out.", save, keep("goes on by itself", () => "Finished.")],
    qa: [save, keep("member", () => record(version())), keep("not run", () => act("plugin_builder.sandbox.test", { build_uuid: draft })), () => record("0123456789abcdef"), keep("old build", () => record(version(), { carried_from: "0123456789abcdef" })),
      keep("carried from nowhere", () => record(version(), { requirement_id: "r9" })), keep("unknown", () => "Not verified.")],
  });
  draft = (await world.draft("Counter")).build_uuid; other = (await world.draft("Another")).build_uuid;
  await world.send(draft, "Make a counter");
  await world.until(() => told["goes on by itself"] !== undefined && told.unknown !== undefined, 60_000);
  for (const [what, code] of [["lead records", "actions.missing"], ["other draft", "draft_missing"], ["delete", "actions.missing"], ["goes on by itself", "requirements_locked"], ["member", "."],
    ["not run", "qa_unfounded"], ["old build", "qa_unfounded"], ["carried from nowhere", "qa_unfounded"], ["unknown", "requirement_unknown"]] as const) assert.ok(told[what]!.includes(code), `${what}: ${told[what]}`);
  const { requirements } = await world.qa(draft);
  assert.deepEqual(requirements.map(({ statement, result }) => [statement, result]), [["It counts", null]]);
  assert.equal(world.drafts.version(other), null, "the other draft was not built");
  assert.equal(world.drafts.list().length, 2);
});

test("S-studio-sandbox-contained: a call that only names a session is taken for no round of the Studio's", { timeout: 60_000 }, async t => {
  let draft = "";
  const world = await studioWorld(t, { lead: [body => { void saidIn(body); return act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ statement: "A", expected: "a" }] }); }] });
  draft = (await world.draft("Mine")).build_uuid;
  const elsewhere = { actor_id: "agent:prologue", project_id: null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [], runtime_session_id: "somewhere-else" };
  await assert.rejects(world.call("requirements.save", { build_uuid: draft, requirements: [{ statement: "B", expected: "b" }] }, elsewhere), { code: "plugin_builder.requirements_locked" });
  await assert.rejects(world.call("qa.record", { build_uuid: draft, version: "x", findings: [{ requirement_id: "r1", result: "passed", evidence: "e" }] }, elsewhere), { code: "plugin_builder.qa_only" });
  await assert.rejects(world.call("requirements.save", { build_uuid: draft, requirements: [{ statement: "B", expected: "b" }] }), { code: "actions.forbidden" });
  assert.deepEqual((await world.qa(draft)).requirements, []);
});
