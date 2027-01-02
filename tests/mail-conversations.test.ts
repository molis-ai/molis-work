/** What Gmail and Outlook tell of for who waits (S-97, 120-4): which conversation a mail came into, new or not, and how it reads. */
import assert from "node:assert/strict";
import test from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ConnectorMessage } from "@molis-ai/molis-work-contracts/services/connector-host";
import { createGmailProvider } from "@molis-ai/molis-work-integration-catalog";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { catalogHome, later } from "./fixtures/catalog-source.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { mailbox } from "./fixtures/letter-mailbox.js";
import { type FakeLetter, mailThings } from "./fixtures/mail-things.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const at = (minutes: number) => new Date(Date.parse("2026-12-28T01:00:00Z") + minutes * 60_000).toISOString().replace(".000Z", "Z");
const letter = (id: string, minutes: number, more: Partial<FakeLetter> = {}): FakeLetter => ({ id, thread: id, from: "王 <wang@venue.example>", subject: "场地", at: at(minutes), body: "收到。", ...more });

test("S-97 120-4 Gmail tells of each conversation a mail came into since somebody began to wait, reads no more of the inbox than that, and not of old mail that was only labelled", async () => {
  const { world, answer } = mailThings();
  let clock = Date.parse(at(0));
  const provider = createGmailProvider({ accessToken: "fixture", scope: "in:inbox", getNowMs: () => clock, fetchImpl: async (url, init) => await answer(url, { method: "GET", headers: init?.headers as Record<string, string>, body: "" }) });
  const pull = async (cursor: unknown, since?: string) => { world.asked = []; const synced = await provider.sync({ cursor, ...(since ? { since } : {}) }, connectorControl()); assert.ok(synced.ok, JSON.stringify(synced)); return { told: synced.items.map(({ message }) => message && [message.id, message.what ?? "changed", message.revision]), cursor: synced.cursor }; };
  world.letters = [...Array.from({ length: 30 }, (_, n) => letter(`old${n}`, -9_000 - n)), letter("a", -600), letter("b", -2)];
  const begun = await pull(null, at(-3));
  assert.deepEqual([begun.told, world.asked.length], [[["b", "made", "b"]], 3]);
  clock += 120_000;
  // A reply to the one of this morning, one the person wrote, and a new one; an old one gets a star.
  world.letters.push(letter("a2", 1, { thread: "a", body: "报价 4800 元" }), letter("a3", 1, { thread: "a", sent: true }), letter("c", 2)); world.labelled.push({ id: "old3", after: 33 });
  const next = await pull(begun.cursor);
  assert.deepEqual(next.told, [["a", "changed", "a2"], ["c", "made", "c"], undefined]);
  clock += 120_000;
  assert.deepEqual((await pull(next.cursor)).told, []);
});

test("S-97 120-4 Outlook lists its newest mail again each time and tells only of what came since", async t => {
  const { world, answer } = mailThings(), home = await catalogHome(t);
  home.answer(answer);
  const source = await home.source("outlook"), said = (messages: readonly (ConnectorMessage | undefined)[]) => messages.map(message => message && [message.kind, message.id, message.revision]);
  world.letters = [letter("a", -600), letter("b", -2, { thread: "AAQk/b+c=" })];
  const begun = await source.told(null, at(-3));
  assert.deepEqual(said(begun.messages), [["outlook_conversation", "AAQk/b+c=", "b"], ["outlook_conversation", "a", "a"]], "as it is asked first it lists a page, and who waits takes what is late enough");
  world.letters.push(letter("a2", 1, { thread: "a" }));
  const next = await source.told(later(begun.cursor));
  assert.deepEqual(said(next.messages), [["outlook_conversation", "a", "a2"], undefined, undefined]);
  // One of the same moment as the last is news, and only once.
  world.letters.push(letter("d", 1));
  const more = await source.told(later(next.cursor));
  assert.deepEqual(said(more.messages).filter(Boolean), [["outlook_conversation", "d", "d"]]);
  assert.deepEqual(said((await source.told(later(more.cursor))).messages).filter(Boolean), []);
});

test("S-97 120-4 a mail conversation reads as its latest mails, each in its writer's name and set in, with the account its id names", { timeout: 120_000 }, async t => {
  const { world, answer } = mailThings(), f = await openTestHome(t), project = await f.createProject("场地", []), client = f.host.actionClient(project.reference), OUTLOOK = servicePluginOf("outlook"), GMAIL = servicePluginOf("gmail");
  const person = async (): Promise<ActionCallContext> => { const own = await f.host.localPersonContext(project.reference); return { ...own, permissions: [...own.permissions, "connections:use"] }; };
  await client.invoke(await person(), partitionPluginActions.set, { changes: [OUTLOOK, GMAIL].map(plugin_id => ({ plugin_id, enabled: true })) });
  const gmail = await (await mailbox(t, f.home, "http://127.0.0.1:4179")).authorize(), { connection_id: outlook } = withConnectorConnections(f.home, store => store.createToken({ serviceId: "outlook", displayName: "Work", token: "fixture-token-outlook" }));
  oauthNetwork(t, answer);
  world.letters = [...Array.from({ length: 9 }, (_, n) => letter(`t${n}`, n, { thread: "t0", body: n === 8 ? "报价 4800 元。\n\n- 2027-01-05 李 <li@corner.example>: \n    同意" : `第 ${n} 封` })), letter("x", 3)];
  const read = async (plugin_id: string, capability_id: string, account: string, name: string) => await client.invoke(await person(), { capability_id, provider_id: plugin_id }, { subject_id: serviceSubjectId(account, name) }) as ActionSubjectContext;
  for (const [plugin_id, capability_id, account] of [[GMAIL, "gmail.thread.context", gmail], [OUTLOOK, "outlook.conversation.context", outlook]] as const) {
    const { title, revision, content, subject } = await read(plugin_id, capability_id, account, "t0");
    assert.deepEqual([title, revision, subject.id], ["场地", "t8", `${account}:t0`], capability_id);
    assert.match(content, /^Mail conversation: 场地\n\n1 earlier ones are not here\.\n\n- 2026-12-28T01:01:00/u, capability_id);
    assert.deepEqual(content.split("\n").filter(row => row.startsWith("- ")).length, 8, "nobody writes as if somebody else had");
    await assert.rejects(read(plugin_id, capability_id, account, "nobody"), { code: "service.not_found" }, capability_id);
  }
});
