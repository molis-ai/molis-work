import { workAccounts } from "../apps/local-host/dist/agent-definitions/skill-catalog.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { SKILL_BINDINGS } from "@molis-ai/molis-work-service-agent-host";
import { DatabaseSync } from "node:sqlite";
import { CONNECTOR_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/connector-host";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { AssistantStore, homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { accountQuestion, connectorRecordActions, homeConnectorDirectory, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { SKILLS_PROVIDER_ID, SKILLS_PERMISSIONS, skillCatalogActions, type SkillBodyReadResult, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";
import { connectorAssistantModel, toolField, untilSetup } from "./fixtures/connector-assistant-model.js";
import { openTestHome } from "./fixtures/test-home.js";
import { homeCategoryAccounts } from "../apps/local-host/dist/agent-definitions/skill-catalog.js";
import { assistantWorkConnections, prepareWorkConnectionAnswer } from "../horizontal/assistant/dist/assistant-work-connections.js";
import { workConnectionsKey } from "../horizontal/assistant/dist/assistant-work-rows.js";

/**
 * A skill's connector categories against the person's connections (specs/assistant-service-connections §13.7; ASC-38～40). The services
 * stand in for a category by declaring it (`categories`): Linear and Jira declare `project-tracker` in the catalog; nothing here names
 * them in the product.
 */
const action = (value: { capability_id: string }) => ({ capability_id: value.capability_id });
const BODY = "# 周报\n\n从 ~~project tracker 读这周关掉的事项，整理好后发到 ~~chat。\n";

test("ASC-38 ASC-39 ASC-40: a skill's category needs an account, its placeholder becomes the account, several are asked once, and a same-kind swap keeps it working", { timeout: 120_000 }, async () => {
  const h = await installedPackageHost();
  try {
    await h.install(contentBundle(packageAuthor(), { skills: [{ id: "weekly-review", name: "周报", body: BODY, resources: { "references/example.md": "A standalone example" }, connector_categories: ["project-tracker"] }] }));
    const person = { ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] };
    const list = async () => (await h.client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] }).skills
      .find(row => row.pack.plugin_id === CONTENT_PLUGIN_ID && row.ref.skill_id === "weekly-review")!;
    const read = async (locale = "zh") => {
      const skill = await list();
      const result = (await h.client.invoke({ ...person, locale }, action(skillCatalogActions.readBodies), { refs: [skill.ref] }) as { results: SkillBodyReadResult[] }).results[0]!;
      assert.ok(result.ok, JSON.stringify(result));
      return result;
    };

    // ASC-38: no account for the category: unavailable, naming the category, and not filled with another kind of service.
    const missing = await list();
    assert.deepEqual(missing.availability, { available: false, reason: "connection_missing", detail: "project-tracker" });
    assert.deepEqual((await h.client.invoke(person, action(skillCatalogActions.readBodies), { refs: [missing.ref] }) as { results: SkillBodyReadResult[] }).results,
      [{ ref: missing.ref, ok: false, reason: "connection_missing", detail: "project-tracker" }]);
    const slack = withConnectorConnections(h.home, store => store.createToken({ serviceId: "slack", displayName: "Slack", token: "fixture-slack-token" }).connection_id);
    assert.equal((await list()).availability.available, false, "a chat account does not stand in for a project tracker");

    // One account: the placeholder is that account, and the model is told to name it in the result (ASC-40).
    const linear = withConnectorConnections(h.home, store => store.createToken({ serviceId: "linear", displayName: "Linear", token: "fixture-linear-token" }).connection_id);
    const skill = await list();
    assert.deepEqual(skill.availability, { available: true });
    await h.client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: "auto" });
    const one = await read();
    assert.equal(one.body, BODY);
    assert.deepEqual(one.connections, [{ category: "project-tracker", placeholders: ["~~project tracker"], selected: true,
      choices: [{ connection_id: linear, label: "Linear" }] }]);

    // ASC-39: two accounts of the kind: the candidates, and the model asks once and keeps one for this work.
    const jira = withConnectorConnections(h.home, store => store.createToken({ serviceId: "jira", displayName: "Jira", token: "fixture-jira-token" }).connection_id);
    // A model can read the declared reference first, without reading the body.
    // A failed read must never claim an account category. Once read, the work must ask once.
    const db = new DatabaseSync(":memory:");
    try {
      const store = new AssistantStore(db);
      const work = store.create({ actor_id: person.actor_id, title: "Only a reference", scope: h.reference.project_id, project_ref: h.reference, origin: null });
      const act = assistantWorkConnections(workAccounts(h.home), store, work, undefined);
      const resource = { provider_id: SKILLS_PROVIDER_ID, ...action(skillCatalogActions.readResource) };
      const readFile = (path: string) => {
        const input = { ref: skill.ref, path };
        return act(resource, input, () => h.client.invoke(person, resource, input));
      };
      const account = { provider_id: CONNECTOR_PROVIDER_ID, ...action(connectorRecordActions.read) };
      const reached: string[] = [];
      const open = (connection_id: string) => act(account, { connection_id, connector_category: "project-tracker" },
        async () => { reached.push(connection_id); return connection_id; });
      const path = (await list()).resources[0]!.path;
      await assert.rejects(readFile(path.replace("example.md", "absent.md")), { code: "skills.resource_undeclared" });
      assert.equal(await open(linear), linear);
      assert.equal((await readFile(path) as { content: string }).content, "A standalone example");
      await assert.rejects(open(linear), (error: unknown) => error instanceof ActionError && error.code === "assistant.action_revoked"
        && error.text_key === "workbench.assistant.error.account-required" && error.details?.reason === "account_choice_required"
        && error.details?.category === "project-tracker");
      store.setSetting(person.actor_id, workConnectionsKey(work.work_id), JSON.stringify({ "project-tracker": jira }));
      await assert.rejects(open(linear), (error: unknown) => error instanceof ActionError && error.code === "assistant.action_revoked"
        && error.text_key === "workbench.assistant.error.account-selected" && error.details?.reason === "account_already_selected"
        && error.details?.category === "project-tracker" && error.details?.connection_id === jira);
      assert.equal(await open(jira), jira);
      assert.deepEqual(reached, [linear, jira]);
    } finally { db.close(); }

    const trackers = (await homeConnectorDirectory(h.home)).filter(row => row.connector_id === "linear" || row.connector_id === "jira");
    assert.deepEqual(trackers.map(row => row.title).sort(), ["Jira", "Linear"]);
    const choices = [{ connection_id: linear, label: "Linear" }, { connection_id: jira, label: "Jira" }]
      .sort((a, b) => a.connection_id.localeCompare(b.connection_id));
    for (const locale of ["zh", "en", "ja"]) {
      const two = await read(locale);
      assert.equal(two.body, BODY);
      assert.deepEqual(two.connections, [{ category: "project-tracker", placeholders: ["~~project tracker"], choices, selected: false }]);
    }

    // ASC-40: the same skill works with another service of the kind; a disabled account no longer counts.
    withConnectorConnections(h.home, store => store.setEnabled(linear, false));
    const swapped = await read();
    assert.equal(swapped.body, BODY);
    assert.deepEqual(swapped.connections, [{ category: "project-tracker", placeholders: ["~~project tracker"], selected: true,
      choices: [{ connection_id: jira, label: "Jira" }] }]);
    withConnectorConnections(h.home, store => { store.remove(jira); store.remove(slack); });
    assert.deepEqual((await list()).availability, { available: false, reason: "connection_missing", detail: "project-tracker" });
  } finally { await h.close(); }
});

test("ASC-03 ASC-39: a name ending in an account number still selects the exact connection on the card", async t => {
  const h = await installedPackageHost(), db = new DatabaseSync(":memory:");
  t.after(async () => { db.close(); await h.close(); });
  const category = "project-tracker", store = new AssistantStore(db), actor_id = h.person.actor_id;
  const create = () => store.create({ actor_id, title: "Accounts", scope: h.reference.project_id, project_ref: h.reference, origin: null });
  await h.plugins();
  const ids = withConnectorConnections(h.home, connections => {
    const ordered = [1, 2, 3].map(i => connections.createToken({ serviceId: "linear", displayName: "Team", token: "fixture-" + i }).connection_id)
      .sort((a, b) => a.localeCompare(b));
    connections.rename(ordered[2]!, "Team · 1");
    return ordered;
  });
  const list = async () => accountQuestion(category, (await homeCategoryAccounts(h.home)).get(category) ?? []);
  const { id, choices } = await list();
  assert.deepEqual(choices.map(item => item.connection_id), ids);
  const options = choices.map(({ label }, i) => ({ index: 10 - i, label }));
  const question = { index: 0, id, type: "choice" as const, prompt: "Which account?", options, required: true, multiple: false, allow_other: false };
  const answers = [{ question: 0, indexes: [options[2]!.index] }];
  const work = create(), binding = () => store.setting(actor_id, workConnectionsKey(work.work_id));
  const select = await prepareWorkConnectionAnswer(workAccounts(h.home), store, work, [question], answers);
  select();
  assert.deepEqual(JSON.parse(binding()!), { [category]: ids[2] });
  assert.equal(new Set(options.map(item => item.label)).size, ids.length);
  const next = create(), unchanged = () => store.setting(actor_id, workConnectionsKey(next.work_id));
  const answer = (rows = options) => prepareWorkConnectionAnswer(workAccounts(h.home), store, next, [{ ...question, options: rows }], answers);
  await assert.rejects(answer(options.toReversed()), { code: "assistant.stale" });
  await assert.rejects(answer(options.map(item => ({ ...item, index: options[2]!.index }))), { code: "assistant.stale" });
  const delayed = await answer();
  withConnectorConnections(h.home, connections => {
    connections.remove(ids[2]!);
    connections.createToken({ serviceId: "linear", displayName: "Team · 1", token: "replacement" });
  });
  assert.notEqual((await list()).id, id);
  await assert.rejects(answer(), { code: "assistant.stale" });
  assert.throws(delayed, { code: "assistant.stale" });
  assert.equal(unchanged(), null);
});

for (const delivery of ["opening", "supplement", "after-run"] as const) test(`SCAF-05 ASC-39 ASC-40 the real Assistant round waits for and reuses the work's selected account (${delivery})`, { timeout: 120_000 }, async t => {
  let f = await openTestHome(t);
  const project = await f.createProject("Account choice");
  const prefix = "/projects/" + project.project_id + "/api";
  const bundle = contentBundle(packageAuthor(), { skills: [{ id: "weekly-review", name: "周报", body: BODY, connector_categories: ["project-tracker"] }] });
  const preview = await f.web.post<{ preview_id: string }>(prefix + "/plugin-trust/install/preview", { bundle });
  await f.web.post(prefix + "/plugin-trust/install/confirm", { preview_id: preview.preview_id, consent: true });
  const accounts = withConnectorConnections(f.home, store => ["Team A", "Team B"].map((name, index) => ({
    name: "Linear · " + name,
    record: store.createToken({ serviceId: "linear", displayName: name, token: "fixture-linear-" + index }),
  })));
  const [other, beta] = accounts;
  assert.ok(other && beta);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: [...SKILLS_PERMISSIONS] };
  const catalog = f.host.actionClient(project.reference);
  const skill = ((await catalog.invoke(person, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] }).skills).find(row => row.ref.skill_id === "weekly-review")!;
  await catalog.invoke(person, skillCatalogActions.setState, { scope: "project", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: "manual" });
  const sorted = accounts.toSorted((a, b) => a.record.connection_id.localeCompare(b.record.connection_id));
  const read = (connection_id: string) => ({ name: "read-capability", input: { capability_id: "connectors.records.read", provider_id: "system.connectors",
    input: { connection_id, connector_category: "project-tracker" } } });
  const discover = { name: "find-capabilities", input: { query: "connectors.records.read" } };
  const ask = (given: Record<string, unknown>, order = sorted) => {
    const id = JSON.stringify(given).match(/connection_[a-f0-9]{20}/u)?.[0];
    return { name: "ask-user", input: { why: "选择工作账号", questions: [{ id, type: "choice", prompt: "本次用哪个项目账号？",
      options: order.map(row => ({ label: row.name })) }] } };
  };
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const previous = delivery === "after-run" ? 1 : 0;
  const model = await connectorAssistantModel(t, f.home, async (body, received) => {
    const turn = received - previous;
    if (!turn) return "收到。";
    if (delivery === "supplement" && turn === 1) await release.promise;
    if (turn === 1 || turn === 7) return discover;
    if (turn === 2 || turn === 4) return read(other.record.connection_id);
    if (turn === 3) return ask(body);
    // The independent work's model lists the same accounts in another order than the Host's list.
    if (turn === 10) return ask(body, sorted.toReversed());
    if (turn === 5 || turn === 8) return read(beta.record.connection_id);
    return "已整理 Team B 的事项。";
  }, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const actualReads: string[] = [];
  oauthNetwork(t, (input, init) => {
    assert.equal(new URL(input).hostname, "api.linear.app");
    actualReads.push(new Headers(init?.headers).get("authorization") ?? "");
    return Response.json({ data: { viewer: { id: "team-b", name: "Beta" }, issues: { nodes: [{ id: "b1", identifier: "B-1", title: "Fixture schedule" }] } } });
  });
  const send = (request_id: string, work_id?: string, later = false) => f.web.post<AssistantSendResult>(prefix + "/assistant/send", {
    request_id, ...(work_id ? { work_id } : {}), ...(later ? { delivery: "after-run" } : {}),
    text: request_id === "withdraw" ? "DROPPED-SKILL-REQUEST" : "用周报技能读取本周事项",
    materials: [{ material_id: request_id, kind: "method", title: skill.name, explicit: true, method: { kind: "skill", ref: skill.ref } }],
  });
  const view = (id: string) => f.web.get<AssistantWorkView>(prefix + "/assistant/works/" + id);
  const waiting = (id: string) => untilSetup(async () => {
    const work = await view(id);
    const round = work.rounds.find(row => row.awaiting_input.length);
    assert.ok(!["completed", "failed", "stopped"].includes(work.work.state), `expected an account question before ${work.work.state}; model calls ${model.requests.length}`);
    return round && { round, question: round.awaiting_input[0]! };
  }, "the original account question");
  const uses = (prompt: typeof MATERIALS_NOTICE) => homePrompts(f.home).uses(`${prompt.owner_id}/${prompt.prompt_id}`).filter(row => row.caller.startsWith("agent:"));
  const plain = (request_id: string, work_id?: string) => f.web.post<AssistantSendResult>(prefix + "/assistant/send",
    { request_id, work_id, text: "先看计划" });
  let before = delivery === "opening" ? await send("account-choice-first") : await plain("account-initial");
  let priorCalls: string[] = [];
  if (delivery === "after-run") {
    const work_id = before.work.work_id;
    await untilSetup(async () => (await view(work_id)).work.state === "completed" || undefined, "the earlier round");
    priorCalls = uses(SKILL_BINDINGS).map(row => row.call_id);
    const priorMaterials = uses(MATERIALS_NOTICE);
    assert.equal((await send("withdraw", work_id, true)).outcome, "queued");
    const [dropped] = (await view(work_id)).queued_inputs!;
    await f.web.post(prefix + "/assistant/works/" + work_id + "/control", { kind: "withdraw", run_id: before.run_id, input_id: dropped!.input_id });
    assert.deepEqual((await view(work_id)).queued_inputs, []);
    assert.equal((await send("account-choice-first", work_id, true)).outcome, "queued");
    assert.deepEqual(uses(SKILL_BINDINGS).map(row => row.call_id), priorCalls);
    assert.deepEqual(uses(MATERIALS_NOTICE), priorMaterials);
    await f.close();
    await f.host.close();
    f = await openTestHome(t, { homeDirectory: f.home });
    before = await plain("account-continue", work_id);
  }
  if (delivery === "supplement") {
    try {
      await untilSetup(async () => model.requests[0], "the initial model call before a Skill is named");
      const receipt = await send("account-choice-first", before.work.work_id);
      assert.equal(receipt.work.work_id, before.work.work_id);
      assert.doesNotMatch(JSON.stringify(model.requests[0]?.messages), /Team A|Team B/u);
      assert.deepEqual(actualReads, []);
    } finally { release.resolve(); }
  }
  const id = before.work.work_id, first = { id, ...await waiting(id) };
  const requests = (at: number) => model.requests[previous + at];
  assert.doesNotMatch(JSON.stringify(model.requests), /DROPPED-SKILL-REQUEST/u);
  assert.deepEqual(actualReads, [], "the Agent Host did not dispatch against a default or guessed account");
  assert.match(JSON.stringify(requests(delivery === "supplement" ? 1 : 0)?.messages), /Team A.*Team B|Team B.*Team A/u);
  assert.equal(first.round.run_id, before.run_id);
  const receipt = uses(SKILL_BINDINGS).filter(row => !priorCalls.includes(row.call_id));
  assert.equal(receipt.length, 1, "consuming the binding instructions is recorded once for the active round");
  if (delivery !== "opening") {
    const messages = JSON.stringify(requests(delivery === "supplement" ? 1 : 0)?.messages);
    assert.ok(messages.includes(MATERIALS_NOTICE.body));
    assert.ok(uses(MATERIALS_NOTICE).some(row => row.call_id === receipt[0]!.call_id), "evidence and the account rule share a dispatch");
  }
  assert.doesNotMatch(JSON.stringify(requests(0)?.system), /Team A|Team B|fixture-linear-/u);
  assert.ok(!JSON.stringify(model.requests).includes("fixture-linear-"));
  const detail = first.question.questions?.[0];
  assert.ok(detail);
  const chosen = detail.options.find(row => row.label === beta.name)!, second = detail.options.find(row => row !== chosen)!;
  // Prologue opens 「其他」 on this choice (the model did not say allowOther: false), so what binds is the Host's own check: exactly
  // one listed account, none of the person's words. Each refusal binds nothing and leaves the same question waiting.
  const answerWith = (answer: Record<string, unknown>, at = first) => f.web.post(prefix + "/assistant/works/" + at.id + "/answer", {
    run_id: at.round.run_id, pending_id: at.question.pending_id, pending_revision: at.question.pending_revision, answers: [{ question: detail.index, ...answer }] });
  for (const answer of [{ indexes: [chosen.index], other: "Team C" }, { other: "Team B" }, { indexes: [chosen.index], value: "Team B" },
    { indexes: [chosen.index, second.index] }, { indexes: [] }])
    await assert.rejects(answerWith(answer), { status: 400, code: "assistant.invalid" }, JSON.stringify(answer));
  await assert.rejects(answerWith({ indexes: [detail.options.length] }), { status: 409, code: "assistant.stale" }, "an option that is not listed");
  const still = await waiting(id);
  assert.deepEqual([still.question.pending_id, still.question.pending_revision], [first.question.pending_id, first.question.pending_revision]);
  assert.deepEqual(actualReads, [], "no refused answer bound an account");
  await f.web.post(prefix + "/assistant/works/" + id + "/answer", { run_id: first.round.run_id, pending_id: first.question.pending_id,
    pending_revision: first.question.pending_revision, values: { [`q${detail.index}`]: String(chosen.index) } });
  const complete = (total: number) => untilSetup(async () => {
    const work = await view(id);
    return work.work.state === "completed" && work.rounds.length === previous + total ? work : undefined;
  }, "the work completes");
  await complete(1);
  assert.equal(toolField(requests(5)?.messages, "account_label"), beta.record.display_name);
  assert.ok(actualReads.length > 0 && actualReads.every(key => key === "fixture-linear-1"), "only the selected account reached Linear");
  const initialReads = actualReads.length;
  await send("account-choice-existing", id);
  await complete(2);
  assert.ok(actualReads.length > initialReads, "the next round in the same work read again without asking");
  assert.ok(actualReads.every(key => key === "fixture-linear-1"));
  const separate = await send("account-choice-independent");
  const reordered = await waiting(separate.work.work_id);
  assert.notEqual(separate.work.work_id, id);
  // Labels that no longer match the Host's current list in order: one listed account picked is still refused as stale.
  const reads = actualReads.length, listed = reordered.question.questions![0]!;
  assert.deepEqual(listed.options.map(row => row.label), sorted.toReversed().map(row => row.name));
  await assert.rejects(answerWith({ indexes: [listed.options.find(row => row.label === beta.name)!.index] }, { id: separate.work.work_id, ...reordered }),
    { status: 409, code: "assistant.stale" });
  assert.equal((await waiting(separate.work.work_id)).question.pending_id, reordered.question.pending_id);
  assert.equal(actualReads.length, reads, "the reordered card bound nothing");
});
