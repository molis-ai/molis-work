/** S-97 (120-4): what an outside service tells of is pulled for who waits for it, once for all, with an account each of them may use, and only what its plugin declares. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext, type ActionProvider, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { accountSources, accountToHear, pullMessages, resolveActionAccount, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { startFixture } from "./fixtures/integration-plugins.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";
import { mentionReader, TRACKER, trackerManifest, trackerPlugin, TRACKER_ORIGIN } from "./fixtures/tracker-service.js";

const FEED = "3e5e7162-8fb7-4112-b9b8-881f3babe2dc";

/** A Home with the tracker on and its accounts; `answer` is what the service says. */
async function tracker(t: TestContext) {
  const { home } = await openTestHome(t), registry = await homeIntegrationRegistry(home), project_id = "project", mentions: { id: string; text: string; at: string }[] = [];
  await startFixture(registry, trackerPlugin(), project_id);
  const s = { status: 200, ticket: "open", during: undefined as (() => void | Promise<void>) | undefined };
  const sent = oauthNetwork(t, async (url, { signal }) => {
    await s.during?.();
    signal?.throwIfAborted();
    const at = new URL(url), since = at.searchParams.get("since");
    return Response.json(s.status !== 200 ? {} : since === null ? { state: s.ticket, at: "2027-01-04T01:00:00Z" } : mentions.slice(Number(since)), { status: s.status });
  });
  const sign = (displayName: string) => withConnectorConnections(home, store => store.createToken({ serviceId: "tracker", displayName, token: `key-of-${displayName}` })).connection_id;
  const options = { home, partitionId: project_id, registry: async () => registry }, sources = accountSources(options), live = { current() {}, beforeEffect: async () => {}, retainProvider() {} };
  const target = { plugin_id: FEED, install_id: "feed", slot_id: "account", service_id: "tracker", record_key: "source-1", project_id };
  return { home, s, sent, mentions, sign, sources, project_id,
    bind: (connection_id: string) => withConnectorConnections(home, store => store.bind({ scopeId: pluginBindingScope(target), pluginId: FEED, slotId: "account", serviceId: "tracker", connectionId: connection_id })),
    feed: (cursor: unknown, integration_id = "tracker") => sources.pull(target as never, { integration_id, cursor } as never, { ...live, signal: new AbortController().signal } as never),
    wait: (connection_id: string, cursor: unknown, { may = () => {}, first, ticket, signal = new AbortController().signal }: { may?: () => void; first?: true; ticket?: string; signal?: AbortSignal } = {}) =>
      pullMessages(options, { integration_id: ticket ? "tracker-ticket" : "tracker", service_id: "tracker", connection_id, partitionId: project_id, ...(ticket ? { settings: { target: ticket } } : {}) }, { cursor, by: "wait", since: at, ...(first ? { first } : {}) }, { signal, may }) };
}
const told = ({ result }: ConnectorPullReceipt) => result.ok ? result.events.map(({ message }) => message) : result.failure;
const made = (id: string) => ({ kind: "tracker_mention", id, what: "made" });
const at = "2027-01-04T01:00:00Z";

test("S-97 120-4 a plugin's source and a wait that hear of the same with one account are one request to the service, and with another account it is asked apart", { timeout: 120_000 }, async t => {
  const r = await tracker(t), work = r.sign("work"), own = r.sign("own");
  r.bind(work);
  r.mentions.push({ id: "M-1", text: "合同", at });
  const first = await r.wait(work, null, { first: true });
  assert.deepEqual([told(first), r.sent], [[made("M-1")], [`${TRACKER_ORIGIN}/mentions?since=0`]]);
  const from = first.result.cursor_after;
  r.mentions.push({ id: "M-2", text: "发票", at });
  assert.deepEqual([told(await r.wait(work, from)), told(await r.feed(from)), r.sent.length], [[made("M-2")], [made("M-2")], 2]);
  assert.deepEqual([told(await r.wait(own, from)), r.sent.length], [[made("M-2")], 3]);
  // The plugin has the event as the provider gave it, and no account of whoever asked.
  const { result } = await r.feed(from);
  assert.ok(result.ok);
  assert.deepEqual([(result.events[0]!.payload as { title: string }).title, JSON.stringify(result).includes(work)], ["发票", false]);
});

test("S-97 C-09 120-4 a wait has the service asked only while its account may be used: not before, nothing is handed over that came back after, and one given up breaks the request off", { timeout: 120_000 }, async t => {
  const r = await tracker(t), account = r.sign("work"), no = () => { throw new ActionError("service.forbidden", "no", { text_key: "common.service.forbidden" }); };
  r.mentions.push({ id: "M-1", text: "合同", at });
  await assert.rejects(r.wait(account, { told: 0 }, { may: no }), { code: "service.forbidden" });
  assert.deepEqual(r.sent, []);
  let may = true;
  r.s.during = () => { may = false; };
  await assert.rejects(r.wait(account, { told: 0 }, { may: () => { if (!may) no(); } }), { code: "service.forbidden" });
  assert.equal(r.sent.length, 1);
  const given_up = new AbortController();
  r.s.during = () => { given_up.abort(); };
  await assert.rejects(r.wait(account, { told: 0 }, { signal: given_up.signal }), { name: "AbortError" });
  // The next one asks for itself.
  r.s.during = undefined;
  assert.deepEqual(told(await r.wait(account, { told: 0 })), [made("M-1")]);
  // Let go of while it is asked, or before: it is no answer that nothing is new.
  r.s.during = () => { withConnectorConnections(r.home, store => store.disconnect(account)); };
  await assert.rejects(r.wait(account, { told: 1 }), { code: "connector.request.changed" });
  r.s.during = undefined;
  assert.equal(told(await r.wait(account, { told: 1 })), "needs_auth");
});

test("S-97 120-4 where one thing stands is asked about that one alone, and what is only waited for is no source of any plugin", { timeout: 120_000 }, async t => {
  const r = await tracker(t), account = r.sign("work");
  r.bind(account);
  const first = await r.wait(account, null, { first: true, ticket: "T-1" });
  assert.deepEqual([told(first), r.sent], [[{ kind: "tracker_ticket", id: "T-1", state: "open" }], [`${TRACKER_ORIGIN}/tickets/T-1`]]);
  await assert.rejects(r.feed({ told: 0 }, "tracker-ticket"), { code: "connector.source_pull.integration_unavailable" });
  assert.deepEqual((await r.sources.catalog()).map(one => one.integration_id), ["tracker"]);
  // A word its plugin did not declare is not taken over: what the register keeps of a thing is its plugin's plain word.
  r.s.ticket = "waiting for 张三 to answer";
  await assert.rejects(r.wait(account, first.result.cursor_after, { ticket: "T-1" }), { code: "connector.source_pull.provider_invalid" });
  for (const bad of [[{ kind: "tracker_mention", states: ["not a word"] }], [{ kind: "nobody_reads_it" }], [{ kind: "tracker_mention" }, { kind: "tracker_mention" }], []]) assert.throws(() => parsePluginManifest(trackerManifest(([one]) => [{ ...one!, messages: bad }])), { code: "plugin.declaration_invalid" }, JSON.stringify(bad));
  assert.ok(parsePluginManifest(trackerManifest()));
});

test("S-97 120-4 a thing of a service is read with the account its id names and no other, and heard of with the one the conversation may use", { timeout: 120_000 }, async t => {
  const r = await tracker(t), work = r.sign("work"), own = r.sign("own"), caller = { actor_id: "assistant", audience: "agent", principal: { kind: "assistant" }, project_id: r.project_id, permissions: [] } as unknown as ActionCallContext;
  const provider = { provider_id: TRACKER, plugin_id: TRACKER, kind: "plugin", title: "Tracker" } as unknown as ActionProvider, with_account = (input: object, asking = caller) => resolveActionAccount(r.home, asking, mentionReader.definition, provider, input, undefined, () => undefined).selection!.account;
  assert.deepEqual([with_account({ subject_id: serviceSubjectId(own, "M-1") }), with_account({ subject_id: serviceSubjectId(work, "M-1"), account: work })], [own, work]);
  const refused = (reason: string) => ({ code: `service.${reason}` });
  assert.throws(() => with_account({ subject_id: serviceSubjectId(own, "M-1"), account: work }), refused("account_unavailable"));
  const only_own = { ...caller, account_visible: (id: string) => id === own }, use = mentionReader.definition.action.account!, hears = (account?: string, asking = caller, more: object = {}) => accountToHear(r.home, asking, { ...use, ...more }, TRACKER, undefined, account);
  assert.throws(() => with_account({ subject_id: serviceSubjectId(work, "M-1") }, only_own), refused("account_unavailable"));
  assert.throws(() => hears(), refused("account_choice"));
  assert.deepEqual([hears(own), hears(undefined, only_own)], [own, own]);
  assert.throws(() => hears(work, only_own), refused("account_unavailable"));
  assert.throws(() => hears(own, caller, { methods: ["oauth"] }), refused("method_unsupported"));
  withConnectorConnections(r.home, store => store.disconnect(own));
  assert.throws(() => hears(own), refused("account_unavailable"));
});
