import assert from "node:assert/strict";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, defineSearchEntriesAction, defineSubjectContextAction, isSearchEntriesSource, isSubjectReader, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OVERVIEW_PROVIDER_ID, overviewReadAction, type OverviewReadResult, type PluginDefinition, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { materialsActions, type MaterialRef, type MaterialsCaptureResult, type MaterialsPinnedResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { knowledgeActions, knowledgeManageActions, knowledgeStandingAction, type KnowledgeReceiptsResponse, type KnowledgeStandingResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { homeIntegrationRegistry, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ARTIFACT_ACTIONS, artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { pagesActions, pagesCommentActions } from "@molis-ai/molis-work-plugin-pages";
import { todoOrganizeActions } from "@molis-ai/molis-work-plugin-todo";
import { aiReadingAuthority, openKnowledgeCards } from "@molis-ai/molis-work-service-knowledge";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { grantPartitionFixture, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { CALLERS_READ, callerPlugin } from "./fixtures/plugin-callers.js";
import { roundOpenings, withdrawTold, type SessionIndex } from "@molis-ai/molis-work-service-agent-host/testing";
import { conversation, holds, read } from "./fixtures/ai-conversation.js";

// What the person keeps from AI is kept however the AI goes for it: the project's knowledge, the system search, the owner's own reading
// actions, and what the Assistant gathers beside a message with the person's own access. The person still reads it everywhere.

const SECRET = "年终奖按三个月发放";
const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const kept = (error: unknown): boolean => error instanceof ActionError && error.code === "knowledge.excluded" && error.text_key === "workbench.knowledge.error.excluded";

function assertExcludedReply(reply: unknown, title: string) {
  const why = readWorkbenchText("workbench.knowledge.error.excluded", "zh");
  const key = "workbench.assistant.error.material-unread";
  assert.partialDeepStrictEqual(reply, {
    code: "assistant.invalid", details: { source_code: "knowledge.excluded" },
    text_key: key, text_args: { title, why }, error: readWorkbenchText(key, "zh", textArgs({ title, why })),
  });
}

/** A plugin whose own action reads a document on the way, as itself (`dependencies`) or by handing the call on (`directory`). */
function goBetween(road: "dependencies" | "directory") {
  const base = callerPlugin(`aireads${road}`, { "pages:read": true, [road === "directory" ? "actions:delegate" : "actions:invoke"]: true });
  const relay: ActionDefinition<{ document: string }, { text: string }> = { capability_id: `${base.id}.relay`, operation: "query",
    action: { title: "转读", description: "Read a document for the caller.", kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "agent", "mcp"], permissions: [CALLERS_READ],
      subject_kinds: [], input_schema: { type: "object", properties: { document: { type: "string" } }, required: ["document"] }, output_schema: { type: "object" } } };
  const definition: PluginDefinition = { ...base.definition, manifest: { ...base.definition.manifest, actions: [relay] }, async start(context: PluginStartContext) {
    await base.definition.start(context);
    return { views: [], actions: [{ ...relay, handle: async (_caller: ActionExecutionContext, input: unknown) => {
      const read = { ...pagesActions.subject, provider_id: builtinPluginUuid("pages") }, asked = { subject_id: (input as { document: string }).document };
      const answer = await context.services!.actions![road]!.invoke(read, asked) as ActionSubjectContext;
      return { text: answer.content };
    } }] };
  } };
  return { ...base, definition, relay };
}

async function world(t: TestContext, fixtures: readonly ReturnType<typeof goBetween>[] = []) {
  const f = await serveHomeRuntime(t, fixtures.length ? { pluginFixtures: { project: fixtures.map(item => item.definition) } } : {});
  const project = await f.project("薪酬", [builtinPluginUuid("pages")]);
  for (const fixture of fixtures) await grantPartitionFixture(f.host, project, fixture.id, fixture.held);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const as = (caller: ActionCallContext) => async <I, O>(definition: ActionDefinition<I, O>, input: I) => await client.invoke(caller, definition, input) as O;
  const me = as(person);
  const agent = as({ ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } });
  const outside = as({ ...person, actor_id: "mcp:client", audience: "mcp", principal: { kind: "mcp_client", client_id: "client" } });
  const secret = (await me(pagesActions.create, { title: "薪酬方案", body: body(SECRET) })).document;
  const open = (await me(pagesActions.create, { title: "发放日历", body: body("奖金发放日是一月二十日") })).document;
  const subject = { kind: "pages_document", id: secret.id }, other = { kind: "pages_document", id: open.id };
  // Listed first, so that there is a card to set.
  await untilSetup(async () => {
    const { cards } = await me(knowledgeManageActions.cards, { subjects: [subject, other] });
    return cards.length === 2 ? cards : undefined;
  }, "both documents are listed");
  const exclude = (excluded: boolean) => me(knowledgeManageActions.exclude, { subject, excluded });
  const receipts = async (of = subject): Promise<KnowledgeReceiptsResponse> => me(knowledgeManageActions.receipts, { subject: of });
  return { f, project, person, me, agent, outside, secret, open, subject, other, exclude, receipts };
}

test("a document kept from AI is neither found nor read by an agent or an MCP client, whichever action it uses", { timeout: 90_000 }, async t => {
  const { me, agent, outside, secret, open, subject, exclude, receipts } = await world(t);
  const found = async (call: typeof agent) => (await call(searchActions.query, { query: "发放", scope: "project" })).hits.map(hit => hit.subject.id).sort();
  const listed = async (call: typeof agent) => (await call(pagesActions.list, {})).items.map(item => item.id).sort();
  const both = [secret.id, open.id].sort();
  for (const call of [agent, outside]) {
    assert.deepEqual(await found(call), both, "before it is kept back, AI finds it");
    assert.equal((await call(pagesActions.get, { id: secret.id })).document.id, secret.id);
  }
  const { hit_id } = (await me(searchActions.query, { query: "发放", scope: "project" })).hits.find(hit => hit.subject.id === secret.id)!;
  await exclude(true);
  for (const call of [agent, outside]) {
    assert.notEqual((await call(searchActions.open, { hit_id })).state, "ok", "nor opened from an answer it had before");
    await assert.rejects(call(knowledgeActions.read, { subject }), kept);
    await assert.rejects(call(pagesActions.subject, { subject_id: secret.id }), kept, "the owner's object reading");
    await assert.rejects(call(pagesActions.get, { id: secret.id }), kept, "the owner's own reading of the whole piece");
    await assert.rejects(call(pagesActions.versions, { id: secret.id }), kept);
    assert.deepEqual(await found(call), [open.id], "search leaves it out");
    assert.deepEqual(await listed(call), [open.id], "so does the owner's list");
  }
  // The person's own work with it is as before, what AI could not open included: the search they share did not let go of it.
  assert.equal((await me(searchActions.open, { hit_id })).state, "ok");
  assert.deepEqual(await found(me), both);
  assert.deepEqual(await listed(me), both);
  assert.equal((await me(pagesActions.get, { id: secret.id })).document.id, secret.id);
  await exclude(false);
  const before = (await receipts()).total;
  assert.ok((await agent(pagesActions.subject, { subject_id: secret.id })).content.includes(SECRET), "given back, it is read again");
  const after = await receipts();
  assert.equal(after.total, before + 1, "and the reading is on the record, whichever action it was");
  assert.deepEqual([after.receipts[0]!.subject, after.receipts[0]!.audience, after.receipts[0]!.via], [subject, "agent", "read"]);
  assert.ok(after.receipts[0]!.chars >= SECRET.length);
  await agent(knowledgeActions.read, { subject });
  assert.equal((await receipts()).total, before + 2, "one reading through project knowledge is one record");
});

for (const road of ["dependencies", "directory"] as const) test(`a plugin asked by AI does not read a document kept from AI for it (${road})`, { timeout: 90_000 }, async t => {
  const between = goBetween(road);
  const { me, agent, secret, exclude } = await world(t, [between]);
  const relay = { ...between.relay, provider_id: between.id };
  assert.ok((await agent(relay, { document: secret.id })).text.includes(SECRET));
  await exclude(true);
  await assert.rejects(agent(relay, { document: secret.id }), kept);
  assert.ok((await me(relay, { document: secret.id })).text.includes(SECRET), "for the person it reads as before");
});

/**
 * Queries open to AI that name a thing which is not an object of theirs, and what it is. Whatever else takes an id says that the object it
 * reads is there (`input_subject`, or `id`), so a kept one is refused by it with the platform's own sentence.
 */
const ELSEWHERE: Readonly<Record<string, string>> = {
  "ppt.charts.read": "a table of another plugin", "artifacts.references.open": "a file's path in the project's folder",
  "feed.rules.preview": "a source to try a filter on", "diff.state": "a fixed version, which it reads through the platform's artifacts", "goals.tree.read": "a proposal", "coding.state": "a folder", "coding.artifacts.list": "a version, for a list", "pages.generations.get": "a generation",
  "work-brief.issues.list": "a time briefs are written at, to list by",
  "cognia.workspace.get": "a domain and a source to list by", "cognia.material.search": "a domain and a source to search in",
};
test("every shipped query open to AI that takes an object's id says so, optional ones included", () => {
  const actions = [...PAGE_REGISTRATIONS.flatMap(({ manifest }) => manifest.actions ?? []), ...ARTIFACT_ACTIONS];
  const listed = new Set(actions.filter(({ action }) => isSearchEntriesSource(action)).flatMap(({ action }) => action.subject_kinds));
  const silent = actions.filter(({ capability_id, operation, action }) => {
    if (operation !== "query" || !action.audiences.some(one => one === "agent" || one === "mcp") || !action.subject_kinds.some(kind => listed.has(kind))) return false;
    const names = Object.keys((action.input_schema as { properties?: object }).properties ?? {}).filter(field => !/^(?:request|slot|run|version|proposal)_id$/.test(field) && /(^|_)id$|^reference$/.test(field));
    if (!names.length || isSubjectReader(action) || action.output_type === SUBJECT_STATE_TYPE) return false;
    return !action.input_subject && !(names.includes("id") && action.subject_kinds.length === 1) && !Object.hasOwn(ELSEWHERE, capability_id);
  }).map(item => item.capability_id);
  assert.deepEqual(silent, []);
});

/** Actions that take the id of an object they neither read nor change: which one it is stays unsaid. */
const POINTS_ONLY: Readonly<Record<string, string>> = {
  "goals.artifacts.link_subjects": "which of these ids are goals", "goals.attach.create": "an object of any kind that a new goal points at; its text is what the caller gives",
  "pages.artifacts.referrers": "a version of any kind, for the documents that point at it",
  "work-brief.rhythms.save": "a time briefs are written at, a setting", "work-brief.rhythms.enabled": "a time briefs are written at, a setting", "work-brief.reads.save": "what briefs are written from, a setting", "work-brief.rhythms.delete": "a time briefs are written at, a setting",
  "work-brief.issues.write": "a time briefs are written at, a setting", "work-brief.issues.stop": "one being written, no brief yet", "work-brief.issues.hand-in": "one being written, no brief yet; the platform fills it in",
  "workflows.usages": "an action or a plugin that saved workflows use, neither of them an object",
  "coding.round.materials": "the role the round runs as; the Goal it reads is the one that round's conversation is for",
};
test("every shipped action open to AI that takes objects by id says of what kind they are", () => {
  const silent = PAGE_REGISTRATIONS.flatMap(({ manifest }) => manifest.actions ?? []).filter(({ capability_id, action }) =>
    action.audiences.some(one => one === "agent" || one === "mcp") && !action.subject_kinds.length && !Object.hasOwn(POINTS_ONLY, capability_id)
    && Object.keys((action.input_schema as { properties?: object }).properties ?? {}).some(field =>
      /(^|_)(?:ids?|keys?|refs?)$|^subjects?$|^entries$|^reference$/.test(field) && !/request|idempotency|slot|connection/.test(field)))
    .map(item => item.capability_id);
  assert.deepEqual(silent, []);
});

/** One object of each kind that a project lists and a test can make, each with a word of its own that nothing else says. */
async function oneOfEach(run: (capability: string, input: unknown) => Promise<unknown>) {
  const today = new Date().toISOString().slice(0, 10), later = new Date(Date.now() + 3 * 86_400_000).toISOString().replace(/\.\d+Z$/, "+00:00");
  const at = (value: unknown, path: string) => path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], value) as string;
  const category = at(await run("jelly.category.save", { name: "工作", color: "#112233", sort_index: 1 }), "category.id");
  const made: { kind: string; id: string; word: string }[] = [];
  for (const [kind, word, capability, input, id] of [
    ["pages_document", "KEPTPAGE", "pages.create", { title: "页甲", body: body("KEPTPAGE") }, "document.id"],
    ["goal", "KEPTGOAL", "goals.create", { title: "目标乙", outcome: "KEPTGOAL", why: "KEPTGOAL", idempotency_key: randomUUID() }, "goal.goal_id"],
    ["jelly_item", "KEPTEVENT", "jelly.item.create", { item: { id: randomUUID(), title: "谈薪", kind: "event", category_id: category, notes: "KEPTEVENT", start_date: today, end_date: today, is_all_day: true } }, "item.id"],
    ["jelly_item", "KEPTSERIES", "jelly.series.create", { series: { title: "每周谈薪", notes: "KEPTSERIES", start_date: today, rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] } } }, "series.id"],
    ["inbox_entry", "KEPTINBOX", "inbox.capture", { title: "来信", body: "KEPTINBOX", request_id: randomUUID() }, "subject.id"],
    ["jelly_note", "KEPTNOTE", "jelly.note.save", { title: "笔记", body: "KEPTNOTE", day: today }, "note.id"],
    ["schedule_task", "KEPTSCHEDULE", "schedule.tasks.create", { title: "提醒", instructions: "KEPTSCHEDULE", at: later }, "item.id"],
    ["todo_item", "KEPTTODO", "todo.items.create", { title: "待办", notes: "KEPTTODO", planned_date: today }, "item.id"],
    ["risk", "KEPTRISK", "risk.create", { title: "风险", statement: "KEPTRISK", impact: "high", likelihood: "high" }, "risk.risk_id"],
    ["lingguang_spark", "KEPTSPARK", "lingguang.create", { title: "灵光", body: "KEPTSPARK" }, "spark.id"],
    ["cognia_material", "KEPTMATERIAL", "cognia.material.create", { title: "材料", body: "KEPTMATERIAL" }, "material.id"],
    ["feed_item", "KEPTFEED", "feed.content.receive", { title: "消息", body: "KEPTFEED", request_id: randomUUID() }, "subject.id"],
    ["artifact", "KEPTARTIFACT", "artifacts.import.file", { source: "file", filename: "salary.md", content: "# x\n\nKEPTARTIFACT" }, "version_uuid"],
  ] as const) made.push({ kind, word, id: at(await run(capability, input), id) });
  return made;
}

test("no query open to AI answers with a word of an object kept from it, however it is asked", { timeout: 240_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("全部", [...new Set(PAGE_REGISTRATIONS.map(({ manifest }) => manifest.plugin_uuid))]);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" }, locale: "zh" };
  const made = await oneOfEach((capability_id, input) => Promise.resolve(client.invoke(person, { capability_id } as never, input as never)));
  for (const { kind, id } of made) {
    await untilSetup(async () => {
      const { cards } = await client.invoke(person, knowledgeManageActions.cards, { subjects: [{ kind, id }] }) as { cards: unknown[] };
      return cards.length ? cards : undefined;
    }, `${kind} is listed`);
    await client.invoke(person, knowledgeManageActions.exclude, { subject: { kind, id }, excluded: true });
  }
  const now = new Date(), day = now.toISOString().slice(0, 10), instants = { from: new Date(+now - 86_400_000), to: new Date(+now + 7 * 86_400_000), now };
  const told = new Set<string>(), broken = new Set<string>();
  let asked = 0;
  for (const { capability_id, provider, operation, action, availability } of await client.discover(agent)) {
    if (operation !== "query" || !availability.available || action.account || action.owner_only) continue;
    const { properties = {}, required = [] } = action.input_schema as { properties?: Record<string, { pattern?: string }>; required?: readonly string[] };
    const base: Record<string, unknown> = {}, names: string[] = [];
    let askable = true;
    for (const [field, schema] of Object.entries(properties)) {
      const needed = required.includes(field);
      if (/(^|_)ids?$/.test(field) && field !== "request_id" || ["reference", "subject", "subjects"].includes(field)) names.push(field);
      else if (field === "with_content") base[field] = true;
      else if (!needed) continue;
      else if (field === "cursor") base[field] = null;
      else if (field === "limit") base[field] = 50;
      else if (field in instants) base[field] = instants[field as keyof typeof instants].toISOString();
      else if (field === "start" || field === "end") base[field] = schema.pattern ? day : now.toISOString();
      else if (field === "request_id") base[field] = randomUUID();
      else if (field === "query") base[field] = "KEPT";
      else if (field === "fields") base[field] = ["title", "status"];
      else askable = false;
    }
    if (!askable) continue;
    const inputs = names.some(name => required.includes(name)) ? [] : [base];
    for (const name of names) for (const { kind, id } of made) {
      if (names.some(other => other !== name && required.includes(other)) || name === "reference" && kind !== "artifact") continue;
      inputs.push({ ...base, [name]: /ids$/.test(name) ? [id] : name === "reference" ? { version_uuid: id } : name === "subject" ? { kind, id } : name === "subjects" ? [{ kind, id }] : id });
    }
    for (const input of inputs) {
      asked += 1;
      const answer = await Promise.resolve(client.invoke(agent, { capability_id, provider_id: provider.provider_id }, input as never)).then(value => JSON.stringify(value) ?? "", (error: unknown) => {
        // Nothing was named, so nothing kept was asked for: the rest of what it reads is still AI's to have.
        if (input === base && error instanceof ActionError && error.code === "knowledge.excluded") broken.add(capability_id);
        return "";
      });
      for (const { word } of made) if (answer.includes(word)) told.add(`${capability_id} ${Object.keys(input).join(",")} -> ${word}`);
    }
  }
  assert.ok(asked > 200, `the sweep asked ${asked} questions`);
  assert.deepEqual([...told], []);
  assert.deepEqual([...broken], []);
});

test("only what is the kept object, or is said of it, leaves an answer: what merely points at it stays", () => {
  const goal = { kind: "goal", id: "goal-kept" }, page = { kind: "pages_document", id: "page-kept" }, elsewhere = { kind: "pages_document", id: "page-other" };
  const recorded: { chars: number; revision: string }[] = [];
  const cards = {
    get: (project: string, subject: { id: string }) => project === "p" && [goal.id, page.id].includes(subject.id) ? { excluded: true, revision: "card" } as never : subject.id === "read" ? { excluded: false, revision: "card" } as never : null,
    excluded: (project: string) => project === "p" ? [goal, page] : [elsewhere], addReceipt: (receipt: { chars: number; revision: string }) => { recorded.push(receipt); },
  };
  const agent: ActionCallContext = { actor_id: "agent", project_id: "p", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  const given = (action: Partial<ActionDefinition["action"]>, result: unknown, input: unknown = {}, operation: "query" | "command" = "query") => {
    const authority = aiReadingAuthority(cards, agent, { capability_id: "x", operation, action: { title: "x", description: "x", kind: "query", subject_kinds: [], audiences: ["agent"], permissions: [], input_schema: {}, ...action } as ActionDefinition["action"] }, input)!;
    authority.assertCurrent();
    return authority.deliver!(result);
  };
  // A task has an id of its own; the goal it is for is only what it points at. An event has none: it is told of its subject.
  const tasks = { items: [{ id: "task", kind: "task", subject: goal, instructions: "stays" }, { id: page.id, kind: "event", notes: "goes" }] };
  assert.deepEqual(given({ subject_kinds: ["pages_document"], result_items: { list: "items", id: "id" } }, tasks), { items: [tasks.items[0]] });
  assert.deepEqual(given({ subject_kinds: ["schedule_task"] }, { events: [{ event_id: "e", subject: goal, title: "goes" }, { event_id: "f", subject: { kind: "goal", id: "g" }, title: "stays" }] }),
    { events: [{ event_id: "f", subject: { kind: "goal", id: "g" }, title: "stays" }] });
  // Wherever it is: deep in the answer, wrapped in an entry, in a field of its own. A bare reference says nothing and stays.
  assert.deepEqual(given({ subject_kinds: ["goal"] }, { board: { columns: [{ name: "a", goals: [{ goal_id: goal.id, title: "goes" }, { goal_id: "g", title: "stays" }] }], active: { goal_id: goal.id, title: "goes" } }, due: [{ late: true, item: { id: goal.id, title: "goes" } }], points_at: goal }),
    { board: { columns: [{ name: "a", goals: [{ goal_id: "g", title: "stays" }] }], active: null }, due: [], points_at: goal });
  // Inside another object's record it is what that object points at: by its name, without a word of it, whatever shape the pointer has.
  const flow = { workflow: { id: "flow", start: { watch: { owner: "pages", ...page, title: "名字", excerpt: "goes" } }, sources: [{ plugin_id: "pages", subject: page, open: { surface_id: "s", id: page.id }, quote: "goes" }], cites: [page] } };
  assert.deepEqual(given({ subject_kinds: ["workflow"] }, flow), { workflow: { id: "flow", start: { watch: { owner: "pages", ...page, title: "名字" } }, sources: [{ plugin_id: "pages", subject: page, open: { surface_id: "s", id: page.id } }], cites: [page] } });
  assert.deepEqual(given({}, { items: [{ id: "spark", text: "stays", source: { ...page, title: "名字", text: "goes" } }], links: [page] }), { items: [{ id: "spark", text: "stays", source: { ...page, title: "名字" } }], links: [page] });
  // A command is refused for any of the things it acts on, not for what it points at or what a text mentions.
  const command = (input: unknown) => given({ subject_kinds: ["pages_document"] }, {}, input, "command");
  for (const input of [{ item_id: page.id }, { ids: ["a", page.id] }, { entries: [page.id] }, { refs: [{ id: page.id }] }, { change: { parent_id: page.id } },
    // By whatever field: the whole value is its id, or goes on from it to one part of it.
    { entry_key: page.id }, { entries: [`${page.id}@2026-12-25`] }, { items: [{ kind: "page", payload: { parent: page.id } }] }]) assert.throws(() => command(input), kept, JSON.stringify(input));
  for (const input of [{ id: "a", links: [page] }, { id: "a", body: { type: "doc", content: [{ type: "mention", attrs: { id: page.id } }] } }, { id: "a", title: `${page.id} 的说明` }, { id: `${page.id}-2` }, { goal_id: goal.id }]) assert.deepEqual(command(input), {}, JSON.stringify(input));
  // A part of it is it: one day of a repeating entry. What a record without an id of its own says beside the piece's id is the piece's.
  assert.deepEqual(given({ subject_kinds: ["pages_document"] }, { days: [{ id: `${page.id}@2026-12-25`, notes: "goes" }, { id: `${page.id}-2`, notes: "stays" }] }), { days: [{ id: `${page.id}-2`, notes: "stays" }] });
  assert.throws(() => given({ subject_kinds: ["pages_document"] }, {}, { id: `${page.id}@2026-12-25` }), kept);
  assert.deepEqual(given({ subject_kinds: ["draft"] }, { draft: { id: "d", body: "stays", references: [{ label: "S1", document_id: page.id, title: "名字", body: "goes" }] } }), { draft: { id: "d", body: "stays", references: [{ label: "S1", document_id: page.id, title: "名字" }] } });
  assert.throws(() => given({ subject_kinds: ["pages_document"] }, { id: page.id, title: "名字", body: "goes" }), kept, "an answer that is the piece itself");
  // A hit of another project is kept back there, not here.
  assert.deepEqual(given({}, { hits: [{ hit_id: "1", project_id: "q", subject: elsewhere }, { hit_id: "2", project_id: "p", subject: elsewhere }] }), { hits: [{ hit_id: "2", project_id: "p", subject: elsewhere }] });
  const untouched = { items: [{ goal_id: "g" }] };
  assert.equal(given({ subject_kinds: ["goal"] }, untouched), untouched, "an answer that holds nothing kept is handed over as it is");
  for (const operation of ["query", "command"] as const) assert.throws(() => given({ subject_kinds: ["goal"], input_subject: { id: "goal_id" } }, {}, { goal_id: goal.id }, operation), kept);
  // Only text that was handed over is a reading, at the revision it was read at. A name, a list or a command is none.
  assert.equal(recorded.length, 0);
  const reader = { subject_kinds: ["pages_document"], input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_CONTEXT_TYPE };
  given(reader, { subject: { kind: "pages_document", id: "read" }, revision: "7", title: "t", content: "four" }, { subject_id: "read" });
  given(reader, { subject: { kind: "pages_document", id: "read" }, revision: "7", title: "t", content: "f" }, { subject_id: "read", page_size: 1 });
  given({ subject_kinds: ["pages_document"], result_items: { list: "items", id: "id" } }, { items: [] }, { id: "read" });
  given({ subject_kinds: ["pages_document"] }, { document: { id: "read", version: 9 } }, { id: "read" });
  given({ subject_kinds: ["pages_document"] }, { document: { id: "read", version: 10 } }, { id: "read" }, "command");
  assert.deepEqual(recorded.map(({ chars, revision }) => [chars, revision]), [[4, "7"], [0, "9"]]);
});

test("what quotes a kept piece is read by AI without the quote: a conclusion's sources, and what a document was made from; one day of a kept repeating entry is not AI's to change", { timeout: 120_000 }, async t => {
  const asked: string[] = [];
  const f = await serveHomeRuntime(t, { completeText: async prompt => {
    const text = JSON.stringify(prompt);
    asked.push(text);
    return text.includes("M1") && !text.includes("S1") ? '{"labels":["M1","M2"]}' : text.includes("S1") ? '{"title":"答","body":"结论 [S1]","cited":["S1"]}' : '{"title":"稿","body":"写好了","markdown":"写好了"}';
  } });
  const project = await f.project("引文", ["cognia", "pages", "inbox", "feed", "jelly"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference), agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  const keep = async (subject: { kind: string; id: string }) => {
    await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [subject] }) as { cards: unknown[] }).cards.length || undefined, `${subject.kind} is listed`);
    await client.invoke(person, knowledgeManageActions.exclude, { subject, excluded: true });
  };
  const { material } = await run<{ material: { id: string } }>(person, "cognia.material.create", { title: "薪酬", body: SECRET });
  const { draft } = await run<{ draft: { id: string } }>(person, "cognia.knowledge.synthesize", { material_ids: [material.id], question: "总结" });
  const { material: conclusion } = await run<{ material: { id: string } }>(person, "cognia.draft.save", { id: draft.id });
  const entry = (await run<{ subject: { kind: string; id: string } }>(person, "inbox.capture", { title: "来信", body: SECRET, request_id: randomUUID() })).subject;
  await run(person, "inbox.pages.generate", { entry_keys: [entry.id], instructions: "写", title: "稿", request_id: randomUUID() });
  await keep({ kind: "cognia_material", id: material.id });
  await keep(entry);
  for (const [capability_id, input] of [["cognia.draft.get", { id: draft.id }], ["cognia.material.get", { id: conclusion.id }], ["pages.generations.list", {}]] as const) {
    assert.ok(JSON.stringify(await run(person, capability_id, input)).includes(SECRET), `${capability_id}: the person reads it as before`);
    const given = JSON.stringify(await run(agent, capability_id, input));
    assert.ok(!given.includes(SECRET), given);
  }
  assert.ok(JSON.stringify(await run(agent, "cognia.draft.get", { id: draft.id })).includes("结论 [S1]"), "the conclusion itself is still AI's to read");
  await assert.rejects(run(agent, "inbox.entry.status", { entry_key: entry.id, status: "done" }), kept);
  // A plugin that picks from its whole store for a model of its own is told what to leave out; one that needs a kept piece says so.
  const rest = (await run<{ material: { id: string } }>(person, "cognia.material.create", { title: "日历", body: "发放日是一月二十日" })).material.id;
  asked.length = 0;
  await run(agent, "cognia.knowledge.query", { question: "年终奖什么时候发" });
  assert.ok(asked.length > 1 && asked.some(text => text.includes("一月二十日")) && !asked.some(text => text.includes(SECRET) || text.includes("薪酬")), asked.join("\n"));
  await assert.rejects(run(agent, "cognia.knowledge.synthesize", { replaces: conclusion.id }), (error: unknown) => error instanceof ActionError && error.text_key === "cognia.error.source-kept-from-ai");
  asked.length = 0;
  await run(person, "cognia.knowledge.query", { question: "年终奖什么时候发" });
  assert.ok(asked.some(text => text.includes(SECRET)), "the person asks over everything");
  assert.ok(rest);

  const day = new Date().toISOString().slice(0, 10);
  const { series } = await run<{ series: { id: string } }>(person, "jelly.series.create", { series: { title: "每周谈薪", notes: SECRET, start_date: day, rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] } } });
  await keep({ kind: "jelly_item", id: series.id });
  await assert.rejects(run(agent, "jelly.entries.change", { entries: [`${series.id}@${day}`], change: "complete" }), kept);
  await assert.rejects(run(agent, "jelly.entries.delete", { entries: [`${series.id}@${day}`] }), kept);
  assert.ok(JSON.stringify(await run(person, "jelly.calendar.list", { start: day, end: day })).includes(SECRET), "the person's day is as it was");
  assert.ok(!JSON.stringify(await run(agent, "jelly.calendar.list", { start: day, end: day })).includes(SECRET));
});

test("a message and the matter it stands as are kept from AI together, whichever the person sets, the one that comes later included; both are given back together", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("来信", ["feed", "inbox"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference), agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  type Card = { subject: { kind: string; id: string }; excluded: boolean };
  const cards = async (...subjects: { kind: string; id: string }[]) => untilSetup(async () => {
    const found = (await client.invoke(person, knowledgeManageActions.cards, { subjects }) as { cards: Card[] }).cards;
    return found.length === subjects.length ? new Map(found.map(card => [card.subject.kind, card.excluded])) : undefined;
  }, "each is listed");
  const exclude = (subject: { kind: string; id: string }, excluded: boolean) => client.invoke(person, knowledgeManageActions.exclude, { subject, excluded });
  const read = async () => JSON.stringify([await run(agent, "feed.content.list", {}), await run(agent, "inbox.list", {}), await run(agent, "search.query", { query: "三个月", scope: "project" })]);
  const entry = (await run<{ subject: { kind: string; id: string } }>(person, "inbox.capture", { title: "来信", body: SECRET, request_id: randomUUID() })).subject;
  const item = { kind: "feed_item", id: (await run<{ items: { item_id: string }[] }>(person, "feed.content.list", {})).items[0]!.item_id };
  await cards(entry, item);
  for (const [set, other] of [[entry, item], [item, entry]] as const) {
    await exclude(set, true);
    assert.deepEqual([...(await cards(entry, item)).values()], [true, true], `${set.kind} takes ${other.kind} with it`);
    assert.ok(!(await read()).includes(SECRET));
    await exclude(other, false);
    assert.deepEqual([...(await cards(entry, item)).values()], [false, false], "and either gives both back");
  }
  assert.ok((await read()).includes(SECRET));
  // One that stands in the Inbox twice, put there by a rule and again by the person.
  await run(person, "feed.rules.create", { name: "工资", match: { contains: "两件" }, admission: "inbox" });
  const twice = (await run<{ subject: { kind: string; id: string } }>(person, "feed.content.receive", { title: "两件", body: SECRET, request_id: randomUUID() })).subject;
  await run(person, "feed.items.admit", { item_id: twice.id });
  // Another arrival makes the Inbox list itself again.
  await run(person, "inbox.capture", { title: "又一件", body: "又一件", request_id: randomUUID() });
  const matters = (await run<{ items: { entry_key: string; subject_id: string }[] }>(person, "inbox.list", {})).items.filter(row => row.subject_id === twice.id).map(row => ({ kind: "inbox_entry", id: row.entry_key }));
  assert.equal(matters.length, 2);
  const all = async () => (await untilSetup(async () => {
    const found = (await client.invoke(person, knowledgeManageActions.cards, { subjects: [twice, ...matters] }) as { cards: Card[] }).cards;
    return found.length === 3 ? found : undefined;
  }, "all three are listed")).map(card => card.excluded);
  await all();
  await exclude(matters[0]!, true);
  assert.deepEqual(await all(), [true, true, true]);
  await exclude(matters[1]!, false);
  assert.deepEqual(await all(), [false, false, false]);
  await exclude(twice, true);
  // One admitted to the Inbox only after it was set aside.
  const late = (await run<{ subject: { kind: string; id: string } }>(person, "feed.content.receive", { title: "后来的", body: SECRET, request_id: randomUUID() })).subject;
  await cards(late);
  await exclude(late, true);
  const admitted = await run<{ owner_plugin_uuid: string; entry_id: string }>(person, "feed.items.admit", { item_id: late.id });
  const matter = { kind: "inbox_entry", id: `${admitted.owner_plugin_uuid}:${admitted.entry_id}` };
  await run(person, "inbox.capture", { title: "别的", body: "别的", request_id: randomUUID() });
  assert.deepEqual([...(await cards(late, matter)).values()], [true, true]);
  await assert.rejects(run(agent, "inbox.subject.read", { subject_id: matter.id }), kept);
});

test("a decision a goal waits for is set aside by itself, and tells AI nothing of a goal that is", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("决定", ["goals", "inbox", "feed"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference), agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  const goal = { kind: "goal", id: (await run<{ goal: { goal_id: string } }>(person, "goals.create", { title: "谈薪目标", outcome: SECRET, why: SECRET, idempotency_key: randomUUID() })).goal.goal_id };
  await f.host.withProject(project.reference, runtime => {
    goalApplicationOf(runtime).goalTreeSubmission.submitGoalTreeProposal({ project_id: project.project_id, actor_id: "runtime:test:session", root_goal_id: goal.id, summary: "新增子目标",
      items: [{ item_id: "child", kind: "goal", operation: "create", payload: { goal_id: "child", title: "子目标", outcome: "结果" }, source_refs: ["runtime"], reason: "x", confidence: 1 }], idempotency_key: "propose" });
  });
  const decision = { kind: "inbox_entry", id: (await run<{ items: { entry_key: string }[] }>(person, "inbox.list", {})).items[0]!.entry_key };
  const set = async (subject: { kind: string; id: string }, excluded: boolean) => {
    await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [subject] }) as { cards: unknown[] }).cards.length || undefined, `${subject.kind} is listed`);
    await client.invoke(person, knowledgeManageActions.exclude, { subject, excluded });
  };
  const goalText = () => run(agent, "goals.subject.read", { subject_id: goal.id });
  await set(decision, true);
  assert.ok(JSON.stringify(await goalText()).includes(SECRET), "the goal is still AI's to read");
  await set(goal, true);
  await set(decision, false);
  await assert.rejects(goalText(), kept);
  for (const [capability_id, input] of [["inbox.list", {}], ["inbox.subject.read", { subject_id: decision.id }], ["search.query", { query: "三个月", scope: "project" }]] as const) {
    const given = await run(agent, capability_id, input).then(JSON.stringify, (error: unknown) => { assert.deepEqual(error instanceof ActionError && error.code, "knowledge.excluded"); return ""; });
    assert.ok(!given.includes(SECRET), `${capability_id}: ${given}`);
  }
});

test("a plugin asks what is kept right before each model call: what is set aside meanwhile, and what it quotes of another plugin", { timeout: 120_000 }, async t => {
  const asked: string[] = [];
  let picking: (() => Promise<unknown>) | undefined;
  const f = await serveHomeRuntime(t, { completeText: async prompt => {
    const text = JSON.stringify(prompt);
    asked.push(text);
    if (text.includes("waiting_on")) return '{"subject":"催","letter":"请回复"}';
    if (text.includes("S1")) return '{"title":"答","body":"结论 [S1]","cited":["S1"]}';
    await picking?.();
    return '{"labels":["M1","M2"]}';
  } });
  const project = await f.project("当场问", ["cognia", "todo"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference), agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  const material = async (title: string, body: string) => ({ kind: "cognia_material", id: (await run<{ material: { id: string } }>(person, "cognia.material.create", { title, body })).material.id });
  const salary = await material("薪酬", SECRET), calendar = await material("日历", "发放日是一月二十日");
  await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [salary, calendar] }) as { cards: unknown[] }).cards.length === 2 || undefined, "both are listed");
  picking = () => client.invoke(person, knowledgeManageActions.exclude, { subject: salary, excluded: true });
  await run(agent, "cognia.knowledge.query", { question: "年终奖什么时候发" });
  assert.equal(asked.length, 2);
  assert.ok(asked[1]!.includes("一月二十日") && !asked[1]!.includes(SECRET), asked[1]);

  const cognia = builtinPluginUuid("cognia");
  const { item } = await run<{ item: { id: string } }>(person, "todo.items.create", { title: "等回复", status: "waiting", waiting: { who: "王", what: "数字", follow_up_on: null }, request_id: randomUUID(),
    sources: [{ plugin_id: cognia, label_ref: { key: "cognia.material.artifact", owner: cognia }, subject: salary, title: "薪酬", excerpt: SECRET, reason: "", open: null }] });
  for (const [caller, whole] of [[agent, false], [person, true]] as const) {
    asked.length = 0;
    await run(caller, "todo.nudge.draft", { ids: [item.id] });
    assert.equal(asked.some(text => text.includes(SECRET)), whole);
  }
});

test("a goal's deliverables are listed to AI though one of them is kept from it: that one stands there without its title", { timeout: 90_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("交付", [builtinPluginUuid("goals")]);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const run = async (caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as Record<string, never>;
  const imported = async (name: string) => (await run(person, "artifacts.import.file", { source: "file", filename: `${name}.md`, content: `# ${name}` })).version_uuid as string;
  const [keptId, openId] = [await imported("薪酬"), await imported("日历")];
  const goal_id = ((await run(person, "goals.create", { title: "目标", outcome: "o", why: "w", idempotency_key: randomUUID() })).goal as { goal_id: string }).goal_id;
  for (const version_uuid of [keptId, openId]) await run(person, "goals.deliverables.add", { goal_id, reference: { version_uuid } });
  await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [{ kind: "artifact", id: keptId }] }) as { cards: unknown[] }).cards.length || undefined, "the version is listed");
  await client.invoke(person, knowledgeManageActions.exclude, { subject: { kind: "artifact", id: keptId }, excluded: true });
  const listed = (await run({ ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } }, "goals.deliverables.list", { goal_id })).items as { reference: { version_uuid: string }; title: string | null }[];
  assert.deepEqual(new Map(listed.map(item => [item.reference.version_uuid, item.title === null])), new Map([[keptId, true], [openId, false]]));
});

test("AI changes nothing of a document kept from it, one by one or many at once; the person does as before", { timeout: 90_000 }, async t => {
  const { me, agent, secret, open, exclude } = await world(t);
  await exclude(true);
  const change = { id: secret.id, starred: true, read_version: secret.version };
  await assert.rejects(agent(pagesActions.update, change), kept);
  assert.equal((await me(pagesActions.get, { id: secret.id })).document.version, secret.version, "nothing was written");
  assert.equal((await me(pagesActions.update, change)).document.starred, true);
  assert.equal((await agent(pagesActions.update, { id: open.id, starred: true, read_version: open.version })).document.starred, true, "and it goes on with the others");
});

test("AI saves back whole what points at a kept document, and the person loses nothing; a batch that holds a kept one is refused whole", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("引用", ["pages", "workflows", "work-brief", "todo"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference), agent: ActionCallContext = { ...person, actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
  // The owners' own shapes, as an Agent gets and gives them.
  const run = async (caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as never;
  const keep = async (subject: { kind: string; id: string }) => {
    await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [subject] }) as { cards: unknown[] }).cards.length || undefined, `${subject.kind} is listed`);
    await client.invoke(person, knowledgeManageActions.exclude, { subject, excluded: true });
  };
  const document = (await run(person, "pages.create", { title: "薪酬方案", body: body(SECRET) }) as { document: { id: string } }).document, subject = { kind: "pages_document", id: document.id };
  await run(person, "workflows.create", { title: "盯文档", steps: [], start: { watch: { owner: builtinPluginUuid("pages"), ...subject, title: "薪酬方案" } } });
  const brief_id = (await run(person, "work-brief.briefs.save", { title: "简报", new_topic: true, request_id: randomUUID(), draft: { claims: [{ text: "结论", cites: [subject] }] } }) as { brief: { brief_id: string } }).brief.brief_id;
  await keep(subject);

  type Flow = { workflow_id: string; revision: number; steps: unknown[]; start: unknown };
  const id = (await run(person, "workflows.list", {}) as { items: { workflow_id: string }[] }).items[0]!.workflow_id, flow = async (caller: ActionCallContext) => (await run(caller, "workflows.get", { id }) as { workflow: Flow }).workflow;
  const mine = await flow(person), given = await flow(agent);
  await run(agent, "workflows.update", { id, revision: given.revision, title: "盯着文档", steps: given.steps, start: given.start });
  assert.deepEqual((await flow(person)).start, mine.start);

  type Claim = { claim_id: string; text: string; cites: { subject: unknown }[] };
  const claims = async (caller: ActionCallContext) => (await run(caller, "work-brief.briefs.get", { brief_id }) as { version: { claims: Claim[] } }).version.claims;
  const theirs = await claims(agent);
  await run(agent, "work-brief.briefs.save", { brief_id, request_id: randomUUID(), draft: { claims: theirs.map(claim => ({ claim_id: claim.claim_id, text: `${claim.text}。`, cites: claim.cites.map(cite => cite.subject) })) } });
  assert.deepEqual((await claims(person)).map(claim => [claim.text, claim.cites.map(cite => cite.subject)]), [["结论。", [subject]]]);

  const [first, second] = [await run(person, "todo.items.create", { title: "甲" }), await run(person, "todo.items.create", { title: "乙" })] as { item: { id: string } }[], ids = [first!.item.id, second!.item.id];
  await keep({ kind: "todo_item", id: ids[0]! });
  await assert.rejects(run(agent, "todo.items.batch", { ids, change: { status: "done" } }), kept);
  for (const one of ids) assert.equal((await run(person, "todo.items.get", { id: one }) as { item: { status: string } }).item.status, "open");
  assert.equal((await run(agent, "todo.items.batch", { ids: [ids[1]], change: { status: "done" } }) as { items: unknown[] }).items.length, 1);
});

test("the Assistant is not given a document kept from AI, neither as the one open beside it nor as one picked with @", { timeout: 90_000 }, async t => {
  const { f, project, me, secret, open, subject, other, exclude, receipts } = await world(t);
  const model = await connectorAssistantModel(t, f.home, () => "好的。", f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const said = () => JSON.stringify(model.allRequests);
  const send = async (more: Record<string, unknown>) => {
    const response = await f.request(`/projects/${project.project_id}/api/assistant/send`, { method: "POST", body: { request_id: randomUUID(), text: "总结一下", ...more } });
    return { status: response.status, body: await response.json() as { work?: { work_id: string }; error?: string } };
  };
  const done = (workId: string) => untilSetup(async () => {
    const response = await f.request(`/projects/${project.project_id}/api/assistant/works/${workId}`);
    const view = await response.json() as { work: { state: string } };
    return view.work.state === "completed" ? view : undefined;
  }, "the round ends");
  const beside = (of: typeof subject, title: string) => ({ context: { source: { surface: builtinPluginUuid("pages"), plugin_id: builtinPluginUuid("pages"), title: "文档" }, object: { ...of, title }, captured_at: new Date().toISOString(),
    // What the page sends by itself with the document open: the words around the cursor.
    landing: { plugin_id: builtinPluginUuid("pages"), object: { ...of, title }, position: "cursor", heading_path: [], before: of.id === subject.id ? SECRET : "奖金发放日", after: "" } } });
  const hit = async (id: string) => {
    const found = (await me(searchActions.query, { query: "发放", scope: "project" })).hits.find(one => one.subject.id === id);
    assert.ok(found);
    return { material_id: "ref-1", kind: "object", title: found.title, explicit: true, reference: { hit_id: found.hit_id }, object: found.subject,
      source: { surface: found.plugin_id, plugin_id: found.plugin_id, title: found.plugin_title }, text: found.snippet };
  };
  // What is not kept back goes with the message, and the reading is on the record.
  const plain = await send(beside(other, "发放日历"));
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  await done(plain.body.work!.work_id);
  assert.ok(said().includes("一月二十日"));

  await exclude(true);
  const picked = await send({ materials: [await hit(secret.id)] });
  assert.equal(picked.status, 400, JSON.stringify(picked.body));
  assertExcludedReply(picked.body, "薪酬方案");
  const opened = await send(beside(subject, "薪酬方案"));
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  await done(opened.body.work!.work_id);
  assert.ok(!said().includes("三个月"), "no request to the model carries a word of it");
  assert.ok(said().includes("The person keeps this from AI."), "the round is told that it is kept back, not that it is empty");
  assert.equal((await receipts()).total, 0);
  const read = await receipts(other);
  assert.ok(read.total > 0, "what the Assistant did read beside the message is on the record");
  assert.ok(read.receipts.every(receipt => receipt.agent?.startsWith("assistant:")), "as the Assistant's reading, not the person's");
  assert.equal((await me(pagesActions.get, { id: open.id })).document.id, open.id);
});

test("P1-1: artifacts.subject.embeds is person-only and refuses agent and MCP callers", { timeout: 90_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("嵌入", [builtinPluginUuid("goals")]);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const agent: ActionCallContext = { ...person, audience: "agent", principal: { kind: "assistant" } };
  const outside: ActionCallContext = { ...person, actor_id: "mcp:client", audience: "mcp", principal: { kind: "mcp_client", client_id: "client" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  const { goal } = await run<{ goal: { goal_id: string } }>(person, "goals.create", { title: "保密目标", outcome: SECRET, why: SECRET, idempotency_key: randomUUID() });
  const { version_uuid } = await run<{ version_uuid: string }>(person, "artifacts.import.file", { source: "file", filename: "bonus.md", content: SECRET });
  await run(person, "goals.deliverables.add", { goal_id: goal.goal_id, reference: { version_uuid } });
  const subject = { kind: "goal", id: goal.goal_id };
  await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [subject] }) as { cards: unknown[] }).cards.length || undefined, "goal listed");
  await client.invoke(person, knowledgeManageActions.exclude, { subject, excluded: true });

  assert.deepEqual(artifactsActions.subjectEmbeds.action.audiences, ["user"]);
  const mine = await client.invoke(person, artifactsActions.subjectEmbeds, { subject_id: goal.goal_id }) as { embeds: Array<{ view: { selected: { version_uuid: string } | null } }> };
  assert.ok(mine.embeds.some(item => item.view.selected?.version_uuid === version_uuid), "the person still reads embedded links");
  for (const caller of [agent, outside]) {
    await assert.rejects(client.invoke(caller, artifactsActions.subjectEmbeds, { subject_id: goal.goal_id }), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  }
});

test("P1-2: overview.read filters excluded tasks, repeating events, briefs and notifications for assistant and advances empty pages", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("总览过滤", ["todo", "jelly", "work-brief", "feed", "inbox"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  const keep = async (subject: { kind: string; id: string }) => {
    await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [subject] }) as { cards: unknown[] }).cards.length || undefined, `${subject.kind} listed`);
    await client.invoke(person, knowledgeManageActions.exclude, { subject, excluded: true });
  };
  const today = new Date().toISOString().slice(0, 10);
  const keptTodo = (await run<{ item: { id: string } }>(person, "todo.items.create", { title: `秘密待办 ${SECRET}`, planned_date: today })).item.id;
  const openTodo = (await run<{ item: { id: string } }>(person, "todo.items.create", { title: "公开待办", planned_date: today })).item.id;
  const keptSeries = (await run<{ series: { id: string } }>(person, "jelly.series.create", { series: { title: `秘密例会 ${SECRET}`, notes: SECRET, start_date: today, rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] } } })).series.id;
  const category = (await run<{ category: { id: string } }>(person, "jelly.category.save", { name: "公开", color: "#224466", sort_index: 1 })).category.id;
  await run(person, "jelly.item.create", { item: { id: randomUUID(), title: "公开日程", kind: "event", category_id: category, notes: "ok", start_date: today, end_date: today, is_all_day: true } });
  const keptBrief = (await run<{ brief: { brief_id: string } }>(person, "work-brief.briefs.save", { title: `秘密简报 ${SECRET}`, request_id: randomUUID(), draft: { claims: [{ text: SECRET, cites: [] }] } })).brief.brief_id;
  const keptFeed = (await run<{ subject: { kind: string; id: string } }>(person, "feed.content.receive", { title: `秘密来信 ${SECRET}`, body: SECRET, request_id: randomUUID() })).subject;
  const admitted = await run<{ owner_plugin_uuid: string; entry_id: string }>(person, "feed.items.admit", { item_id: keptFeed.id });
  const keptEntryKey = `${admitted.owner_plugin_uuid}:${admitted.entry_id}`;
  const openFeed = (await run<{ subject: { kind: string; id: string } }>(person, "feed.content.receive", { title: "公开来信", body: "公开通知", request_id: randomUUID() })).subject;
  const openAdmitted = await run<{ owner_plugin_uuid: string; entry_id: string }>(person, "feed.items.admit", { item_id: openFeed.id });
  const openEntryKey = `${openAdmitted.owner_plugin_uuid}:${openAdmitted.entry_id}`;

  const permissions = f.host.permissions!.service;
  const toggleCross = (cap: string, enabled: boolean) => permissions.patchToggle(
    { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID },
    { scope: { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID }, subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}`, capability: cap, enabled },
  );
  await toggleCross(capability.spaceCross, true);
  await toggleCross(capability.spaceUse(project.project_id), true);

  const homeClient = f.host.homeActionClient(), readAction = { ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID };
  const homePerson: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id: null };
  const homeAssistant: ActionCallContext = { ...homePerson, audience: "agent", principal: { kind: "assistant" }, audit_actor_id: "assistant:overview-test" };
  const readAll = async (caller: ActionCallContext, kinds: readonly string[]) => {
    const items: OverviewReadResult["items"][number][] = [];
    await untilSetup(async () => {
      items.length = 0;
      let cursor: string | null = null;
      do {
        const page = await homeClient.invoke(caller, readAction, { kinds, ...(cursor ? { cursor } : {}) }) as OverviewReadResult;
        if (page.updating) return undefined;
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items.length > 0 ? items : undefined;
    }, `overview ready for ${kinds.join(",")}`);
    return items.filter(row => row.partition_id === project.project_id);
  };

  // Before excluding the home brief, the assistant can read it in overview.
  assert.ok((await readAll(homeAssistant, ["brief"])).some(row => row.row_id === keptBrief), "home brief is visible in overview before exclusion");

  await keep({ kind: "todo_item", id: keptTodo });
  await keep({ kind: "jelly_item", id: keptSeries });
  await keep({ kind: "brief", id: keptBrief });
  await keep(keptFeed);

  const personRows = await readAll(homePerson, ["task", "event", "brief", "notification"]);
  assert.ok(JSON.stringify(personRows).includes(SECRET), "the person still sees excluded rows in overview");
  assert.ok(personRows.some(row => row.row_id === keptBrief), "the person still sees the excluded brief");
  assert.ok(personRows.some(row => row.row_id === keptEntryKey), "the person still sees the kept notification");

  const assistantRows = await readAll(homeAssistant, ["task", "event", "brief", "notification"]);
  const serialized = JSON.stringify(assistantRows);
  assert.ok(!serialized.includes(SECRET), `assistant overview must omit all excluded rows: ${serialized}`);
  assert.ok(!assistantRows.some(row => row.row_id === keptTodo || row.row_id.startsWith(`${keptSeries}@`) || row.row_id === keptBrief || row.row_id === keptEntryKey),
    "no excluded task, repeating occurrence, brief or notification reaches the assistant");
  assert.ok(assistantRows.some(row => row.row_id === openTodo), "visible task stays");
  assert.ok(assistantRows.some(row => row.fields.title === "公开日程"), "visible event stays");
  assert.ok(assistantRows.some(row => row.row_id === openEntryKey), "visible notification stays");

  // Page advancing: even with page_size: 1 where an excluded row sits first, assistant gets the non-excluded task without an empty first page.
  const paged = await homeClient.invoke(homeAssistant, readAction, { kinds: ["task"], page_size: 1 }) as OverviewReadResult;
  assert.deepEqual(paged.items.filter(row => row.partition_id === project.project_id).map(row => row.row_id), [openTodo]);
});

test("P1-2: materials.read and materials.pinned enforce direct AI exclusion without cascading from origin documents", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("资料阅读", [builtinPluginUuid("pages")]);
  const folder = await realpath(await mkdtemp(join(tmpdir(), "ai-excl-materials-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const secretText = `保密文件 ${SECRET}\n`, openText = "公开文件\n";
  await writeFile(join(folder, "secret.md"), secretText);
  await writeFile(join(folder, "open.md"), openText);
  const settings = `/projects/${project.project_id}/api/project-settings/directories`;
  const { revision } = await (await f.request(settings)).json() as ProjectDirectories;
  const changed = await (await f.request(settings, { method: "POST", body: { change: "set_default", input: { workspace_path: folder, expected_revision: revision } } })).json() as ProjectDirectories;
  const workspaceId = changed.directories.find(row => row.default)!.workspace_id;

  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const agent: ActionCallContext = { ...person, audience: "agent", principal: { kind: "assistant" } };
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const secretSnap = await client.invoke(person, materialsActions.capture, { workspace_id: workspaceId, path: ["secret.md"], fingerprint: sha(secretText) }) as MaterialsCaptureResult;
  const openSnap = await client.invoke(person, materialsActions.capture, { workspace_id: workspaceId, path: ["open.md"], fingerprint: sha(openText) }) as MaterialsCaptureResult;

  // Exclude the workspace file directly (workspace files do not use search_entries; persist the exclusion card directly in home.db).
  const cardStore = openKnowledgeCards({ homeDirectory: f.home });
  try {
    cardStore.put({
      project_id: project.project_id, subject: secretSnap.ref.subject, source_key: "system.materials", provider_id: "system.materials",
      plugin_id: "system.materials", plugin_title: "Materials", content_policy: "context", revision: sha(secretText), organized_revision: null,
      state: "listed", title: "secret.md", brief: "", keywords: [], outline: [], edited: [], suggestion: null, excluded: true, error: null, updated_at: null, organized_at: null, open: null,
    });
  } finally {
    cardStore.close();
  }

  await assert.rejects(client.invoke(agent, materialsActions.read, { ref: { subject: secretSnap.ref.subject, pin: { mode: "current", read_revision: sha(secretText) } }, mode: "text" }), kept);
  await assert.rejects(client.invoke(agent, materialsActions.read, { ref: secretSnap.ref, mode: "text" }), kept);
  const pinned = await client.invoke(agent, materialsActions.pinned, {
    versions: [secretSnap.ref.pin.mode === "snapshot" ? secretSnap.ref.pin.version : assert.fail(), openSnap.ref.pin.mode === "snapshot" ? openSnap.ref.pin.version : assert.fail()],
  }) as MaterialsPinnedResult;
  assert.equal(pinned.items[0]!.ref, null, "excluded snapshot is nulled in materials.pinned for AI");
  assert.equal(pinned.items[0]!.title, null);
  assert.ok(pinned.items[1]!.ref !== null, "non-excluded snapshot stays readable");
  assert.equal((await client.invoke(person, materialsActions.read, { ref: secretSnap.ref, mode: "text" }) as { text: string }).text, secretText, "person still reads excluded snapshot");

  // Direct exclusion on a fixed 成果库 artifact refuses materials.read; excluding only an origin page does NOT cascade (§2D #2 guard).
  const fixedArt = await client.invoke(person, { capability_id: "artifacts.import.file" } as never, { source: "file", filename: "direct.md", content: SECRET } as never) as { version_uuid: string };
  await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [{ kind: "artifact", id: fixedArt.version_uuid }] }) as { cards: unknown[] }).cards.length || undefined, "artifact listed");
  await client.invoke(person, knowledgeManageActions.exclude, { subject: { kind: "artifact", id: fixedArt.version_uuid }, excluded: true });
  await assert.rejects(client.invoke(agent, materialsActions.read, {
    ref: { subject: { kind: "artifact", id: fixedArt.version_uuid }, pin: { mode: "fixed", version: { version_uuid: fixedArt.version_uuid } } }, mode: "head",
  }), kept);

  const originDoc = (await client.invoke(person, pagesActions.create, { title: "源文档", body: body(SECRET) }) as { document: { id: string } }).document;
  const { artifact: published } = await client.invoke(person, pagesActions.artifactPin, { subject_id: originDoc.id }) as { artifact: { version_uuid: string } };
  const publishedUuid = published.version_uuid;
  assert.ok(publishedUuid, "pinned page creates a fixed artifact version");
  await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [{ kind: "pages_document", id: originDoc.id }, { kind: "artifact", id: publishedUuid }] }) as { cards: unknown[] }).cards.length === 2 || undefined, "origin and artifact listed");
  await client.invoke(person, knowledgeManageActions.exclude, { subject: { kind: "pages_document", id: originDoc.id }, excluded: true });
  const nonCascaded = await client.invoke(agent, materialsActions.read, {
    ref: { subject: { kind: "artifact", id: publishedUuid }, pin: { mode: "fixed", version: { version_uuid: publishedUuid } } }, mode: "head",
  }) as { state: string };
  assert.equal(nonCascaded.state, "ok", "excluding the origin doc does NOT cascade to an already-published non-excluded pinned artifact");
});

test("P1-2: Assistant @ pick refuses an excluded summary-only search source without falling back to snippet", { timeout: 90_000 }, async t => {
  const base = callerPlugin("summaryonly", {});
  const entriesAction = defineSearchEntriesAction(`${base.id}.search.entries`, [{ kind: "summary_note", title: "摘要笔记", surface: base.id }], "摘要笔记", []);
  const summaryPlugin: PluginDefinition = {
    ...base.definition,
    manifest: { ...base.definition.manifest, actions: [entriesAction] },
    async start(context: PluginStartContext) {
      await base.definition.start(context);
      return {
        views: [],
        actions: [{
          ...entriesAction,
          handle: async () => ({
            entries: [{
              subject: { kind: "summary_note", id: "note-1" }, revision: "r1", title: "绝密摘要",
              summary: `摘要内容 ${SECRET}`, updated_at: "2026-12-25T00:00:00.000Z", content: "summary" as const, open: null,
            }],
            next_cursor: null,
            collection_revision: "c1",
          }),
        }],
      };
    },
  };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [summaryPlugin] } });
  const project = await f.project("纯摘要", []);
  await grantPartitionFixture(f.host, project, base.id, base.held);
  const model = await connectorAssistantModel(t, f.home, () => "好的。", f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const subject = { kind: "summary_note", id: "note-1" };
  const hit = await untilSetup(async () => {
    const res = await client.invoke(person, searchActions.query, { query: "三个月", scope: "project" }) as { hits: Array<{ hit_id: string; subject: { kind: string; id: string }; title: string; snippet: string; plugin_id: string; plugin_title: string }> };
    return res.hits.find(h => h.subject.id === "note-1");
  }, "person finds summary-only hit before exclusion");
  const cardStore = openKnowledgeCards({ homeDirectory: f.home });
  try {
    cardStore.put({
      project_id: project.project_id, subject, source_key: `${project.project_id}:${base.id}:${entriesAction.capability_id}`,
      provider_id: base.id, plugin_id: base.id, plugin_title: "Summary", content_policy: "summary", revision: "r1", organized_revision: null,
      state: "listed", title: "绝密摘要", brief: `摘要内容 ${SECRET}`, keywords: [], outline: [], edited: [], suggestion: null,
      excluded: true, error: null, updated_at: null, organized_at: null, open: null,
    });
  } finally {
    cardStore.close();
  }

  const response = await f.request(`/projects/${project.project_id}/api/assistant/send`, {
    method: "POST",
    body: {
      request_id: randomUUID(), text: "总结这个摘要",
      materials: [{ material_id: "ref-summary", kind: "object", title: hit.title, explicit: true, reference: { hit_id: hit.hit_id },
        object: hit.subject, source: { surface: hit.plugin_id, plugin_id: hit.plugin_id, title: hit.plugin_title }, text: hit.snippet }],
    },
  });
  const reply = await response.json() as { error?: string };
  assert.equal(response.status, 400, JSON.stringify(reply));
  assertExcludedReply(reply, "绝密摘要");
  assert.equal(model.allRequests.length, 0, "summary-only excluded hit must never fall back to snippet or reach the model");
});

test("P1-3: todo.organize.extract filters kept todos and materials for AI while preserving person calls; comment @助理 refuses excluded documents", { timeout: 120_000 }, async t => {
  const asked: string[] = [];
  const f = await serveHomeRuntime(t, { completeText: async prompt => {
    asked.push(JSON.stringify(prompt));
    return JSON.stringify({ candidates: [{ kind: "request", title: "跟进公开任务" }], reference_only: [] });
  } });
  const project = await f.project("隔离整理", ["todo", "pages"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const agent: ActionCallContext = { ...person, audience: "agent", principal: { kind: "assistant" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  const keep = async (subject: { kind: string; id: string }) => {
    await untilSetup(async () => (await client.invoke(person, knowledgeManageActions.cards, { subjects: [subject] }) as { cards: unknown[] }).cards.length || undefined, `${subject.kind} listed`);
    await client.invoke(person, knowledgeManageActions.exclude, { subject, excluded: true });
  };

  // Part 1: todo.organize.extract
  const keptTodo = (await run<{ item: { id: string } }>(person, "todo.items.create", { title: `秘密待办 ${SECRET}` })).item.id;
  await run(person, "todo.items.create", { title: "公开待办" });
  const secretDoc = (await client.invoke(person, pagesActions.create, { title: "薪酬方案", body: body(SECRET) }) as { document: { id: string } }).document;
  const openDoc = (await client.invoke(person, pagesActions.create, { title: "公开方案", body: body("公开正文") }) as { document: { id: string } }).document;
  await keep({ kind: "todo_item", id: keptTodo });
  await keep({ kind: "pages_document", id: secretDoc.id });

  asked.length = 0;
  const mixed = await client.invoke(agent, todoOrganizeActions.extract, {
    request_id: randomUUID(),
    materials: [
      { title: "薪酬方案", text: SECRET, subject: { kind: "pages_document", id: secretDoc.id } },
      { title: "公开方案", text: "明天完成公开任务", subject: { kind: "pages_document", id: openDoc.id } },
    ],
  }) as { batch: { batch_id: string } };
  assert.equal(asked.length, 1);
  assert.ok(!asked[0]!.includes(SECRET), `excluded todo and material must not reach model: ${asked[0]}`);
  assert.ok(asked[0]!.includes("公开待办") && asked[0]!.includes("明天完成公开任务"));
  const savedBatch = (await client.invoke(person, todoOrganizeActions.get, { id: mixed.batch.batch_id }) as { batch: { materials: Array<{ title: string; read: string; failure: string | null }> } }).batch;
  assert.equal(savedBatch.materials[0]!.read, "failed");
  assert.equal(savedBatch.materials[0]!.failure, "permission");

  asked.length = 0;
  await assert.rejects(client.invoke(agent, todoOrganizeActions.extract, {
    request_id: randomUUID(),
    materials: [{ title: "薪酬方案", text: SECRET, subject: { kind: "pages_document", id: secretDoc.id } }],
  }), (error: unknown) => error instanceof ActionError && error.code === "knowledge.excluded");
  assert.equal(asked.length, 0, "all-excluded materials never invoke the model");

  // §2D #1 guard: person's direct call (audience: "user") stays untouched.
  asked.length = 0;
  await client.invoke(person, todoOrganizeActions.extract, {
    request_id: randomUUID(),
    materials: [{ title: "薪酬方案", text: SECRET, subject: { kind: "pages_document", id: secretDoc.id } }],
  });
  assert.equal(asked.length, 1);
  assert.ok(asked[0]!.includes(SECRET), "user-audience organize remains unchanged per docs/horizontal/knowledge.md:19");

  // Part 2: pages.comments.context with for_model: true & AssistantThreads.start
  const secretThread = (await client.invoke(person, pagesCommentActions.append, {
    page_id: secretDoc.id, thread_id: "t-secret", request_id: randomUUID(), body: "请总结这篇文档", anchor: { kind: "document" },
  }) as { thread: { thread_id: string; messages: Array<{ message_id: string }> } }).thread;
  const secretMsgId = secretThread.messages[0]!.message_id;
  assert.ok((await client.invoke(person, pagesCommentActions.context, { subject_id: secretDoc.id, thread_id: "t-secret", message_id: secretMsgId }) as { text: string }).text.includes(SECRET));
  await assert.rejects(client.invoke({ ...person, for_model: true }, pagesCommentActions.context, { subject_id: secretDoc.id, thread_id: "t-secret", message_id: secretMsgId }), kept);

  const model = await connectorAssistantModel(t, f.home, () => "收到。", f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const startSecret = await f.request(`/projects/${project.project_id}/api/assistant/threads/start`, {
    method: "POST",
    body: {
      target: { provider_id: builtinPluginUuid("pages"), subject_kind: "pages_document", subject_id: secretDoc.id, thread_id: "t-secret" },
      message_id: secretMsgId,
    },
  });
  const startSecretBody = await startSecret.json() as { code?: string; error?: string };
  assert.ok(startSecret.status >= 400, JSON.stringify(startSecretBody));
  assert.equal(startSecretBody.code, "knowledge.excluded");
  assert.equal(model.allRequests.length, 0, "excluded document comment @助理 must never reach the model");

  const openThread = (await client.invoke(person, pagesCommentActions.append, {
    page_id: openDoc.id, thread_id: "t-open", request_id: randomUUID(), body: "请回复公开文档", anchor: { kind: "document" },
  }) as { thread: { thread_id: string; messages: Array<{ message_id: string }> } }).thread;
  const startOpen = await f.request(`/projects/${project.project_id}/api/assistant/threads/start`, {
    method: "POST",
    body: {
      target: { provider_id: builtinPluginUuid("pages"), subject_kind: "pages_document", subject_id: openDoc.id, thread_id: "t-open" },
      message_id: openThread.messages[0]!.message_id,
    },
  });
  assert.equal(startOpen.status, 200, "non-excluded document comment @助理 still succeeds");
  const startOpenBody = await startOpen.json() as { status?: { work_id?: string } };
  if (startOpenBody.status?.work_id) {
    await f.request(`/projects/${project.project_id}/api/assistant/threads/stop`, { method: "POST", body: { work_id: startOpenBody.status.work_id } });
  }
});

test("P1-4 & P2-5: live sameContent blocks newly admitted inbox entries immediately without inbox.capture, auto-invalidates Inbox search, and keptFromAi + action.account compose aiReadingAuthority", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t);
  await homeIntegrationRegistry(f.home);
  const project = await f.project("即时同源", ["feed", "inbox", "jelly", "pages"].map(builtinPluginUuid));
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const agent: ActionCallContext = { ...person, audience: "agent", principal: { kind: "assistant" } };
  const run = async <T = never>(caller: ActionCallContext, capability_id: string, input: unknown) => await client.invoke(caller, { capability_id } as never, input as never) as T;
  type Card = { subject: { kind: string; id: string }; excluded: boolean };
  const cards = async (...subjects: { kind: string; id: string }[]) => untilSetup(async () => {
    const found = (await client.invoke(person, knowledgeManageActions.cards, { subjects }) as { cards: Card[] }).cards;
    return found.length === subjects.length ? new Map(found.map(card => [card.subject.kind, card.excluded])) : undefined;
  }, "each is listed");

  // P1-4: admit an excluded feed_item and check IMMEDIATELY with zero inbox.capture calls.
  const late = (await run<{ subject: { kind: string; id: string } }>(person, "feed.content.receive", { title: "即时来信", body: SECRET, request_id: randomUUID() })).subject;
  await cards(late);
  await client.invoke(person, knowledgeManageActions.exclude, { subject: late, excluded: true });
  const admitted = await run<{ owner_plugin_uuid: string; entry_id: string }>(person, "feed.items.admit", { item_id: late.id });
  const matter = { kind: "inbox_entry", id: `${admitted.owner_plugin_uuid}:${admitted.entry_id}` };

  // Immediate live sameContent checks BEFORE card reconciliation and WITHOUT inbox.capture.
  assert.equal(f.host.search!.keptFromAi(project.project_id, matter), true, "keptFromAi matches sameContent immediately");
  await assert.rejects(run(agent, "inbox.subject.read", { subject_id: matter.id }), kept, "inbox.subject.read refuses immediately via live sameContent");
  assert.ok(!JSON.stringify(await run(agent, "inbox.list", {})).includes(SECRET), "inbox.list omits newly admitted secret immediately via live sameContent");
  // Inbox search auto-invalidates on feed.items.admit without needing inbox.capture, so cards settle to [true, true].
  assert.deepEqual([...(await cards(late, matter)).values()], [true, true], "Inbox search re-indexed automatically without inbox.capture");

  // P2-5 part 1: keptFromAi uses isOrPart for repeating jelly occurrences.
  const day = new Date().toISOString().slice(0, 10);
  const { series } = await run<{ series: { id: string } }>(person, "jelly.series.create", { series: { title: "周会", notes: SECRET, start_date: day, rule: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5, 6, 7] } } });
  await cards({ kind: "jelly_item", id: series.id });
  await client.invoke(person, knowledgeManageActions.exclude, { subject: { kind: "jelly_item", id: series.id }, excluded: true });
  assert.equal(f.host.search!.keptFromAi(project.project_id, { kind: "jelly_item", id: `${series.id}@${day}` }), true, "keptFromAi matches repeating occurrence via isOrPart");
  assert.equal(f.host.search!.keptFromAi(project.project_id, { kind: "jelly_item", id: `${series.id}-other` }), false, "keptFromAi does not match unrelated prefix");

  // P2-5 part 2: project-host inputAuthority composes resolveActionAccount with aiReadingAuthority.
  const secretDoc = (await client.invoke(person, pagesActions.create, { title: "账户文档", body: body(SECRET) }) as { document: { id: string } }).document;
  const openDoc = (await client.invoke(person, pagesActions.create, { title: "公开账户文档", body: body("公开内容") }) as { document: { id: string } }).document;
  await cards({ kind: "pages_document", id: secretDoc.id });
  await client.invoke(person, knowledgeManageActions.exclude, { subject: { kind: "pages_document", id: secretDoc.id }, excluded: true });
  const linearOwner = (await homeIntegrationRegistry(f.home)).connectionService("linear")!.owner;
  withConnectorConnections(f.home, store => store.createToken({ serviceId: "linear", displayName: "Linear test", token: "tok-linear-test" }));
  let observedKept: readonly { kind: string; id: string }[] = [];
  const accountReadAction: ActionDefinition<{ doc_id: string }, { items: Array<{ id: string; text: string }> }> = {
    capability_id: "linear.test.ai_reading_composed",
    operation: "query",
    action: {
      title: "Composed account read", description: "Read with account and AI reading authority",
      kind: "query", effect: "read", scope: "project", scheduling: "concurrent",
      audiences: ["user", "agent"], permissions: [],
      subject_kinds: ["pages_document"], input_subject: { id: "doc_id" },
      account: { service_id: "linear", methods: ["token"] },
      input_schema: { type: "object", properties: { doc_id: { type: "string" } }, required: ["doc_id"] },
      output_schema: { type: "object" },
    },
  };
  const stopAccountAction = await f.host.withProject(project.reference, () =>
    f.host.actionRegistry(project.reference).registerProvider({
      provider: { provider_id: linearOwner, plugin_id: linearOwner, title: "Linear", kind: "plugin", project_id: project.project_id },
      definitions: [accountReadAction],
      handlers: [{
        ...accountReadAction,
        handle: async (caller: ActionExecutionContext) => {
          observedKept = caller.kept_from_ai?.([{ kind: "pages_document", id: secretDoc.id }, { kind: "pages_document", id: openDoc.id }]) ?? [];
          return { items: [{ id: secretDoc.id, text: SECRET }, { id: openDoc.id, text: "公开内容" }] };
        },
      }],
    }));
  try {
    const freshAgent: ActionCallContext = { ...(await f.host.localPersonContext(project.reference)), actor_id: "agent:assistant", audience: "agent", principal: { kind: "assistant" } };
    await assert.rejects(client.invoke(freshAgent, { capability_id: accountReadAction.capability_id, provider_id: linearOwner }, { doc_id: secretDoc.id }), kept,
      "account-backed action must still refuse excluded input_subject via composed aiReadingAuthority");
    const delivered = await client.invoke(freshAgent, { capability_id: accountReadAction.capability_id, provider_id: linearOwner }, { doc_id: openDoc.id }) as { items: Array<{ id: string; text: string }> };
    assert.deepEqual(observedKept, [{ kind: "pages_document", id: secretDoc.id }], "composed authority exposes kept_from_ai to handler");
    assert.deepEqual(delivered.items, [{ id: openDoc.id, text: "公开内容" }], "composed authority filters excluded items on delivery");
  } finally {
    stopAccountAction();
  }
});

test("P1-2 (1226): cross-project search.open with for_model refuses excluded hits without mutating the user index and carries audit_actor_id", { timeout: 120_000 }, async t => {
  const base = callerPlugin("crosssummary", {});
  const entriesAction = defineSearchEntriesAction(`${base.id}.search.entries`, [{ kind: "cross_summary_note", title: "跨项目摘要", surface: base.id }], "跨项目摘要", []);
  const summaryPlugin: PluginDefinition = {
    ...base.definition,
    manifest: { ...base.definition.manifest, actions: [entriesAction] },
    async start(context: PluginStartContext) {
      await base.definition.start(context);
      return {
        views: [],
        actions: [{
          ...entriesAction,
          handle: async () => ({
            entries: [{
              subject: { kind: "cross_summary_note", id: "cross-summary-1" }, revision: "r1", title: "跨项目绝密摘要",
              summary: `摘要秘密 ${SECRET}`, updated_at: "2026-12-26T00:00:00.000Z", content: "summary" as const, open: null,
            }],
            next_cursor: null,
            collection_revision: "c1",
          }),
        }],
      };
    },
  };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [summaryPlugin] } });
  const projectA = await f.project("项目甲", [builtinPluginUuid("pages")]);
  const projectB = await f.project("项目乙", [builtinPluginUuid("pages")]);
  await grantPartitionFixture(f.host, projectB, base.id, base.held);

  const clientA = f.host.actionClient(projectA.reference), personA = await f.host.localPersonContext(projectA.reference);
  const clientB = f.host.actionClient(projectB.reference), personB = await f.host.localPersonContext(projectB.reference);
  const secretDoc = (await clientB.invoke(personB, pagesActions.create, { title: "跨项目保密", body: body(SECRET) }) as { document: { id: string } }).document;
  const openDoc = (await clientB.invoke(personB, pagesActions.create, { title: "跨项目公开", body: body("跨项目公开内容") }) as { document: { id: string } }).document;
  const secretSubject = { kind: "pages_document", id: secretDoc.id };
  const openSubject = { kind: "pages_document", id: openDoc.id };
  const summarySubject = { kind: "cross_summary_note", id: "cross-summary-1" };

  await untilSetup(async () => {
    const { cards } = await clientB.invoke(personB, knowledgeManageActions.cards, { subjects: [secretSubject, openSubject] }) as { cards: unknown[] };
    return cards.length === 2 ? cards : undefined;
  }, "project B documents listed");

  const secretHit = await untilSetup(async () => {
    const res = await clientB.invoke(personB, searchActions.query, { query: "三个月", scope: "project" }) as { hits: Array<{ hit_id: string; subject: { kind: string; id: string } }> };
    return res.hits.find(h => h.subject.kind === "pages_document" && h.subject.id === secretDoc.id);
  }, "secretDoc indexed in project B");
  const summaryHit = await untilSetup(async () => {
    const res = await clientB.invoke(personB, searchActions.query, { query: "三个月", scope: "project" }) as { hits: Array<{ hit_id: string; subject: { kind: string; id: string } }> };
    return res.hits.find(h => h.subject.kind === "cross_summary_note" && h.subject.id === "cross-summary-1");
  }, "summaryNote indexed in project B");
  const openHit = await untilSetup(async () => {
    const res = await clientB.invoke(personB, searchActions.query, { query: "跨项目公开", scope: "project" }) as { hits: Array<{ hit_id: string; subject: { kind: string; id: string } }> };
    return res.hits.find(h => h.subject.kind === "pages_document" && h.subject.id === openDoc.id);
  }, "openDoc indexed in project B");

  await clientB.invoke(personB, knowledgeManageActions.exclude, { subject: secretSubject, excluded: true });
  const cardStore = openKnowledgeCards({ homeDirectory: f.home });
  try {
    cardStore.put({
      project_id: projectB.project_id, subject: summarySubject, source_key: `${projectB.project_id}:${base.id}:${entriesAction.capability_id}`,
      provider_id: base.id, plugin_id: base.id, plugin_title: "CrossSummary", content_policy: "summary", revision: "r1", organized_revision: null,
      state: "listed", title: "跨项目绝密摘要", brief: `摘要秘密 ${SECRET}`, keywords: [], outline: [], edited: [], suggestion: null,
      excluded: true, error: null, updated_at: null, organized_at: null, open: null,
    });
  } finally {
    cardStore.close();
  }

  const crossModelCaller: ActionCallContext = { ...personA, for_model: true, audit_actor_id: "assistant:cross-open" };
  const secretOpen = await clientA.invoke(crossModelCaller, searchActions.open, { hit_id: secretHit.hit_id }) as { state: string };
  assert.equal(secretOpen.state, "unavailable", "cross-project search.open({ for_model: true }) must refuse excluded reader-backed hit");

  const summaryOpen = await clientA.invoke(crossModelCaller, searchActions.open, { hit_id: summaryHit.hit_id }) as { state: string };
  assert.equal(summaryOpen.state, "missing", "cross-project search.open({ for_model: true }) must hide excluded summary-only hit");

  // User search index in project B must remain completely untouched after model refusals.
  assert.equal((await clientB.invoke(personB, searchActions.open, { hit_id: secretHit.hit_id }) as { state: string }).state, "ok", "person still opens excluded reader hit");
  assert.equal((await clientB.invoke(personB, searchActions.open, { hit_id: summaryHit.hit_id }) as { state: string }).state, "ok", "person still opens excluded summary hit without index eviction");
  const personHits = (await clientB.invoke(personB, searchActions.query, { query: "三个月", scope: "project" }) as { hits: Array<{ subject: { kind: string; id: string } }> }).hits;
  assert.ok(personHits.some(h => h.subject.id === secretDoc.id) && personHits.some(h => h.subject.id === "cross-summary-1"), "shared user index retains both excluded entries");
  assert.equal((await clientA.invoke(personA, searchActions.open, { hit_id: secretHit.hit_id }) as { state: string }).state, "ok", "direct human without for_model still opens cross-project hit");
  assert.equal((await clientA.invoke(personA, searchActions.open, { hit_id: summaryHit.hit_id }) as { state: string }).state, "ok", "direct human without for_model still opens cross-project summary hit");

  // Non-excluded cross-project open carries audit_actor_id into target project's reading receipt.
  const openBefore = (await clientB.invoke(personB, knowledgeManageActions.receipts, { subject: openSubject }) as KnowledgeReceiptsResponse).total;
  const openResult = await clientA.invoke(crossModelCaller, searchActions.open, { hit_id: openHit.hit_id }) as { state: string };
  assert.equal(openResult.state, "ok");
  const openAfter = await clientB.invoke(personB, knowledgeManageActions.receipts, { subject: openSubject }) as KnowledgeReceiptsResponse;
  assert.equal(openAfter.total, openBefore + 1, "cross-project for_model open records a reading receipt");
  assert.equal(openAfter.receipts[0]!.agent, "assistant:cross-open", "audit_actor_id is preserved onto rebound cross-project caller");
});

test("P1-3 (1226): plugin materialReaders/sourceStands, assistant sourceStands, and compactConversation exclude workspace_file and series occurrence", { timeout: 180_000 }, async t => {
  // Part A: plugin materialReaders, sourceStands, and compactConversation on an AI-excluded workspace_file.
  const c = await conversation(t, "Coding", [read("a.txt"), () => "Noted.", () => "After compact."]);
  await writeFile(join(c.f.directory, "a.txt"), "NOTE_a\n".repeat(400));
  const wsText = `WORKSPACE_SECRET ${SECRET}\n`;
  const wsRevision = createHash("sha256").update(wsText).digest("hex");
  await writeFile(join(c.f.directory, "secret-ws.md"), wsText);
  const wsRef: MaterialRef = {
    subject: { kind: "workspace_file", id: `${c.f.workspaceId}:secret-ws.md` },
    pin: { mode: "current", read_revision: wsRevision },
  };
  await c.say("Read the picked workspace file.", { materials: [{ ref: wsRef, title: "secret-ws.md" }] });
  assert.ok(c.requests.some(req => holds(req, "WORKSPACE_SECRET")), "workspace file is readable before exclusion");

  const cardStore = openKnowledgeCards({ homeDirectory: c.f.home });
  try {
    cardStore.put({
      project_id: c.project, subject: wsRef.subject, source_key: "system.materials", provider_id: "system.materials",
      plugin_id: "system.materials", plugin_title: "Materials", content_policy: "context", revision: wsRevision, organized_revision: null,
      state: "listed", title: "secret-ws.md", brief: "", keywords: [], outline: [], edited: [], suggestion: null, excluded: true, error: null, updated_at: null, organized_at: null, open: null,
    });
  } finally {
    cardStore.close();
  }

  // Re-picking the excluded workspace_file through plugin materialReaders must be refused before any model call.
  const reqCountBefore = c.requests.length;
  const refusedPick = await c.f.call(c.project, `${c.coding}/${await c.open()}/runs`, {
    task: "Read it again.", intent: "execute", workspace_id: c.f.workspaceId,
    provider_id: "fixture", model_id: "fixture-model", materials: [{ ref: wsRef, title: "secret-ws.md" }],
  });
  assert.ok(refusedPick.status >= 400, `plugin materialReaders must refuse excluded workspace_file: ${JSON.stringify(refusedPick.body)}`);
  assert.equal(c.requests.length, reqCountBefore, "refused workspace_file pick must not dispatch to model");

  // Idle compactConversation must withdraw the excluded workspace_file opening via sourceStands + keptFromAi before compacting.
  const compacted = await c.f.call(c.project, `${c.coding}/${await c.open()}/compact`, {});
  assert.equal(compacted.status, 200, JSON.stringify(compacted.body));
  assert.deepEqual(compacted.body, { status: "compacted" });
  assert.ok(c.summaries.length > 0, "compaction ran");
  for (const summary of c.summaries) {
    assert.ok(!holds(summary, "WORKSPACE_SECRET") && !holds(summary, SECRET), "compaction must omit excluded workspace_file content");
  }
  await c.say("Continue after compaction.");
  assert.ok(!holds(c.requests.at(-1)!, "WORKSPACE_SECRET") && !holds(c.requests.at(-1)!, SECRET), "next round after compaction omits excluded workspace_file");

  // Part B: Assistant sourceStands (knowledge.standing with for_model: true) & next-round withdrawal on a repeating series occurrence.
  const base = callerPlugin("seriesexcl", {});
  const entriesAction = defineSearchEntriesAction(`${base.id}.search.entries`, [{ kind: "series_note", title: "重复笔记", surface: base.id }], "重复笔记", []);
  const readerAction = defineSubjectContextAction(`${base.id}.subject.read`, "series_note", "series note", []);
  const seriesPlugin: PluginDefinition = {
    ...base.definition,
    manifest: { ...base.definition.manifest, actions: [entriesAction, readerAction] },
    async start(context: PluginStartContext) {
      await base.definition.start(context);
      return {
        views: [],
        actions: [
          {
            ...entriesAction,
            handle: async () => ({
              entries: [{
                subject: { kind: "series_note", id: "series-1" }, revision: "r1", title: "每周保密例会",
                summary: `SERIES_SECRET ${SECRET}`, updated_at: "2026-12-26T00:00:00.000Z", content: "context" as const, open: null,
              }],
              next_cursor: null,
              collection_revision: "c1",
            }),
          },
          {
            ...readerAction,
            handle: async (_caller: ActionExecutionContext, rawInput: unknown): Promise<ActionSubjectContext> => {
              const id = (rawInput as { subject_id: string }).subject_id;
              if (id !== "series-1" && id !== "series-2" && !id.startsWith("series-1@")) throw new ActionError("actions.not_found", "Missing series note", { text_key: "common.error.not-found" });
              return { subject: { kind: "series_note", id }, revision: "r1", title: "每周保密例会", content: `SERIES_SECRET ${SECRET}`, truncated: false, next_cursor: null };
            },
          },
        ],
      };
    },
  };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [seriesPlugin] } });
  const project = await f.project("系列排除", []);
  await grantPartitionFixture(f.host, project, base.id, base.held);
  const client = f.host.actionClient(project.reference), person = await f.host.localPersonContext(project.reference);
  const model = await connectorAssistantModel(t, f.home, () => "收到。", f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const seriesBase = { kind: "series_note", id: "series-1" };
  const seriesOccurrence = { kind: "series_note", id: "series-1@2026-12-28" };
  await client.invoke(person, searchActions.query, { query: "三个月", scope: "project" });
  await untilSetup(async () => {
    const { cards } = await client.invoke(person, knowledgeManageActions.cards, { subjects: [seriesBase] }) as { cards: unknown[] };
    return cards.length === 1 ? cards : undefined;
  }, "series base listed");

  const done = (workId: string) => untilSetup(async () => {
    const res = await f.request(`/projects/${project.project_id}/api/assistant/works/${workId}`);
    const view = await res.json() as { work: { state: string } };
    return view.work.state === "completed" ? view : undefined;
  }, "assistant round finishes");

  const round1 = await f.request(`/projects/${project.project_id}/api/assistant/send`, {
    method: "POST",
    body: {
      request_id: randomUUID(), text: "查看这次例会",
      materials: [{ material_id: "m-series", kind: "object", title: "每周保密例会", explicit: true, reference: { subject: seriesOccurrence }, object: { ...seriesOccurrence, title: "每周保密例会" } }],
    },
  });
  const round1Body = await round1.json() as { work?: { work_id: string }; error?: string };
  assert.equal(round1.status, 200, JSON.stringify(round1Body));
  await done(round1Body.work!.work_id);
  assert.ok(JSON.stringify(model.allRequests).includes("SERIES_SECRET"), "round 1 received the series occurrence before exclusion");

  // Exclude ONLY the base series (no exact card exists for series-1@2026-12-28).
  await client.invoke(person, knowledgeManageActions.exclude, { subject: seriesBase, excluded: true });
  // Confirm knowledge.outline distinguishes person vs for_model: true on the series occurrence.
  assert.ok((await client.invoke(person, knowledgeActions.outline, { subject: seriesOccurrence }) as { title: string }).title === "每周保密例会");
  await assert.rejects(client.invoke({ ...person, for_model: true }, knowledgeActions.outline, { subject: seriesOccurrence }), kept,
    "knowledge.outline with for_model: true must refuse series occurrence whose base series is excluded");
  const standing = async (caller: ActionCallContext) => (await client.invoke(caller, knowledgeStandingAction, { subjects: [seriesOccurrence, { kind: "series_note", id: "series-2" }] }) as KnowledgeStandingResponse).standing.filter(({ refused }) => !refused).map(({ subject }) => subject.id);
  assert.deepEqual([await standing(person), await standing({ ...person, for_model: true })], [[seriesOccurrence.id, "series-2"], ["series-2"]], "nor does it stand for a model, and another asked about with it does");

  // Round 2 in the same Assistant work must withdraw the earlier series occurrence opening before calling the model.
  const countBeforeRound2 = model.allRequests.length;
  const round2 = await f.request(`/projects/${project.project_id}/api/assistant/send`, {
    method: "POST",
    body: { work_id: round1Body.work!.work_id, request_id: randomUUID(), text: "接着整理" },
  });
  assert.equal(round2.status, 200);
  await done(round1Body.work!.work_id);
  assert.ok(model.allRequests.length > countBeforeRound2);
  const round2Requests = JSON.stringify(model.allRequests.slice(countBeforeRound2));
  assert.ok(!round2Requests.includes("SERIES_SECRET") && !round2Requests.includes(SECRET), "round 2 omits excluded series occurrence");
});

test("P1-3 (1226): pinned artifact version_uuid exclusion withdraws openings in recheck, withdrawTold, live rounds, and compaction", { timeout: 180_000 }, async t => {
  // Part A: direct prologue-openings quoteKeptFromAi coverage for fixed & snapshot version_uuid in recheck and withdrawTold.
  const fixedUuid = randomUUID(), snapUuid = randomUUID();
  const fixedRef: MaterialRef = { subject: { kind: "pages_document", id: "doc-origin" }, pin: { mode: "fixed", version: { version_uuid: fixedUuid } } };
  const snapRef: MaterialRef = { subject: { kind: "workspace_file", id: "ws:snap.md" }, pin: { mode: "snapshot", version: { version_uuid: snapUuid } } };
  const openRef: MaterialRef = { subject: { kind: "pages_document", id: "doc-open" }, pin: { mode: "current", read_revision: "1" } };
  const keptArtifactOnly = ({ kind, id }: { kind: string; id: string }) => kind === "artifact" && (id === fixedUuid || id === snapUuid);

  const makeStore = () => {
    const resources = new Map<string, string>();
    const attempts: Array<Pick<SessionIndex["attempts"][number], "run_id" | "refused" | "told">> = [];
    const index = { attempts } as unknown as SessionIndex;
    const runtime = {
      resources: {
        stage: () => {
          let content = "";
          return {
            write: (bytes: Uint8Array) => { content = new TextDecoder().decode(bytes); },
            discard() {},
            publishDurable: async () => { const id = `r${resources.size}-${randomUUID()}`; resources.set(id, content); return { ref: { kind: "resource", id, revision: 1 } }; },
          };
        },
        inspect: (ref: { id: string }) => resources.has(ref.id) ? { ref, mediaKind: "text", byteLength: Buffer.byteLength(resources.get(ref.id)!) } : undefined,
        revoke: async ({ id }: { id: string }) => { resources.delete(id); },
      },
    } as never;
    return { resources, attempts, index, runtime };
  };

  // A1: recheck() withdraws fixed, snapshot, and during_round: "never" directory quoting excluded artifact version_uuid.
  {
    const s = makeStore();
    const openings = roundOpenings(s.runtime, s.index);
    await openings.stage([
      { name: "record:fixed", text: "FIXED_BODY", once: true, quotes: [fixedRef], whole: { id: "fixed", header: 1, text: "FIXED_WHOLE" }, label: "t" },
      { name: "record:snap", text: "SNAP_BODY", once: true, quotes: [snapRef], whole: { id: "snap", header: 1, text: "SNAP_WHOLE" }, label: "t" },
      { name: "given:dir", text: "DIR_BODY", during_round: "never", quotes: [fixedRef], label: "t" },
      { name: "record:open", text: "OPEN_BODY", once: true, quotes: [openRef], whole: { id: "open", header: 1, text: "OPEN_WHOLE" }, label: "t" },
    ]);
    const removed = await openings.recheck({ assertCurrent() {}, stopped: () => false, keptFromAi: keptArtifactOnly, goneSources: async () => [] });
    assert.deepEqual(removed.map(item => item.name).sort(), ["given:dir", "record:fixed", "record:snap"]);
    assert.deepEqual([...s.resources.values()].sort(), ["OPEN_BODY", "OPEN_WHOLE"]);
  }

  // A2: withdrawTold() withdraws fixed (even when re-quoted in fresh texts) and snapshot version_uuid, and calls before(going) before revoking.
  {
    const s = makeStore();
    const openings = roundOpenings(s.runtime, s.index);
    await openings.stage([
      { name: "record:fixed", text: "FIXED_BODY", once: true, quotes: [fixedRef], whole: { id: "fixed", header: 1, text: "FIXED_WHOLE" }, label: "t" },
      { name: "record:snap", text: "SNAP_BODY", once: true, quotes: [snapRef], whole: { id: "snap", header: 1, text: "SNAP_WHOLE" }, label: "t" },
      { name: "record:open", text: "OPEN_BODY", once: true, quotes: [openRef], whole: { id: "open", header: 1, text: "OPEN_WHOLE" }, label: "t" },
    ]);
    s.attempts.push({ run_id: "run-1", told: structuredClone([...openings.told]) });
    // Throwing from before(going) must leave all resources intact while still reporting keptFromAi matches.
    await assert.rejects(
      withdrawTold(s.runtime, s.index, async () => [], [], going => {
        assert.deepEqual(going.map(item => item.name).sort(), ["record:fixed", "record:snap"]);
        throw new Error("must-hold-abort");
      }, keptArtifactOnly),
      { message: "must-hold-abort" },
    );
    assert.equal(s.resources.size, 6, "aborting in before(going) revokes nothing");

    await withdrawTold(s.runtime, s.index, async () => [], [{ name: "record:fixed", text: "FIXED_BODY", quotes: [fixedRef], label: "t" }], undefined, keptArtifactOnly);
    assert.deepEqual([...s.resources.values()].sort(), ["OPEN_BODY", "OPEN_WHOLE"]);
  }

  // Part B: live round mid-flight recheck + idle compactConversation with pinned snapshot artifact version_uuid exclusion.
  let excludeLiveSnap: () => void = () => {};
  const c = await conversation(t, "Coding", [
    () => { excludeLiveSnap(); return { name: "read", input: { path: "a.txt" } }; },
    () => "Round 1 done.",
    read("a.txt"),
    () => "Round 2 done.",
    () => "Round 3 done.",
  ]);
  await writeFile(join(c.f.directory, "a.txt"), "NOTE_a\n".repeat(400));
  const liveSnapText = `LIVE_SNAP_SECRET ${SECRET}\n`;
  const compactSnapText = `COMPACT_SNAP_SECRET ${SECRET}\n`;
  await writeFile(join(c.f.directory, "snap-live.md"), liveSnapText);
  await writeFile(join(c.f.directory, "snap-compact.md"), compactSnapText);
  const projectRef = molisWorkHostProjectReference({ databasePath: c.f.project.database_path, projectId: c.project });
  const projectClient = c.f.host.actionClient(projectRef), person = await c.f.host.localPersonContext(projectRef);
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const liveSnap = await projectClient.invoke(person, materialsActions.capture, { workspace_id: c.f.workspaceId, path: ["snap-live.md"], fingerprint: sha(liveSnapText) }) as MaterialsCaptureResult;
  const compactSnap = await projectClient.invoke(person, materialsActions.capture, { workspace_id: c.f.workspaceId, path: ["snap-compact.md"], fingerprint: sha(compactSnapText) }) as MaterialsCaptureResult;
  assert.equal(liveSnap.ref.pin.mode, "snapshot");
  assert.equal(compactSnap.ref.pin.mode, "snapshot");
  const liveSnapUuid = liveSnap.ref.pin.version.version_uuid;
  const compactSnapUuid = compactSnap.ref.pin.version.version_uuid;

  const excludeArtifactOnly = (versionUuid: string, title: string) => {
    const store = openKnowledgeCards({ homeDirectory: c.f.home });
    try {
      store.put({
        project_id: c.project, subject: { kind: "artifact", id: versionUuid }, source_key: "system.artifacts", provider_id: "system.artifacts",
        plugin_id: "system.artifacts", plugin_title: "Artifacts", content_policy: "context", revision: "1", organized_revision: null,
        state: "listed", title, brief: "", keywords: [], outline: [], edited: [], suggestion: null, excluded: true, error: null, updated_at: null, organized_at: null, open: null,
      });
    } finally {
      store.close();
    }
  };
  excludeLiveSnap = () => excludeArtifactOnly(liveSnapUuid, "snap-live.md");

  // Round 1: turn 1 sees LIVE_SNAP_SECRET, excludes ONLY its artifact version_uuid mid-round; turn 2 recheck must drop it.
  await c.say("Check the live snapshot.", { materials: [{ ref: liveSnap.ref, title: "snap-live.md" }] });
  assert.ok(c.requests.length >= 2, `expected at least 2 turns in round 1, got ${c.requests.length}`);
  assert.ok(holds(c.requests[0]!, "LIVE_SNAP_SECRET"), "turn 1 saw snapshot before exclusion");
  assert.ok(!holds(c.requests[1]!, "LIVE_SNAP_SECRET"), "turn 2 mid-round recheck withdrew snapshot when only artifact version_uuid was excluded");

  // Round 2: brings compactSnap, completes; then exclude ONLY compactSnapUuid and compactConversation.
  const beforeRound2 = c.requests.length;
  await c.say("Check the compact snapshot.", { materials: [{ ref: compactSnap.ref, title: "snap-compact.md" }] });
  assert.ok(holds(c.requests[beforeRound2]!, "COMPACT_SNAP_SECRET"), "round 2 saw snapshot before exclusion");

  excludeArtifactOnly(compactSnapUuid, "snap-compact.md");
  const compacted = await c.f.call(c.project, `${c.coding}/${await c.open()}/compact`, {});
  assert.equal(compacted.status, 200, JSON.stringify(compacted.body));
  assert.deepEqual(compacted.body, { status: "compacted" });
  assert.ok(c.summaries.length > 0, "idle compaction produced summary");
  for (const summary of c.summaries) {
    assert.ok(!holds(summary, "COMPACT_SNAP_SECRET") && !holds(summary, "LIVE_SNAP_SECRET"), "compaction omits snapshots whose artifact version_uuid was excluded");
  }

  // Round 3: verify neither excluded pinned snapshot reappears after compaction.
  await c.say("Summarize remaining context.");
  assert.ok(!holds(c.requests.at(-1)!, "COMPACT_SNAP_SECRET") && !holds(c.requests.at(-1)!, "LIVE_SNAP_SECRET"), "post-compaction round omits excluded pinned snapshots");
});
