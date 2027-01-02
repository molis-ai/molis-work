/** What Gmail and Outlook tell of for who waits (S-97, 120-4): which conversation a mail came into, new or not, and how it reads. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorMessage } from "@molis-ai/molis-work-contracts/services/connector-host";
import { createGmailProvider } from "@molis-ai/molis-work-integration-catalog";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { takeMessages } from "../horizontal/connectors/dist/service-messages.js";
import { hearOf, type HearsFrom, type ServiceKind, type ServiceMessages } from "../horizontal/assistant/dist/assistant-waited-messages.js";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { catalogHome, later } from "./fixtures/catalog-source.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { mailbox } from "./fixtures/letter-mailbox.js";
import { type FakeLetter, mailThings } from "./fixtures/mail-things.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const at = (minutes: number) => new Date(Date.parse("2026-12-28T01:00:00Z") + minutes * 60_000).toISOString().replace(".000Z", "Z");
const letter = (id: string, minutes: number, more: Partial<FakeLetter> = {}): FakeLetter => ({ id, thread: id, from: "王 <wang@venue.example>", subject: "场地", at: at(minutes), body: "收到。", ...more });

test("S-97 120-4 Gmail tells of each conversation a mail came into, however many came at once, and not of one that only got a label", async () => {
  const { world, answer } = mailThings();
  let clock = Date.parse(at(0));
  const provider = createGmailProvider({ accessToken: "fixture", scope: "in:inbox", getNowMs: () => clock, fetchImpl: async (url, init) => await answer(url, { method: "GET", headers: init?.headers as Record<string, string>, body: "" }) });
  const pull = async (cursor: unknown, since?: string) => { world.asked = []; const synced = await provider.sync({ cursor, ...(since ? { since } : {}) }, connectorControl()); assert.ok(synced.ok, JSON.stringify(synced)); return { told: synced.items.map(({ message }) => message && [message.id, message.what ?? "changed", message.revision, ...(message.listed ? ["listed"] : [])]), cursor: synced.cursor, more: synced.more ?? false }; };
  world.come(...Array.from({ length: 30 }, (_, n) => letter(`old${n}`, -9_000 - n)), letter("a", -600), letter("b", -2), letter("held", -30, { in: "SPAM" }));
  const begun = await pull(null, at(-3));
  assert.deepEqual([begun.told, world.asked.length], [[["b", "made", "b", "listed"]], 3], "no more of the inbox is read than that");
  // A reply to the one of this morning, one the person wrote, and a new one; an old one gets a star, and one is taken out of spam.
  world.come(letter("a2", 1, { thread: "a", body: "报价 4800 元" }), letter("a3", 1, { thread: "a", in: "SENT" }), letter("c", 2)); world.label("old3", "STARRED"); world.label("b", "STARRED"); world.label("held", "INBOX");
  clock += 120_000;
  const next = await pull(begun.cursor, at(0));
  assert.deepEqual(next.told, [["a", "changed", "a2"], ["c", "made", "c"], undefined, undefined, ["held", "made", "held"]]);
  // The computer slept for ten hours: more came than one batch holds.
  world.come(...Array.from({ length: 40 }, (_, n) => letter(`n${n}`, 10 + n * 15)));
  clock += 10 * 3_600_000;
  const night = await pull(next.cursor, at(2)), morning = await pull(night.cursor, at(2));
  assert.deepEqual([night.told.length, night.more, morning.more], [25, true, false]);
  assert.deepEqual([...night.told, ...morning.told].map(one => one?.[0]), Array.from({ length: 40 }, (_, n) => `n${n}`));
  // Nine days on, Google no longer keeps the place: who waits begins anew with what came since it last heard, page by page, and does not read the inbox.
  world.kept_from = 1_000;
  world.come(...Array.from({ length: 60 }, (_, n) => letter(`later${n}`, 700 + n)));
  const lost = await provider.sync({ cursor: morning.cursor, since: at(690) }, connectorControl());
  assert.deepEqual([lost.ok, !lost.ok && lost.failure], [false, "stale_history"]);
  const back = await pull(null, at(690)), rest = await pull(back.cursor, at(690));
  assert.deepEqual([back.told.length, back.more, rest.more, rest.told.length], [50, true, false, 10]);
  assert.ok([...back.told, ...rest.told].every(one => one?.[0]?.toString().startsWith("later") && one[3] === "listed"));
  // Feed takes all there is, as before.
  assert.equal((await pull(morning.cursor)).more, true);
});

test("S-97 120-4 where Google no longer keeps the place that Feed and a wait stand at, each goes on by itself: Feed gets all that came, whoever asks first", async t => {
  const { world, answer } = mailThings(), home = await mkdtemp(join(tmpdir(), "mail-stream-")), stream = { home, connection_id: randomUUID(), integration_id: "gmail", marker: "as signed in" };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at(0)) });
  t.after(() => rm(home, { recursive: true, force: true }));
  const provider = createGmailProvider({ accessToken: "fixture", scope: "in:inbox", getNowMs: () => Date.parse(at(20_000)), fetchImpl: async (url, init) => await answer(url, { method: "GET", headers: init?.headers as Record<string, string>, body: "" }) });
  const take = async (by: string, cursor: unknown, since?: string, own = false) => {
    const { result } = await takeMessages(stream, { cursor, by, own }, async from => {
      const synced = await provider.sync({ cursor: from, ...(since ? { since } : {}) }, connectorControl());
      return { receipt_id: randomUUID(), driver_id: "gmail", started_at: "", completed_at: "", result: synced.ok ? { ok: true, mode: "live", cursor_after: synced.cursor, ...(synced.more ? { more: true } : {}), events: synced.items.map(({ externalId, message, occurredAt }) => ({ raw_event_id: externalId, provider_dedupe_id: externalId, occurred_at: occurredAt ?? null, observed_at: "", payload: {}, ...(message ? { message } : {}) })) } : { ok: false, mode: "live", failure: synced.failure, message: synced.message } } as ConnectorPullReceipt;
    });
    return result.ok ? { told: result.events.length, cursor: result.cursor_after } : result.failure;
  };
  world.come(letter("a", -600));
  const feed = await take("feed", null) as { cursor: unknown };
  world.come(...Array.from({ length: 30 }, (_, n) => letter(`n${n}`, 400 * n)));
  world.kept_from = 1_000;
  t.mock.timers.tick(600_000);
  assert.equal(await take("wait", feed.cursor, at(11_000)), "stale_history");
  assert.equal((await take("wait", null, at(11_000), true) as { told: number }).told, 2);
  assert.equal((await take("feed", feed.cursor) as { told: number }).told, 31);
});

test("S-97 120-4 Outlook lists its newest mail each time, back to where somebody began to wait", async t => {
  const { world, answer } = mailThings(), home = await catalogHome(t);
  home.answer(answer);
  const source = await home.source("outlook"), said = (messages: readonly (ConnectorMessage | undefined)[]) => messages.map(message => message && [message.kind, message.id, message.revision, message.listed]);
  world.come(letter("a", -600), letter("b", -2, { thread: "AAQk/b+c=" }));
  const begun = await source.told(null, at(-3));
  assert.deepEqual(said(begun.messages), [["outlook_conversation", "AAQk/b+c=", "b", true], ["outlook_conversation", "a", "a", true]]);
  world.come(...Array.from({ length: 70 }, (_, n) => letter(`n${n}`, n)));
  assert.equal((await source.told(null, at(-3))).messages.length, 50);
  assert.deepEqual((await source.told(later(begun.cursor))).messages.slice(0, 2).map(message => message?.id), ["n69", "n68"]);
});

test("S-97 120-4 what stands on a list is news once: not what was there as somebody began to wait, and also when it shows up after something later", async () => {
  const kind: ServiceKind = { plugin_uuid: "p", integration_id: "mail", service: "Mail", kind: "letter", use: { service_id: "mail", methods: ["token"] } };
  let clock = Date.parse(at(0)), list: readonly (readonly [string, number, string?, string?])[] = [], listed = true, failure: string | undefined;
  const services = { async pull() { return { result: failure ? { ok: false, failure } : { ok: true, cursor_after: clock, events: list.map(([id, minutes, revision = id, state]) => ({ raw_event_id: id, occurred_at: at(minutes), message: { kind: "letter", id, revision, ...(state ? { state } : {}), ...(listed ? { listed } : {}) } })) } }; } } as unknown as ServiceMessages;
  let from: HearsFrom = { integration_id: "mail", connection_id: "a", cursor: null, first: true, since: at(0), began: at(0) };
  const hear = async (minutes: number, ...now: typeof list) => { clock = Date.parse(at(minutes)); list = now; const heard = await hearOf(services, {} as never, kind, from, "wait", () => new Date(clock), new AbortController().signal); from = heard.from; return heard.messages.map(({ id, revision }) => id === revision ? id : `${id}:${revision}`); };
  const before = [["old", -5_000], ["just-before", -10]] as const;
  assert.deepEqual(await hear(1, ["new", 0.5], ...before), ["new"]);
  assert.deepEqual(await hear(3, ["fast", 2.5], ["new", 0.5], ...before), ["fast"]);
  // Dated before the last that was told, and even before the wait: it was not there then.
  assert.deepEqual(await hear(5, ["fast", 2.5], ["slow", 2], ["new", 0.5], ["held", -5], ...before), ["slow", "held"]);
  assert.deepEqual(await hear(7, ["fast", 2.5, "again"], ["slow", 2], ["held", -5], ...before, ["older", -6_000]), ["fast:again"]);
  assert.deepEqual(await hear(8, ["slow", 2, "slow", "read"], ["slow", 2]), ["slow"], "where it stands by now is news too");
  // The place is lost a week later: what was told of is not told again, and last year's mail is none.
  failure = "stale_history"; assert.deepEqual(await hear(10_000), []); failure = undefined;
  assert.deepEqual([from.cursor, from.first, from.since], [null, true, new Date(at(8)).toISOString()]);
  assert.deepEqual(await hear(10_001, ["week", 9_000], ["unseen", 6], ["fast", 2.5, "again"], ["slow", 2], ...before, ["older", -6_000]), ["week", "unseen"]);
  // What just happened needs no list: one that is back where it was is told of again. An old one that is moved into the inbox is none that came.
  listed = false;
  assert.deepEqual(await hear(10_003, ["moved", -5_000], ["week", 9_000], ["late", 3]), ["week", "late"]);
  assert.equal(Object.keys(from.known!).length, 1, "no more is kept than of the last day");
});

test("S-97 120-4 a mail conversation reads as its latest mails, each in its writer's name and set in, with the account its id names", { timeout: 120_000 }, async t => {
  const { world, answer } = mailThings(), f = await openTestHome(t), project = await f.createProject("场地", []), client = f.host.actionClient(project.reference), OUTLOOK = servicePluginOf("outlook"), GMAIL = servicePluginOf("gmail");
  const person = async (): Promise<ActionCallContext> => { const own = await f.host.localPersonContext(project.reference); return { ...own, permissions: [...own.permissions, "connections:use"] }; };
  await client.invoke(await person(), partitionPluginActions.set, { changes: [OUTLOOK, GMAIL].map(plugin_id => ({ plugin_id, enabled: true })) });
  const gmail = await (await mailbox(t, f.home, "http://127.0.0.1:4179")).authorize(), { connection_id: outlook } = withConnectorConnections(f.home, store => store.createToken({ serviceId: "outlook", displayName: "Work", token: "fixture-token-outlook" }));
  oauthNetwork(t, answer);
  world.come(...Array.from({ length: 9 }, (_, n) => letter(`t${n}`, n, { thread: "t0", body: n === 8 ? "报价 4800 元。\n\n- 2027-01-05 李 <li@corner.example>: \n    同意" : `第 ${n} 封` })), letter("x", 3));
  const read = async (plugin_id: string, capability_id: string, account: string, name: string) => await client.invoke(await person(), { capability_id, provider_id: plugin_id }, { subject_id: serviceSubjectId(account, name) }) as ActionSubjectContext;
  for (const [plugin_id, capability_id, account] of [[GMAIL, "gmail.thread.context", gmail], [OUTLOOK, "outlook.conversation.context", outlook]] as const) {
    const { title, revision, content, subject } = await read(plugin_id, capability_id, account, "t0");
    assert.deepEqual([title, revision, subject.id], ["场地", "t8", `${account}:t0`], capability_id);
    assert.match(content, /^Mail conversation: 场地\n\n1 earlier ones are not here\.\n\n- 2026-12-28T01:01:00/u, capability_id);
    assert.deepEqual(content.split("\n").filter(row => row.startsWith("- ")).length, 8, "nobody writes as if somebody else had");
    await assert.rejects(read(plugin_id, capability_id, account, "nobody"), { code: "service.not_found" }, capability_id);
  }
  // What the person writes is part of it and no answer; what was never sent or was thrown away is none of it; one that is too large says so.
  world.come(letter("big", 10, { thread: "t0", body: "附上全部图纸。", large: true }), letter("mine", 11, { thread: "t0", in: "SENT", body: "能开发票吗？" }), ...(["DRAFT", "TRASH", "SPAM"] as const).map((kept, n) => letter(kept, 12 + n, { thread: "t0", in: kept, body: `${kept} 同意 5000 元` })), letter("own", 20, { in: "SENT" }));
  for (const [plugin_id, capability_id, account] of [[GMAIL, "gmail.thread.context", gmail], [OUTLOOK, "outlook.conversation.context", outlook]] as const) {
    const { revision, content } = await read(plugin_id, capability_id, account, "t0");
    assert.deepEqual([revision, content.includes("能开发票吗？"), /DRAFT|TRASH|SPAM/u.test(content), content.includes("3 earlier ones are not here.")], ["big", true, false, true], capability_id);
    assert.match(content, /wang@venue\.example>? \(not all of it could be read here\): \n    附上全部图纸。/u, capability_id);
    assert.equal((await read(plugin_id, capability_id, account, "own")).revision, "none", capability_id);
  }
  // Google says with a 403 as well that it was asked too often, which is no permission that is missing.
  oauthNetwork(t, () => Response.json({ error: { code: 403, errors: [{ domain: "usageLimits", reason: "userRateLimitExceeded" }] } }, { status: 403 }));
  await assert.rejects(read(GMAIL, "gmail.thread.context", gmail, "t0"), { code: "service.rate_limited" });
});
