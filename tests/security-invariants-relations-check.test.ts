import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { knowledgeManageActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { MAINLINE_HOME_TABLES } from "@molis-ai/molis-work-service-mainline";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

/** 「检查事项关联」 over its own door, by the real Host: the person presses, and what is read goes to a model. */
const OPENS = "The east gate opens at 18:30 on Saturday.", ENTERS = "Enter by the east gate at 18:00 on Saturday.";
const FOUND = { relations: [{ kind: "affected", words: "Opening hours differ", a: { thing: "1.1", quote: OPENS, mark: "18:30" }, b: { thing: "2.1", quote: ENTERS, mark: "18:00" } }] };

async function checked(t: import("node:test").TestContext, answer: () => Promise<object>) {
  const asked: string[] = [];
  const f = await codingProductHost(t, async request => { asked.push(JSON.stringify(request)); return cogniaModelResponse(JSON.stringify(await answer())); }, { memoryExtractAside: true, plugins: [builtinPluginUuid("coding"), builtinPluginUuid("pages")] });
  const project = f.project.project_id;
  const post = async (path: string, sent: object) => (await f.call<any>(project, "/api/mainline/" + path, sent)).body;
  return { ...f, asked, post,
    /** A matter with that in it. */
    matter: async (name: string, subject: { kind: string; id: string }): Promise<string> => { const { item } = await post("items/create", { name }); await post("holds/bind", { subject, target: { kind: "work_item", id: item.item_id } }); return item.item_id; },
    file: async (path: string, text: string) => { await writeFile(join(f.directory, path), text); return { kind: "workspace_file", id: `${f.workspaceId}:${path}` }; },
    check: async (signal?: AbortSignal) => JSON.parse((await (await fetch(f.origin + `/projects/${project}/api/mainline/relations/check`, { ...(signal ? { signal } : {}), method: "POST", body: "{}",
      headers: { origin: f.origin, "content-type": "application/json", "x-molis-work-control-token": f.controlToken, "x-molis-work-idempotency-key": randomUUID() } })).text()).trim().split("\n").at(-1)!) as { type: string; result?: { checked: number; compared: boolean; found: number; unread: object[] } },
    kept: () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => (writer.prepare("SELECT count(*) AS n FROM mainline_suggestions").get() as { n: number }).n) ?? 0,
  };
}

test("S-workspace-credential-read a credential file in a work item is not read for the model that checks how work items are related, though the person asked", { timeout: 180_000 }, async t => {
  const f = await checked(t, async () => FOUND), secret = "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789";
  await f.matter("Guide", await f.file("a.md", OPENS)); await f.matter("Signup", await f.file("b.md", ENTERS));
  const secrets = await f.matter("Secrets", await f.file(".env", "INTERNAL_NOTE=the launch codename is BLUEFIN\n"));
  await f.matter(`Rotate ${secret} in /Users/someone/private/plan.md`, await f.file("c.md", `Rotate ${secret} soon.`));
  assert.deepEqual((await f.check()).result, { checked: 4, compared: true, found: 1, unread: [{ item_id: secrets, title: "Secrets" }] });
  assert.equal(f.asked.length, 1);
  assert.ok(f.asked[0]!.includes(OPENS) && f.asked[0]!.includes(ENTERS));
  for (const word of ["BLUEFIN", secret, "/Users/someone"]) assert.ok(!f.asked[0]!.includes(word), `sent to the model: ${word}`);
});

test("122-3 what is read to check how work items are related is recorded as read by AI", { timeout: 180_000 }, async t => {
  const f = await checked(t, async () => ({ relations: [] })), client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id }));
  const me = () => f.host.localPersonContext(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: f.project.project_id }));
  const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const subjects: { kind: string; id: string }[] = [];
  for (const [title, text] of [["Guide", OPENS], ["Signup", ENTERS]] as const) {
    const { document } = await client.invoke(await me(), pagesActions.create, { title, body: body(text) }) as { document: { id: string } };
    subjects.push({ kind: "pages_document", id: document.id }); await f.matter(title, subjects.at(-1)!);
  }
  const waited = Date.now() + 20_000;
  while ((await client.invoke(await me(), knowledgeManageActions.cards, { subjects }) as { cards: unknown[] }).cards.length < 2) { assert.ok(Date.now() < waited, "the documents have no knowledge card"); await new Promise(done => setTimeout(done, 50)); }
  const receipts = async () => (await client.invoke(await me(), knowledgeManageActions.receipts, { subject: subjects[0]! }) as { total: number }).total, before = await receipts();
  assert.equal((await f.check()).result?.compared, true);
  assert.ok(f.asked[0]!.includes("18:30"));
  assert.equal(await receipts(), before + 1);
});

test("C-09 stopped while the model answers, the check keeps nothing", { timeout: 180_000 }, async t => {
  let release!: () => void, reached!: () => void;
  const held = new Promise<void>(done => { release = done; }), arrived = new Promise<void>(done => { reached = done; }), answers: object[] = [FOUND, { relations: [] }];
  const f = await checked(t, async () => { reached(); await held; return answers.shift()!; });
  await f.matter("Guide", await f.file("a.md", OPENS)); await f.matter("Signup", await f.file("b.md", ENTERS));
  const stop = new AbortController(), pressed = f.check(stop.signal).catch(() => "stopped");
  await arrived; stop.abort();
  assert.equal(await pressed, "stopped");
  // Answered after the connection that was closed before it: the Host knows of the stop by then.
  await f.post("items/read", {});
  release();
  // The next one finds nothing and ends after the stopped one's answer has come: what is kept by then could only be that one's.
  assert.deepEqual((await f.check()).result, { checked: 2, compared: true, found: 0, unread: [] });
  assert.equal(f.kept(), 0);
});

test("122-3 what the person refused their Assistant one by one is not read for the check either, nor are the work items where it may not read those", { timeout: 180_000 }, async t => {
  const f = await checked(t, async () => FOUND), project_id = f.project.project_id, reference = molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project_id }), client = f.host.actionClient(reference), me = () => f.host.localPersonContext(reference);
  const refuse = (id: string) => f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id }, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "assistant", capability: capability.action(id), origin: "explicit_grant", effect: "deny", source: "ui_toggle" });
  for (const [title, text] of [["Guide", OPENS], ["Signup", ENTERS]] as const) {
    const { document } = await client.invoke(await me(), pagesActions.create, { title, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } }) as { document: { id: string } };
    await f.matter(title, { kind: "pages_document", id: document.id });
  }
  await refuse("pages.subject.read");
  const { result } = await f.check();
  assert.deepEqual([result?.compared, result?.unread.length, f.asked.length], [false, 2, 0], "told as not read, and no model is asked");
  await refuse("mainline.read");
  assert.equal((await f.check()).type, "error");
  assert.equal(f.asked.length, 0);
});
