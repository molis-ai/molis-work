import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { bindStandaloneReviewActions, homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { completeApiOAuth, startApiOAuth } from "@molis-ai/molis-work-service-connectors";
import { trustedReviewActions } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { deskAction, deskRef, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

// S-plugin-send-card (docs/system/security-invariants/S-plugin-send-card.md), the Host's half: a plugin's command that sends (`trusted_send`) is
// decided on the platform's own card alone, for exactly what that card showed. Every refusal below asserts that nothing left this computer.
/** Another action that sends, which nothing here asks for. */
const LEAFLET = deskAction("leaflet", [], { effect: "external_send" });
const LETTER = { to: "an@example.com", subject: "周六提醒", text: "还剩 12 个位子。" };

async function waiting(t: TestContext, boxes: readonly string[], more: { readonly after?: object; readonly answers?: () => Promise<void> } = {}) {
  const s = await openWorkflowsHome(t, { targets: [deskAction("note", []), LEAFLET] });
  await homeIntegrationRegistry(s.home);
  const origin = "http://127.0.0.1:4173", connect = async (email: string) => {
    const ask = async (connectionId?: string) => {
      const start = await startApiOAuth(s.home, { serviceId: "gmail", displayName: email, origin, ...(connectionId ? { connectionId, clientId: "", additionalScopes: ["https://www.googleapis.com/auth/gmail.send"] } : { clientId: "app", clientSecret: "secret" }) });
      const params = new URL(start.authorization_url).searchParams, scope = params.get("scope") ?? "";
      await completeApiOAuth(s.home, { origin, state: params.get("state")!, code: "code" }, async url => Response.json(String(url).endsWith("/token")
        ? { access_token: "access-" + email, refresh_token: "refresh", expires_in: 3600, scope } : { id: email, sub: email, email }));
      return start.connection_id;
    };
    return ask(await ask());
  };
  const accounts: string[] = [];
  for (const email of boxes) accounts.push(await connect(email));
  const sent: { readonly from: string; readonly letter: string }[] = [];
  oauthNetwork(t, async (_url, init) => { sent.push({ from: init.headers.authorization!, letter: Buffer.from((JSON.parse(init.body) as { raw: string }).raw, "base64url").toString() }); await more.answers?.(); return Response.json({ id: "m", threadId: "t" }); });
  const found = (await s.client.discover(await s.host.localPersonContext(s.project.reference))).find(view => view.capability_id === "gmail.message.send")!, gmail = { capability_id: found.capability_id, provider_id: found.provider.provider_id };
  const step = { step_id: "step-send1", type: "ability", title: "发信", group: "Gmail", action: gmail, input: Object.fromEntries(Object.entries(LETTER).map(([name, value]) => [name, { value }])) };
  const { workflow_id } = await s.save("提醒", [step, ...(more.after ? [more.after] : [])]), refused = await s.call("POST", `/workflows/${workflow_id}/runs`);
  // The person's accounts are theirs: a plugin of a project uses them only once the person lets that project.
  assert.deepEqual([refused.body.text_key, refused.body.text_args], ["workflows.error.not-connected", { service: "Gmail" }]);
  await s.web.post("/api/settings/personal/cross-space", { enabled: true, project_id: s.projectId, project_enabled: true });
  const run = await s.start(workflow_id);
  assert.equal((await s.settled(run)).run.state, "waiting");
  const asks = { action: w.send.capability_id, request_id: `${run}:step-send1` }, read = async () => (await s.card({ operation: "read", ...asks })).body;
  return { s, run, asks, read, sent, accounts, connect, gmail };
}

test("S-plugin-send-card a letter goes out once, word for word as the card showed it, and only from the account the card named", { timeout: 120_000 }, async t => {
  const c = await waiting(t, ["one@example.com"]), shown = await c.read();
  assert.deepEqual([shown.sends, shown.input, shown.accounts], [c.gmail, LETTER, [{ account: c.accounts[0], label: "one@example.com" }]]);
  // Another mailbox connected while the card was open is never taken instead: the card names one, and a send that names none is refused.
  const other = await c.connect("two@example.com"), send = (input: object, more: object = {}) => c.s.card({ operation: "send", ...c.asks, sends: shown.sends, input, request_key: randomUUID(), ...more });
  assert.equal((await send(LETTER)).body.code, "actions.input_invalid");
  assert.deepEqual((await c.read()).accounts.map((row: { account: string }) => row.account).sort(), [c.accounts[0], other].sort());
  assert.equal(c.sent.length, 0);
  assert.deepEqual((await send({ ...LETTER, text: "我改过的话", account: c.accounts[0] })).body, { decided: true });
  assert.equal((await c.s.settled(c.run)).run.state, "done");
  assert.deepEqual(c.sent.map(one => one.from), ["Bearer access-one@example.com"]);
  assert.equal(Buffer.from(c.sent[0]!.letter.split("\r\n\r\n")[1]!, "base64").toString(), "我改过的话");
});

test("C-08 S-plugin-send-card leaving the page while a letter is on its way neither takes it back nor loses what came of it: it went out once and the run goes on", { timeout: 120_000 }, async t => {
  const answer = Promise.withResolvers<void>(), leaving = new AbortController();
  const c = await waiting(t, ["one@example.com"], { answers: () => answer.promise, after: deskStep(deskAction("note", []), "发完再记") }), shown = await c.read();
  const press = c.s.card({ operation: "send", ...c.asks, sends: shown.sends, input: { ...LETTER, account: c.accounts[0] }, request_key: "press" }, undefined, undefined, leaving.signal);
  for (const end = Date.now() + 20_000; !c.sent.length; await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < end, "the letter leaves");
  leaving.abort();
  await assert.rejects(press, { name: "AbortError" });
  await new Promise(resolve => setTimeout(resolve, 100));
  answer.resolve();
  const { run } = await c.s.settled(c.run);
  assert.deepEqual([run.state, run.steps.map(step => step.state), c.sent.length], ["done", ["done", "done"], 1]);
  assert.deepEqual(c.s.reached.map(call => call.title), ["发完再记"]);
});

test("S-plugin-send-card nobody but the platform's card decides a send: not the page, the project's approvals, the command line, another project's page, or a card that showed something else", { timeout: 120_000 }, async t => {
  const c = await waiting(t, ["one@example.com"]), shown = await c.read(), input = { ...LETTER, account: c.accounts[0] }, send = { operation: "send", ...c.asks, sends: shown.sends, input, request_key: "press" };
  for (const headers of [{ "x-molis-plugin-page": "" }, { "x-molis-context-page": "", "x-molis-plugin-page": "" }, {}] as Record<string, string>[])
    for (const body of [send, { operation: "read", ...c.asks }]) assert.equal((await c.s.card(body, headers)).status, 403, JSON.stringify(headers));
  const elsewhere = await c.s.createProject("别处");
  assert.equal((await c.s.card(send, undefined, elsewhere.project_id)).status, 403);
  for (const body of [{ ...send, more: true }, { ...send, operation: "decide" }, { operation: "send", ...c.asks }, { ...send, input: "everything" }]) assert.equal((await c.s.card(body)).body.code, "actions.input_invalid", JSON.stringify(body));
  // The card showed one thing; what would be sent is another.
  assert.equal((await c.s.card({ ...send, sends: { ...c.gmail, capability_id: "gmail.message.search" } })).status !== 200, true);
  assert.equal((await c.s.card({ ...send, sends: deskRef(LEAFLET), input: { title: "传单" } })).body.code, "actions.conflict");
  assert.equal((await c.s.card({ ...send, action: w.stop.capability_id })).status !== 200, true);
  // The plugin's page may read its own request the ordinary way, and still decide nothing by it; a command line, or a model behind it, decides nothing at all.
  const approvals = `/projects/${c.s.projectId}/api/project-approvals`, offer = await c.s.web.post<{ reference: never }>(approvals + "/request", { action: { capability_id: w.send.capability_id, provider_id: WORKFLOWS_PLUGIN_ID }, request_id: c.asks.request_id, draft: { input } });
  const decide = { reference: offer.reference, choice_id: "send", request_key: "press-2" };
  await assert.rejects(c.s.web.post(approvals + "/decide", decide), { code: "actions.forbidden" });
  await assert.rejects(bindStandaloneReviewActions(c.s.host, c.s.project.reference).invoke(trustedReviewActions.decide, decide), { code: "actions.forbidden", text_key: "workbench.project.error.decide-in-workbench" });
  assert.deepEqual([c.sent.length, (await c.s.view(c.run)).run.state], [0, "waiting"]);
});
