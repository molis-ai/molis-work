import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { arrangementActions as tools, type ArrangementProposal } from "@molis-ai/molis-work-contracts/services/arrangement";
import { blueprintActions as scenes } from "@molis-ai/molis-work-contracts/services/blueprints";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { presentContextJourney, type ContextJourney } from "../apps/local-host/dist/context-onboarding-store.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { arrangementCall as gateway, arrangingHome as home } from "./fixtures/arranging-home.js";

// 118-2: the whole first run without its pages. A folder and one sentence, a real round of the Assistant over a scripted model, the person's
// own adoption, and a project that has the materials and the folder.

const pages = builtinPluginUuid("pages"), todo = builtinPluginUuid("todo");
const wish = "  筹备周六的河岸放映会，把 <b>入场</b> 先安排好  ";

test("118-2 a folder and one sentence become a project the person adopted: read in the conversation, proposed by the Assistant, opened by the person", { timeout: 120_000 }, async t => {
  const h = await home(t, [
    gateway("read-capability", tools.state.capability_id, {}),
    gateway("read-capability", tools.material.capability_id, { label: "S1" }),
    gateway("change-reversible", tools.propose.capability_id, { understanding: "像是一次线下放映的筹备", title: "河岸放映会", plugins: [pages, todo],
      roles: [{ title: "编辑", instructions: "先列提纲，再写。" }], first_task: "写好周六的入场指引" }),
  ]);
  await h.setModel();
  const HABIT = "标题都不超过八个字";
  await h.ok(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/memory/items`, { text: HABIT, kind: "preference", spaces: ["*"] });
  const brought = join(h.directory, "..", `riverside-${randomUUID()}`); mkdirSync(brought); t.after(() => rmSync(brought, { recursive: true, force: true }));
  const text = "# 入场安排\n\n闸口在东门，六点半开放。\n"; writeFileSync(join(brought, "入场.md"), text);
  const id = randomUUID();
  await h.ok("/api/onboarding/context", { id });
  const file = { path: "入场.md", size: Buffer.byteLength(text), modified_ms: 1, identity: "1" };
  const upload = await fetch(`${h.origin}/api/onboarding/context/${id}/files?path=${encodeURIComponent("入场.md")}`, { method: "POST", body: text, headers: { origin: h.origin,
    "x-molis-work-control-token": h.controlToken, "x-molis-work-idempotency-key": randomUUID() } });
  const { staged } = await upload.json() as { staged: string };
  await h.ok(`/api/onboarding/context/${id}/selection`, { sources: [{ kind: "custom", selected: true, path: brought, files: [{ path: "入场.md", staged }],
    metadata: { files: [file], skipped: 0, truncated: false } }], pick: { scene_id: pages, answer: null } });
  assert.deepEqual(await h.folders(PERSONAL_SPACE_PROJECT_ID), [[realpathSync(brought), "read"]], "bringing a folder lets the personal space read it");
  assert.equal((await h.request(`/api/onboarding/context/${id}/say`, { text: wish, request_id: "say-too-early" })).status, 400, "what was brought is read before the conversation starts");

  await h.ok(`/api/onboarding/context/${id}/start`, {});
  await h.until(id, journey => journey.phase === "arranging");
  assert.equal(h.model.requests.length, 0, "reading the materials calls no model");
  const said = await h.ok(`/api/onboarding/context/${id}/say`, { text: wish, request_id: "say-the-wish", purpose: true }) as unknown as ContextJourney;
  assert.ok(said.arrangement?.work_id);
  assert.equal(said.pick, undefined, "their own words take the place of the scene picked before");
  const proposed = await h.until(id, journey => !!journey.arrangement?.proposal);
  assert.equal(proposed.wish, wish.trim());
  const changed = presentContextJourney({ ...proposed, wish: "办读书会" });
  assert.equal(changed.arrangement?.proposal, null, "no stale screening plan while the new purpose has only a reply");
  const { proposal } = proposed.arrangement!;
  assert.deepEqual([proposal!.title, proposal!.plugins, proposal!.unknown_plugins], ["河岸放映会", [pages, todo], []]);
  for (let tries = 0; tries < 200 && h.model.bodies.length < 4; tries++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(h.model.bodies.length, 4, "three calls and one reply, with nothing summarized beforehand");
  const [first, , third] = h.model.bodies as [string, string, string];
  assert.ok(first.includes(JSON.stringify(wish.trim()).slice(1, -1)), "the person's sentence reaches the model as written");
  assert.ok(first.includes("## Which space"), "the conversation the entry opens carries the method that says how a space is set up");
  const offered = (JSON.parse(first) as { tools: { function: { name: string } }[] }).tools.map(tool => tool.function.name);
  assert.ok(offered.includes("ask-user") && offered.includes("change-reversible"), offered.join(", "));
  // An ordinary conversation of the personal space: what is kept there is its to look at and to add to, as in any other.
  assert.deepEqual([offered.includes("list-memories"), offered.includes("remember"), first.includes("memory-cards")], [true, true, true]);
  assert.ok(!first.includes("东门") && third.includes("东门"), "the material is read when the round asks for it, not before");
  const projects = () => h.withCatalog({ homeDirectory: h.directory }, catalog => catalog.listProjects().map(project => project.display_name));
  assert.ok(!(await projects()).includes("河岸放映会"), "a proposal makes no project");

  const own = await h.ok(`/projects/${PERSONAL_SPACE_PROJECT_ID}/api/blueprints/preview`, { source: proposal!.source, target: { kind: "current_project" }, part_ids: [pages, todo] }) as unknown as { parts: { decision: string }[] };
  assert.deepEqual(own.parts.map(part => part.decision), ["create", "create"], "the same proposal can go into the person's own space instead");
  const caller = await h.host.localPersonContext(), person = bindActionClient(h.host.homeActionClient(), () => caller);
  const part_ids = [pages, todo, "role-1"];
  const preview = await person.invoke(scenes.preview, { source: proposal!.source, target: { kind: "new_project", display_name: proposal!.title }, part_ids });
  const applied = await person.invoke(scenes.apply, { preview_id: preview.preview_id, part_ids, request_id: "go" });
  assert.ok(applied.target.kind === "project");
  const { project_id } = applied.target;
  const done = await h.ok(`/api/onboarding/context/${id}/adopt`, { adoption_id: applied.adoption_id }) as unknown as ContextJourney;
  assert.deepEqual([done.phase, done.project_id, done.failure ?? null], ["complete", project_id, null]);
  assert.deepEqual((await projects()).filter(name => name === "河岸放映会").length, 1, "the scene's own project, not a second one");
  const material = done.sources[0]!.references![0]!;
  assert.ok(material.adopted && material.artifact && material.parts?.length === 1, "the material is a document of the new project");
  assert.deepEqual([await h.folders(PERSONAL_SPACE_PROJECT_ID), await h.folders(project_id)], [[], [[realpathSync(brought), "read"]]], "the folder goes with the project");

  assert.equal((await h.request(`/api/onboarding/context/${id}/say`, { text: "再加一个看板", request_id: "say-too-late" })).status, 400, "an adopted round is over");
});

test("118 the first words in a project with nothing in it become a proposal its own conversation is shown, and the person takes it there", { timeout: 120_000 }, async t => {
  // What the last call answered, as the model reads it.
  const answered = (at: number) => (JSON.parse(h.model.bodies[at]!) as { messages: { role: string; content: string }[] }).messages.findLast(message => message.role === "tool")!.content;
  const h = await home(t, [
    { name: "read-round-text", input: { id: "methods", offset: 0 } },
    // The handle is this round's own, so it is taken from the directory the call before answered with.
    { name: "read-capability", get input() {
      const { names } = JSON.parse((JSON.parse(answered(1)) as { text: string }).text.split("\n").find(line => line.startsWith('{"source":"methods"'))!) as { names: { skills: Record<string, string> } };
      const handle = Object.entries(names.skills).find(([, name]) => name === "Setting up a space")?.[0];
      return { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID, input: { refs: [handle] } };
    } },
    gateway("read-capability", tools.state.capability_id, {}),
    gateway("change-reversible", tools.propose.capability_id, { understanding: "像是一次线下放映的筹备", title: "河岸放映会", plugins: [pages, todo], first_task: "写好周六的入场指引" }),
  ]);
  await h.setModel();
  const space = (await h.createProject("周六放映")).reference.project_id, at = `/projects/${space}`;
  const offered = async () => (await h.ok(`/api/onboarding/context?proposal=1&project=${space}`) as unknown as { open: { id: string; proposal: ArrangementProposal } | null }).open;
  assert.equal(await offered(), null, "nothing is on offer before anything is said");
  // An ordinary send in the project: no arranging entry opened this conversation, so it arranges the space it is in.
  await h.ok(`${at}/api/assistant/send`, { request_id: randomUUID(), text: "筹备周六的河岸放映会，先把入场安排好" });
  let open = await offered();
  for (let tries = 0; tries < 600 && !open; tries++) { await new Promise(resolve => setTimeout(resolve, 50)); open = await offered(); }
  assert.ok(open, "the proposal the conversation saved is the space's one open proposal");
  assert.deepEqual([open.proposal.title, open.proposal.plugins], ["河岸放映会", [pages, todo]]);
  // Few conversations set a space up or write a Skill, so none opens with those methods: they are found in the Methods directory and read when wanted.
  assert.deepEqual(["space-setup", "skill-authoring", "noticing", "connecting-services"].map(id => h.model.bodies[0]!.includes(id)), [false, false, false, true], "a round opens with its role's methods only");
  assert.ok(answered(2).includes("## Which space"), "a conversation nobody named it in may still take it up");

  // The person's own press, through the scene's preview and adoption and the round's own end, as the page that makes a project uses them.
  const part_ids = [pages, todo];
  const preview = await h.ok(`${at}/api/blueprints/preview`, { source: open.proposal.source, target: { kind: "current_project" }, part_ids }) as unknown as { preview_id: string };
  const applied = await h.ok(`${at}/api/blueprints/apply`, { preview_id: preview.preview_id, part_ids, request_id: "take-it" }) as unknown as { adoption_id: string };
  const done = await h.ok(`/api/onboarding/context/${open.id}/adopt`, { adoption_id: applied.adoption_id }) as unknown as ContextJourney;
  assert.deepEqual([done.phase, done.project_id], ["complete", space]);
  assert.equal(await offered(), null, "once taken it is no longer on offer");
});

test("118-2 without a model the words are kept and the round says a model is needed; an empty start needs neither", { timeout: 60_000 }, async t => {
  const h = await home(t, []), id = randomUUID();
  await h.ok("/api/onboarding/context", { id });
  const refused = await h.request(`/api/onboarding/context/${id}/say`, { text: "办一场放映会", request_id: "say-no-model" });
  assert.ok(refused.status >= 400, JSON.stringify(refused.answer).slice(0, 300));
  assert.equal((await h.journeyOf(id)).phase, "arranging", "nothing the person did is undone");
  const blank = await h.ok(`/api/onboarding/context/${id}/adopt`, { blank: true, title: "空项目" }) as unknown as ContextJourney;
  assert.deepEqual([blank.phase, blank.adoption?.documents ?? null], ["complete", null], "an empty project gets no plugin it was not given");
});
