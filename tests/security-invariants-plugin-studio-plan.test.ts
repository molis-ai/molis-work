import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ConversationAttachment } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import { PLUGIN_STUDIO_PERMISSIONS, StudioQa, type StudioBuildResult, type StudioKeptBuild, type StudioPlanState, type StudioUses } from "@molis-ai/molis-work-plugin-studio";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { act, file, handTo, look, openStep, saidIn, STUDIO_SERVER, studioWorld, type StudioTurn } from "./fixtures/studio-world.js";

// S-studio-sandbox-contained, what batch 114-2 adds to it: the plan is the creation assistant's to propose and the person's to pick from, the rest
// of Molis Work is there to be looked up and not to be called, and going back to an earlier build is not raced by the team.

const answer = (messages: ReadonlyArray<{ content: unknown }>): string => JSON.stringify(messages.at(-1)!.content);
const plan = (build_uuid: string, more: object = {}) => ({ build_uuid, steps: [{ now: "Type it", then: "Read by itself", who: "plugin" }], options: [{ title: "By trip", why: "One total" }, { title: "By month", why: "One list" }],
  pages: [{ title: "Expenses", why: "All" }], rules: [], uses: [{ permission: "model:invoke", reason: "Read it" }, { capability_id: "todo.create", reason: "Remind you" }], ...more });

test("S-studio-sandbox-contained: the plan is saved by the creation assistant in a turn a message began, names only what there is, and only the person picks from it", { timeout: 90_000 }, async t => {
  let draft = "";
  const told: Record<string, string> = {}, keep = (name: string, next: StudioTurn): StudioTurn => body => { told[name] = answer(body.messages); return next(body); };
  const world = await studioWorld(t, {
    lead: [() => act("plugin_builder.plan.save", plan(draft, { uses: [{ capability_id: "weather.read", reason: "Look outside" }] })), keep("unknown", () => act("plugin_builder.plan.save", plan(draft))),
      keep("saved", () => act("plugin_builder.plan.choose", { build_uuid: draft, option: "o1" })), keep("lead picks", () => openStep("check")), () => handTo("qa", "Verify"), () => "Handed out.",
      () => act("plugin_builder.plan.save", plan(draft, { options: [] })), keep("goes on by itself", () => "Finished.")],
    qa: [() => act("plugin_builder.plan.save", plan(draft, { options: [] })), keep("member", () => "Not verified.")],
  });
  draft = (await world.draft("Expenses")).build_uuid;
  await world.send(draft, "Sort out my expenses");
  await world.until(() => told["goes on by itself"] !== undefined && told.member !== undefined, 60_000);
  for (const [what, code] of [["unknown", 'not_offered'], ["lead picks", "actions.missing"], ["member", "actions.missing"], ["goes on by itself", "requirements_locked"]] as const) assert.ok(told[what]!.includes(code), `${what}: ${told[what]}`);
  const state = await world.call<StudioPlanState>("plan.get", { build_uuid: draft });
  assert.deepEqual([state.plan!.options.map(({ title }) => title), state.chosen], [["By trip", "By month"], {}]);
  // Nobody picks for the person, whatever they say they are.
  for (const audience of ["agent", "mcp", "workflow"] as const) {
    await assert.rejects(world.call("plan.choose", { build_uuid: draft, option: "o1" }, { ...world.person, audience, principal: simulatedPrincipal(audience, `${audience}:x`), permissions: [...PLUGIN_STUDIO_PERMISSIONS] }), { code: "actions.forbidden" }, audience);
  }
  await assert.rejects(world.call("plan.choose", { build_uuid: draft, option: "o9" }), { code: "plugin_builder.plan_changed" });
  assert.deepEqual((await world.call<StudioPlanState>("plan.choose", { build_uuid: draft, option: "o2" })).chosen, { option: "o2" });
  const { from, uses } = await world.call<StudioUses>("uses.read", { build_uuid: draft });
  assert.deepEqual([from, uses.map(({ id, asked, available }) => [id, asked, available])], ["plan", [["model:invoke", true, true], ["todo.create", false, true]]]);
});

test("S-studio-sandbox-contained: the team looks up what the platform and other plugins offer and can call none of it", { timeout: 60_000 }, async t => {
  let draft = "";
  const told: Record<string, string> = {}, keep = (name: string, next: StudioTurn): StudioTurn => body => { told[name] = answer(body.messages); return next(body); };
  const other = (name: string) => ({ name, input: { capability_id: "todo.create", provider_id: "todo", input: { title: "x" } } });
  const world = await studioWorld(t, { lead: [() => act("plugin_builder.capabilities.find", { build_uuid: draft }, false), keep("who", () => act("plugin_builder.capabilities.find", { build_uuid: draft, capability_ids: ["todo.create"] }, false)),
    keep("which", () => other("change-reversible")), keep("change", () => other("read-capability")), keep("read", () => "Done.")] });
  draft = (await world.draft("Reminder")).build_uuid;
  await world.send(draft, "Remind me");
  await world.until(() => told.read !== undefined, 40_000);
  assert.ok(told.who!.includes("Todos") && told.which!.includes("input_schema"), `${told.who} ${told.which}`);
  for (const what of ["change", "read"]) assert.ok(/actions\.missing|not offered|not available/iu.test(told[what]!), `${what}: ${told[what]}`);
  // Outside a round of the draft there is no team to look it up for.
  await assert.rejects(world.call("capabilities.find", { build_uuid: draft }, { ...world.person, audience: "agent", principal: simulatedPrincipal("agent", "agent:x") }), { code: "plugin_builder.requirements_locked" });
});

test("S-studio-sandbox-contained: what the person hands to one draft goes along with their message as its words, is no other draft's, and goes with the draft", { timeout: 60_000 }, async t => {
  const seen: string[] = [];
  const world = await studioWorld(t, { lead: [body => { seen.push(saidIn(body)); return "I see it."; }] });
  const mine = (await world.draft("Expenses")).build_uuid, other = (await world.draft("Another")).build_uuid;
  const hand = (build_uuid: string, file_name: string, text: string) => world.call<{ attachment: ConversationAttachment; sheets?: { name: string; rows: number }[] }>("files.attach", { build_uuid, file_name, data_base64: Buffer.from(text).toString("base64") });
  const { attachment, sheets } = await hand(mine, "november.csv", 'What,Amount\n"Taxi, airport",128.50\nLunch,36\n');
  assert.deepEqual(sheets, [{ name: "november", rows: 3 }]);
  // Another draft cannot send it, and nothing was sent when it tried.
  await assert.rejects(world.call("session.send", { build_uuid: other, text: "Use this", attachments: [attachment.ref] }), { code: "material.attachment.not_found" });
  assert.equal(world.drafts.session(other), null);
  // Only the person hands something over.
  await assert.rejects(world.call("files.attach", { build_uuid: mine, file_name: "x.txt", data_base64: "eA==" }, { ...world.person, audience: "agent", principal: simulatedPrincipal("agent", "agent:x") }), { code: "actions.forbidden" });
  await world.call("session.send", { build_uuid: mine, text: "Sort these out", attachments: [attachment.ref] });
  await world.until(async () => (await world.session(mine)).latest_run?.ended_at);
  assert.ok(seen[0]!.includes("Sort these out") && seen[0]!.includes("Taxi, airport"), seen[0]);
  await world.call("drafts.delete", { build_uuid: mine });
  const back = (await world.draft("Again")).build_uuid;
  await assert.rejects(world.call("session.send", { build_uuid: back, text: "Use it", attachments: [attachment.ref] }), { code: "material.attachment.not_found" });
  assert.equal(readdirSync(join(world.home, "conversation-attachments", "blobs")).filter(name => !name.startsWith(".")).length, 0, "its bytes are gone too");
});

test("S-studio-sandbox-contained: going back to an earlier build stops the team first, and nothing it had under way is written over the source that came back", { timeout: 90_000 }, async t => {
  let draft = "", release = () => {}, reached = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), writing = new Promise<void>(resolve => { reached = resolve; });
  // The first round is over once QA has passed what it built.
  const checked = () => { const qa = new StudioQa(world.home); qa.record(draft, world.drafts.version(draft)!, "s", [{ requirement_id: qa.requirements(draft)[0]!.requirement_id, result: "passed", evidence: "Seen." }]); };
  const world: Awaited<ReturnType<typeof studioWorld>> = await studioWorld(t, {
    lead: [look, () => file("src/index.ts", STUDIO_SERVER), () => act("plugin_builder.requirements.save", { build_uuid: draft, requirements: [{ via: "action", where: "Its page", keeps: "plugin", statement: "It counts", expected: "One more" }] }),
      () => act("plugin_builder.build", { build_uuid: draft }), () => { checked(); return "First one."; },
      look, () => file("src/index.ts", STUDIO_SERVER.replace("Not found", "Second")), () => act("plugin_builder.build", { build_uuid: draft }), async () => { reached(); await held; return file("src/index.ts", "too late"); }, () => "Never said."],
  });
  t.after(() => release());
  draft = (await world.draft("Counter")).build_uuid;
  await world.send(draft, "Make it");
  await world.until(async () => (await world.session(draft)).latest_run?.ended_at);
  const source = () => readFileSync(join(world.drafts.folders(draft).draft, "src/index.ts"), "utf8"), first = world.drafts.version(draft)!;
  await world.send(draft, "Change it");
  await writing;
  const { builds } = await world.call<{ builds: StudioKeptBuild[] }>("builds.list", { build_uuid: draft });
  assert.deepEqual(builds.map(({ words, version }) => [words, version === first]), [["Change it", false], ["Make it", true]]);
  // Only the person goes back.
  await assert.rejects(world.call("builds.restore", { build_uuid: draft, version: first }, { ...world.person, audience: "mcp", principal: simulatedPrincipal("mcp", "mcp:x") }), { code: "actions.forbidden" });
  const back = await world.call<StudioBuildResult>("builds.restore", { build_uuid: draft, version: first });
  assert.deepEqual([back.ok, back.version], [true, first]);
  release();
  assert.ok((await world.session(draft)).latest_run!.ended_at, "the round that was writing is over");
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(source(), STUDIO_SERVER);
  // The conversation goes on with the person's next message.
  await world.send(draft, "And now?");
  await world.until(async () => (await world.session(draft)).runs.length === 3 && (await world.session(draft)).latest_run?.ended_at);
});
