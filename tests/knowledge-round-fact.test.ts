import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { observeRoundCatalog, roundMaterial } from "./fixtures/round-parts.js";
import { openTestHome } from "./fixtures/test-home.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";

// specs/project-knowledge PMAT-33: a round's 「本轮情况」 says how many documents the project holds, counted by the rule
// knowledge.list shows them by, so a question that sounds general is not answered from general knowledge for want of that fact.
// PMAT-35: the round also gets 「项目资料目录」, titles and briefs to choose from and the knowledge actions' exact identities.

interface States { states: Array<{ kind: string; id: string; excluded: boolean }>; listing: boolean }

function checkCatalog(catalog: string | undefined, count: number) {
  assert.ok(catalog);
  const [header, listing, ...lines] = catalog.split("\n");
  const directory = JSON.parse(header!) as { provider_id: string; actions: { capability_id: string; properties: string[]; required: string[] }[] };
  assert.equal(directory.provider_id, "system.knowledge");
  const read = directory.actions.find(action => action.capability_id === "knowledge.read");
  assert.ok(read?.properties.includes("subject") && read.properties.includes("anchor") && read.required.includes("subject"));
  assert.deepEqual(JSON.parse(listing!), { total: count, whole: true, listed: count });
  assert.equal(lines.length, count);
  const pieces = lines.map(line => JSON.parse(line) as { ref: string; title: string; plugin_title: string });
  assert.equal(new Set(pieces.map(piece => piece.ref)).size, count);
  for (const piece of pieces) assert.match(piece.ref, /^k[0-9a-f]{7}$/);
  return pieces;
}

test("PMAT-33 PMAT-35 PMAT-37 PMAT-39 本轮情况 counts the project's documents the round could list; kept-from-agents ones and a round without list get none", { timeout: 90_000 }, async t => {
  // PG-077: the platform Artifact provider is available without a project Plugin member.
  const home = await openTestHome(t), project = await home.createProject("资料");
  const prefix = `/projects/${project.project_id}`;
  const model = await connectorAssistantModel(t, home.home, () => "好。", undefined, home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog));
  const knowledge = observeRoundCatalog(t, ensureSystemAgentService(home.host, home.home).agentHost, "knowledge");
  const ask = async (work_id?: string) => {
    const before = work_id ? (await home.web.get<AssistantWorkView>(`${prefix}/api/assistant/works/${work_id}`)).rounds.length : 0;
    const sent = await home.web.post<AssistantSendResult>(prefix + "/api/assistant/send", { ...(work_id ? { work_id } : {}), text: "库房着火第一步做什么？", request_id: crypto.randomUUID() });
    await untilSetup(async () => {
      const view = await home.web.get<AssistantWorkView>(`${prefix}/api/assistant/works/${sent.work.work_id}`);
      return view.work.state === "completed" && view.rounds.length > before ? view : undefined;
    }, "the round completes");
    const messages = JSON.stringify(model.requests.at(-1)?.messages);
    const tools = (model.requests.at(-1)?.tools ?? []) as Array<{ name: string; description?: string; input_schema?: unknown }>;
    return { work_id: sent.work.work_id, situation: roundMaterial(messages, "situation"), catalog: knowledge(messages), tools };
  };

  const empty = await ask();
  assert.deepEqual(empty.situation.scope, { kind: "project", project: "资料" });
  assert.equal(empty.situation.knowledge, undefined);
  assert.equal(empty.catalog, undefined, "no catalog for a project with nothing in it");

  for (const [filename, content] of [["安全生产制度.md", "# 消防\n第一步按下报警按钮。"], ["差旅标准.md", "# 住宿\n一线城市 600 元。"]]) {
    await home.web.post(prefix + "/api/artifacts/import", { source: "file", filename, content });
  }
  const listed = await untilSetup(async () => {
    const states = await home.web.get<States>(prefix + "/api/knowledge/states");
    return !states.listing && states.states.length === 2 ? states : undefined;
  }, "both documents are in the project's catalog");
  const two = await ask(empty.work_id);
  const both = checkCatalog(two.catalog, 2);
  for (const title of ["安全生产制度", "差旅标准"]) assert.ok(both.some(piece => piece.title.startsWith(title)));
  const provider = both[0]!.plugin_title;
  assert.ok(provider && provider === both[1]!.plugin_title);
  assert.deepEqual(two.situation.knowledge, { total: 2, sources: [{ plugin_title: provider, count: 2 }] });
  assert.ok(!two.catalog!.includes("600 元"), "titles and briefs, not the text");
  // PMAT-37: the round's every tool comes with its shape, so read-capability is called as the catalog says, without find-tools.
  const roster = two.tools.find(tool => tool.name === "find-tools")?.description?.match(/^- \S+: /gm) ?? [];
  assert.deepEqual(roster, [], "nothing deferred to a roster");
  for (const name of ["read-capability", "find-capabilities"]) assert.ok(two.tools.find(tool => tool.name === name)?.input_schema, `${name} is declared with its shape`);

  await home.web.post(prefix + "/api/knowledge/exclude", { subject: { kind: listed.states[0]!.kind, id: listed.states[0]!.id }, excluded: true });
  const one = await ask(empty.work_id);
  assert.deepEqual(one.situation.knowledge, { total: 1, sources: [{ plugin_title: provider, count: 1 }] });
  const [remaining] = checkCatalog(one.catalog, 1);
  assert.ok(both.some(piece => piece.ref === remaining!.ref && piece.title === remaining!.title));

  const capabilities = prefix + "/api/assistant/capabilities";
  const { capabilities: available } = await home.web.get<{ capabilities: { capability_id: string; expected: string }[] }>(capabilities);
  const expected = available.find(row => row.capability_id === "knowledge.list")?.expected;
  assert.ok(expected);
  await home.web.post(capabilities, { capability_id: "knowledge.list", provider_id: "system.knowledge", enabled: false, expected });
  const off = await ask(empty.work_id);
  assert.deepEqual(off.situation.scope, empty.situation.scope);
  assert.equal(off.situation.knowledge, undefined, "a round that cannot list the documents is not told about them");
  assert.equal(off.catalog, undefined, "nor given their catalog");
});
