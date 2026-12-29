import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { type AcceptanceReadResult, type AcceptanceSubject, type AcceptanceView, ACCEPTANCE_PROVIDER_ID, acceptanceActions, acceptanceRequestId } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { WORKFLOWS_PLUGIN_ID, workflowsActions } from "@molis-ai/molis-work-plugin-workflows";
import { shellCardRequest, shellPageRead, WebSessions } from "@molis-ai/molis-work-host-base";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { TRUSTED_REVIEW_OWNER_INPUT_SCHEMA } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { commitProjectReview, projectReviewForSystemWrite } from "../apps/local-host/dist/project-review-commands.js";
import { bindTeamAi } from "../apps/local-host/dist/team-ai.js";
import { accountReplicaHome, accountSpace, bindTeamCatalogAuthority, prepareAccountReplicaHome } from "../apps/local-host/dist/team-spaces.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { deskAction, deskRef, deskStep, DESK_PROVIDER } from "./fixtures/workflows-home.js";

// In a team's space the person's decision is a vote, wherever in their own workbench they make it: the approval dialog, the acceptance column, the
// line, and the platform's own cards over a plugin page (B-1). A command line, an external tool or what a plugin's page asks itself casts none.

const TEAM = "team-1", NO_VOTE = "workbench.project.error.workbench-vote";
type Answer<T> = { status: number; body: T & { text_key?: string } };

async function teamSpace(t: TestContext, plugins: string[] = [], desk: ActionDefinition[] = []) {
  const before = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.invalid";
  t.after(() => { if (before === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN; else process.env.MOLIS_WORK_SYNC_ORIGIN = before; });
  const ballots: { choice: string; team: string | null }[] = [], real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://sync.invalid/")) return real(input, init);
    assert.equal(new URL(String(input)).pathname, "/v1/team/approvals/vote");
    ballots.push({ choice: (JSON.parse(String(init!.body)) as { choice: string }).choice, team: new Headers(init!.headers).get("x-molis-team-id") });
    return Response.json({ userId: "alice", votes: account.votes });
  });
  // `onToken` runs while a vote is on its way: after the decision was asked for, before anything is sent.
  const account = { current: true, votes: 1, onToken: undefined as (() => Promise<void>) | undefined };
  const lease = { userId: "alice", authOrigin: "https://auth.invalid", applicationId: "work", signal: new AbortController().signal,
    assertCurrent() { if (!account.current) throw new Error("another account"); }, accessToken: async () => { await account.onToken?.(); return "token"; } };
  // Her own space and the team's in one installation, as signing in leaves them; the team's rights and her models are read from there.
  const installation = await realpath(await mkdtemp(join(tmpdir(), "team-vote-")));
  const projectAccess: TeamSpaceStatus["projectAccess"][number][] = [];
  let runtime: Awaited<ReturnType<typeof serveHomeRuntime>> | undefined;
  try {
    const [, home] = [undefined, TEAM].map(teamId => {
      const space = accountSpace(lease as never, teamId), directory = accountReplicaHome(installation, lease as never, space);
      prepareAccountReplicaHome(installation, directory);
      ensureStorageSpace(directory, space);
      return directory;
    }) as [string, string];
    const status: TeamSpaceStatus = { teamId: TEAM, role: "MEMBER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false, limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null,
      membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess, abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } };
    t.after(bindTeamCatalogAuthority(home, { assertCurrent() {}, currentStatus: () => status, readStatus: async () => status }));
    t.after(bindTeamAi(home, installation, { lease: lease as never, teamId: TEAM, assertCurrent() {} }));
    runtime = await serveHomeRuntime(t, { homeDirectory: home }, { cloudImLease: lease as never });
  } finally {
    // Node runs these hooks in registration order. The installation includes the Home still used by the server and its background work.
    t.after(async () => {
      if (runtime) assert.deepEqual([runtime.server.listening, runtime.host.lifecycle()], [false, "closed"]);
      await rm(installation, { recursive: true, force: true });
    });
  }
  const f = runtime;
  const project = await f.project("团队项目");
  projectAccess.push({ projectId: project.project_id, role: "manager", responsible: 1, explicitRole: "manager", deleted: 0, epoch: 0, revision: 1 });
  for (const id of plugins.map(builtinPluginUuid)) await addProjectPlugin(f.web, project.project_id, id);
  const reached: string[] = [];
  if (desk.length) {
    const off = f.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: desk,
      handlers: desk.map(definition => ({ ...definition, handle: async () => { reached.push(definition.capability_id); return { note: "ok" }; } })) });
    t.after(() => { off(); });
  }

  const opened = await fetch(f.origin), proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await opened.text())![1]!;
  const session = { cookie: opened.headers.getSetCookie().map(value => value.split(";")[0]).join("; "), "x-molis-work-page-session": proof };
  const at = (path: string) => `/projects/${project.project_id}/api/${path}`;
  const answer = async <T>(response: Response): Promise<Answer<T>> => ({ status: response.status, body: await response.json() as T & { text_key?: string } });
  /** The person's own workbench page, and the same request with only the control credential a command line has. */
  const post = async <T = unknown>(path: string, body: unknown, more: Record<string, string> = {}) => answer<T>(await f.request(at(path), { method: "POST", authorized: false, headers: { ...session, ...more }, body }));
  const outside = async <T = unknown>(path: string, body: unknown, more: Record<string, string> = {}) => answer<T>(await f.request(at(path), { method: "POST", headers: more, body }));
  const get = async <T>(path: string) => (await answer<T>(await f.request(at(path), { authorized: false, headers: session }))).body;

  const person = await f.host.localPersonContext(project.reference), client = f.host.actionClient(project.reference);
  const invoke = (caller: ActionCallContext, action: { capability_id: string }, input: unknown) => client.invoke(caller, { capability_id: action.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID } as never, input as never);
  /** A piece of the Assistant's work with two requirements and a delivery to decide on. No model is needed for it to be there. */
  const delivered = async (title: string): Promise<AcceptanceSubject> => {
    await post("assistant/send", { text: title, request_id: randomUUID() });
    const { items } = await get<{ items: { work_id: string; title: string }[] }>("assistant/works"), id = items.find(work => work.title === title)!.work_id;
    const subject = { provider_id: "system.assistant.rules", subject: { kind: "assistant_work", id } };
    await invoke(person, acceptanceActions.set, { subject, requirements: ["r1", "r2"].map(one => ({ id: one, statement: `要求 ${one}`, requires_person: true })) });
    await invoke({ ...person, actor_id: "agent:fixture", audience: "agent", principal: { kind: "assistant" }, acting_for: { provider_id: subject.provider_id, ...subject.subject } } as ActionCallContext, acceptanceActions.deliver, { subject, version: "v1" });
    return subject;
  };
  const read = async (subject: AcceptanceSubject) => (await post<AcceptanceReadResult>("acceptance/read", { subjects: [subject] })).body.views[0]!;
  const standing = async (subject: AcceptanceSubject) => (await read(subject)).requirements.map(item => item.person);
  const accept = (subject: AcceptanceSubject) => ({ subject, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] });
  const line = async (subject: AcceptanceSubject, role: "approve" | "revise") => {
    const { tasks } = (await post<BackgroundTasksReadResult>("mainline/tasks", {})).body, row = tasks.find(one => one.subject.id === subject.subject.id)!;
    return { source: row.source, subject: row.subject, decision: row.decisions.find(one => one.id.startsWith("acceptance:"))!.id, role, ...(role === "revise" ? { note: "还差含税价" } : {}) };
  };
  const workflow = async (title: string, step: unknown, more: object = {}) => {
    const saved = await post<{ workflow: { workflow_id: string } }>(`plugins/${WORKFLOWS_PLUGIN_ID}/workflows`, { title, steps: [step], ...more });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return `workflows/${saved.body.workflow.workflow_id}`;
  };
  /** A page of the workflows plugin as the workbench opens it, and the header the shell names it by. */
  const pluginPage = async () => (await post<{ page_id: string }>("host/plugin-pages", { plugin_id: WORKFLOWS_PLUGIN_ID })).body.page_id;
  return { f, session, project, account, ballots, reached, post, outside, get, delivered, read, standing, accept, line, workflow, pluginPage };
}

const refused = ({ status, body }: Answer<unknown>) => [status, body.text_key];

test("S-acceptance-person-decides B-1: a team member's decision in the dialog, the acceptance column and the work line is their vote; a command line, an external tool and a plugin's page cast none and decide nothing", { timeout: 120_000 }, async t => {
  const s = await teamSpace(t, ["workflows"]), first = await s.delivered("整理定价对比表"), second = await s.delivered("整理发布清单"), third = await s.delivered("整理截图");
  const lookup = { action: { capability_id: acceptanceActions.decide.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, request_id: acceptanceRequestId(third) };
  const dialog = { reference: (await s.post<{ reference: unknown }>("project-approvals/request", lookup)).body.reference, choice_id: "accept_all" }, onLine = await s.line(first, "approve");

  // Without the workbench page's own proof there is no vote, by any of the doors.
  assert.deepEqual(refused(await s.outside("acceptance/decide", s.accept(first))), [403, NO_VOTE]);
  assert.deepEqual(refused(await s.outside("mainline/tasks/decide", onLine)), [403, NO_VOTE]);
  assert.deepEqual(refused(await s.outside("project-approvals/decide", { ...dialog, request_key: randomUUID() })), [403, NO_VOTE]);
  // Nor for a plugin's page, whichever way it is named: the platform's own cards alone may be asked for over one.
  const page = await s.pluginPage();
  for (const name of ["x-molis-context-page", "x-molis-plugin-page", "x-molis-home-page"]) for (const [path, body] of [["acceptance/decide", s.accept(first)], ["mainline/tasks/decide", onLine], ["project-approvals/decide", { ...dialog, request_key: randomUUID() }]] as const)
    assert.equal((await s.post(path, body, { [name]: page })).status, 403, `${name} ${path}`);
  assert.deepEqual([s.ballots.length, await s.standing(first), await s.standing(third)], [0, ["pending", "pending"], ["pending", "pending"]]);

  const accepted = await s.post<AcceptanceView>("acceptance/decide", s.accept(first));
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(await s.standing(first), ["accepted", "pending"]);
  const rest = await s.post("mainline/tasks/decide", await s.line(first, "approve"));
  assert.equal(rest.status, 200, JSON.stringify(rest.body));
  assert.deepEqual(await s.standing(first), ["accepted", "accepted"]);
  const returned = await s.post("mainline/tasks/decide", await s.line(second, "revise"));
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual((await s.read(second)).requirements.map(item => [item.person, item.decision?.note]), [["returned", "还差含税价"], ["returned", "还差含税价"]]);
  const choice = { ...dialog, request_key: randomUUID() };
  const decided = await s.post("project-approvals/decide", choice);
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  assert.equal((await s.post("project-approvals/decide", choice)).status, 200, "the same request returns its receipt without a second vote");
  assert.deepEqual(await s.standing(third), ["accepted", "accepted"]);
  assert.deepEqual(s.ballots.map(ballot => ballot.team), [TEAM, TEAM, TEAM, TEAM], "each was the person's vote in the team");
});

test("S-acceptance-person-decides B-1: in a team's space the person's press on the platform's own send card and on the card for work that runs by itself is their vote too, and only the workbench page's", { timeout: 120_000 }, async t => {
  const LEAFLET = deskAction("leaflet", [], { effect: "external_send" }), NOTE = deskAction("note", [], { scheduling: "concurrent" });
  const other = deskAction("invitation", [], { effect: "external_send" });
  const s = await teamSpace(t, ["workflows"], [LEAFLET, NOTE, other]), plugin = `plugins/${WORKFLOWS_PLUGIN_ID}`, over = { "x-molis-context-page": await s.pluginPage() };

  const { run } = (await s.post<{ run: { run_id: string } }>(`${plugin}/${await s.workflow("发传单", { ...deskStep(LEAFLET), step_id: "step-send1" })}/runs`, {})).body, running = `${plugin}/workflows/runs/${run.run_id}`;
  const state = async () => (await s.get<{ run: { state: string } }>(running)).run.state;
  for (let left = 200; await state() === "running" && left; left--) await new Promise(resolve => setTimeout(resolve, 25));
  const letter = { action: workflowsActions.send.capability_id, request_id: `${run.run_id}:step-send1` };
  const shown = (await s.post<{ sends: unknown; input: unknown }>("host/plugin-page-send", { operation: "read", ...letter }, over)).body;
  const pending = async (reference: unknown) => {
    const reread = await s.post<{ decision?: unknown }>("project-approvals/request", { reference });
    assert.equal(reread.status, 200, JSON.stringify(reread.body));
    assert.equal(reread.body.decision, undefined, "the original request has no committed decision");
  };
  const ordinary = async (card: typeof letter, choice_id: string, refusal: string, draft?: object) => {
    const offer = await s.post<{ reference: unknown }>("project-approvals/request", {
      action: { capability_id: card.action, provider_id: WORKFLOWS_PLUGIN_ID }, request_id: card.request_id, draft,
    });
    assert.equal(offer.status, 200);
    const { reference } = offer.body;
    assert.deepEqual(refused(await s.post("project-approvals/decide", { reference, choice_id, request_key: randomUUID() })), [403, refusal]);
    await pending(reference);
    return reference;
  };
  const letterRef = await ordinary(letter, "send", "workbench.project.error.send-card-only", { input: shown.input });
  assert.equal(await state(), "waiting");
  assert.equal(s.ballots.length, 0);
  const send = () => ({ operation: "send", ...letter, sends: shown.sends, input: shown.input, request_key: randomUUID() });
  assert.deepEqual(refused(await s.post("host/plugin-page-send", { ...send(), sends: deskRef(other) }, over)), [409, "workbench.project.error.review-changed"]);
  assert.equal(await state(), "waiting");
  assert.equal((await s.outside("host/plugin-page-send", send(), over)).status, 403);
  assert.equal(s.ballots.length, 0);
  await pending(letterRef);
  assert.deepEqual(s.reached, []);
  const sent = await s.post("host/plugin-page-send", send(), over);
  assert.deepEqual([sent.status, sent.body], [200, { decided: true }]);
  assert.deepEqual(s.ballots.map(ballot => ballot.team), [TEAM]);

  assert.deepEqual(s.reached, [LEAFLET.capability_id]);
  const daily = `${plugin}/${await s.workflow("早上记一笔", deskStep(NOTE), { start: { time: { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null } } })}`;
  const grant = { action: workflowsActions.autoOpen.capability_id, request_id: `${(await s.get<{ request: string }>(`${daily}/auto`)).request}:skip:do` };
  const allow = { operation: "allow", ...grant, shown: (await s.post<{ shown: unknown }>("host/plugin-page-grant", { operation: "read", ...grant }, over)).body.shown };
  await ordinary(grant, "open", "workbench.project.error.grant-card-only");
  assert.notEqual((await s.get<{ auto?: { on: boolean } }>(daily)).auto?.on, true);
  assert.equal((await s.outside("host/plugin-page-grant", { ...allow, request_key: randomUUID() }, over)).status, 403);
  assert.equal(s.ballots.length, 1);
  const allowed = await s.post("host/plugin-page-grant", { ...allow, request_key: randomUUID() }, over);
  assert.deepEqual([allowed.status, allowed.body], [200, { decided: true }]);
  assert.deepEqual(s.ballots.map(ballot => ballot.team), [TEAM, TEAM]);
  assert.equal((await s.get<{ auto?: { on: boolean } }>(daily)).auto?.on, true);
});

test("S-acceptance-person-decides B-1: a valid first vote remains pending until the team reports two, and replay does not apply the decision again", async t => {
  const s = await teamSpace(t);
  const reader: ActionDefinition = { capability_id: "fixture.desk.review", operation: "query",
    action: { title: "Read note", description: "Read the pending note", kind: "query", effect: "read", scope: "project", audiences: ["user"],
      permissions: [], subject_kinds: ["note"], input_schema: TRUSTED_REVIEW_OWNER_INPUT_SCHEMA } };
  const save = deskAction("save", [], { subject_kinds: ["note"], requires_trusted_decision: true, trusted_decision_request: { capability_id: reader.capability_id } });
  let applied = 0, minimum = 2;
  const off = s.f.host.actionRegistry(s.project.reference).registerProvider({
    provider: { provider_id: DESK_PROVIDER, title: "台面", kind: "system" }, definitions: [reader, save],
    handlers: [
      { ...reader, handle: () => ({ target: { subject: { kind: "note", id: "note1" }, version: "1" },
        request: { summary: "存入团队纪要", requirements: [], approver: { kind: "person", minimum_people: minimum },
          choices: [{ id: "accept", label: { literal: "同意" }, availability: { available: true }, accepts: [], returns: [] }], expires_at: null },
        commands: { accept: { title: "纪要" } } }) },
      { ...save, async handle(caller) {
        await caller.beforeEffect();
        const bound = projectReviewForSystemWrite(caller, s.project.project_id, DESK_PROVIDER);
        await s.f.host.withProject(s.project.reference, ({ store }) => store.db.transaction(() => {
          commitProjectReview(store.db, bound.held, () => caller.assert_authority_current?.());
        }).immediate());
        bound.submit();
        applied++;
        return { note: "ok" };
      } },
    ],
  });
  t.after(() => { off(); });
  const read = () => s.post<{ reference: unknown; decision?: unknown; approver: { minimum_people: number } }>("project-approvals/request", { action: deskRef(save), request_id: "note1" });
  for (minimum of [0, -1, 1.5]) assert.notEqual((await read()).status, 200);
  minimum = 2;
  const offered = await read();
  assert.equal(offered.status, 200, JSON.stringify(offered.body));
  const command = { reference: offered.body.reference, choice_id: "accept", request_key: randomUUID() };
  const decide = () => s.post("project-approvals/decide", command);
  assert.deepEqual(refused(await decide()), [409, "workbench.project.error.votes-pending"]);
  assert.deepEqual([s.ballots.length, applied, (await read()).body.decision], [1, 0, undefined]);
  minimum = 3;
  assert.deepEqual(refused(await decide()), [409, "workbench.project.error.review-changed"]);
  assert.equal(s.ballots.length, 1);
  minimum = 2;
  s.account.votes = 2;
  const result = await decide();
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal((await decide()).status, 200);
  assert.deepEqual([s.ballots.length, applied, (await read()).body.approver.minimum_people], [2, 1, 2]);
});

test("S-acceptance-person-decides B-1: signing out of the page or changing the account while the vote is on its way casts none and decides nothing", { timeout: 120_000 }, async t => {
  const s = await teamSpace(t), subject = await s.delivered("整理定价对比表");
  const changed = async (change: () => Promise<void> | void) => {
    s.account.onToken = async () => { s.account.onToken = undefined; await change(); };
    const answer = await s.post("mainline/tasks/decide", await s.line(subject, "approve")).catch(error => ({ status: 0, body: String(error) }));
    assert.equal(s.account.onToken, undefined, "the vote was on its way");
    s.account.current = true;
    assert.notEqual(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(s.ballots.length, 0);
  };
  await changed(() => { s.account.current = false; });
  assert.deepEqual(await s.standing(subject), ["pending", "pending"]);
  await changed(async () => { assert.equal((await s.f.request("/api/web-session", { method: "DELETE", authorized: false, headers: s.session })).status < 300, true); });
  const person = await s.f.host.localPersonContext(s.project.reference);
  const { views } = await s.f.host.actionClient(s.project.reference).invoke(person, { capability_id: acceptanceActions.read.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID } as never, { subjects: [subject] } as never) as AcceptanceReadResult;
  assert.deepEqual(views[0]!.requirements.map(item => item.person), ["pending", "pending"]);
});

test("S-acceptance-person-decides B-1: the workbench page's own request and its card over a plugin page are told apart; neither passes for the other, nor does a plugin's page, another site or a request without the page's proof", t => {
  const origin = "http://127.0.0.1:4000", sessions = new WebSessions("home"), control = "control";
  t.after(() => sessions.close());
  const bound = (headers: Record<string, string>, method = "GET", response?: ServerResponse) => {
    const request = Object.assign(new IncomingMessage(new Socket()), { method, url: "/", headers: { host: "127.0.0.1:4000", ...headers } });
    sessions.bind(request, control, response);
    return request;
  };
  const response = new ServerResponse(new IncomingMessage(new Socket())), opened = bound({}, "GET", response);
  const page = { cookie: String(response.getHeader("set-cookie")).split(";")[0]!, "x-molis-work-page-session": sessions.pageToken(opened), origin };
  const passes = (headers: Record<string, string>) => { const request = bound(headers, "POST"); return [shellPageRead(request, origin), shellCardRequest(request, origin)]; };
  assert.deepEqual(passes(page), [true, false]);
  assert.deepEqual(passes({ ...page, "x-molis-context-page": "p" }), [false, true]);
  const refused: Record<string, string>[] = [{ "x-molis-plugin-page": "p" }, { "x-molis-home-page": "p" }, { origin: "http://127.0.0.1:5000" }, { "sec-fetch-site": "cross-site" }, { "x-molis-work-page-session": "another" }];
  const cards: Record<string, string>[] = [{}, { "x-molis-context-page": "p" }];
  for (const more of refused) for (const card of cards) assert.deepEqual(passes({ ...page, ...card, ...more }), [false, false], JSON.stringify({ ...card, ...more }));
});
