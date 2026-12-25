import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { type AcceptanceReadResult, type AcceptanceSubject, type AcceptanceView, ACCEPTANCE_PROVIDER_ID, acceptanceActions } from "@molis-ai/molis-work-contracts/modules/acceptance";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { ensureStorageSpace } from "@molis-ai/molis-work-storage";
import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { bindTeamAi } from "../apps/local-host/dist/team-ai.js";
import { accountReplicaHome, accountSpace, bindTeamCatalogAuthority, prepareAccountReplicaHome } from "../apps/local-host/dist/team-spaces.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// In a team's space the person's decision is a vote, wherever in the workbench they make it: the acceptance column and the work line, not only the
// approval dialog (B-1). A command line, an external tool or a plugin's page casts none.

const TEAM = "team-1";

async function team(t: TestContext) {
  const before = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = "https://sync.invalid";
  t.after(() => { if (before === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN; else process.env.MOLIS_WORK_SYNC_ORIGIN = before; });
  const ballots: { choice: string; team: string | null }[] = [], real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://sync.invalid/")) return real(input, init);
    assert.equal(new URL(String(input)).pathname, "/v1/team/approvals/vote");
    ballots.push({ choice: (JSON.parse(String(init!.body)) as { choice: string }).choice, team: new Headers(init!.headers).get("x-molis-team-id") });
    return Response.json({ userId: "alice", votes: 1 });
  });
  const lease = { userId: "alice", authOrigin: "https://auth.invalid", applicationId: "work", signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => "token" };
  // Her own space and the team's in one installation, as signing in leaves them; the team's rights and her models are read from there.
  const installation = await realpath(await mkdtemp(join(tmpdir(), "team-decision-")));
  t.after(() => rm(installation, { recursive: true, force: true }));
  const [, home] = [undefined, TEAM].map(teamId => {
    const space = accountSpace(lease as never, teamId), directory = accountReplicaHome(installation, lease as never, space);
    prepareAccountReplicaHome(installation, directory);
    ensureStorageSpace(directory, space);
    return directory;
  }) as [string, string];
  const status: TeamSpaceStatus = { teamId: TEAM, role: "MEMBER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false, limitBytes: 1000, usedBytes: 0, planCode: null, creditBalance: null,
    abilities: { createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } };
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() {}, readStatus: async () => status }));
  t.after(bindTeamAi(home, installation, { lease: lease as never, teamId: TEAM, assertCurrent() {} }));
  const f = await serveHomeRuntime(t, { homeDirectory: home }, { cloudImLease: lease as never });
  return { f, ballots };
}

test("a team member accepts and returns from the acceptance column and from the work line; elsewhere nothing is voted", { timeout: 90_000 }, async t => {
  const { f, ballots } = await team(t), project = await f.project("团队项目"), at = (path: string) => `/projects/${project.project_id}/api/${path}`;
  const page = await fetch(f.origin), proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await page.text())![1]!;
  const headers = { cookie: page.headers.getSetCookie().map(value => value.split(";")[0]).join("; "), "x-molis-work-page-session": proof };
  const post = async <T>(path: string, body: unknown, more: Record<string, string> = {}) => {
    const response = await f.request(at(path), { method: "POST", authorized: false, headers: { ...headers, ...more }, body });
    return { status: response.status, body: await response.json() as T & { text_key?: string } };
  };
  const person = await f.host.localPersonContext(project.reference), client = f.host.actionClient(project.reference);
  const invoke = (caller: ActionCallContext, action: { capability_id: string }, input: unknown) => client.invoke(caller, { capability_id: action.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID } as never, input as never);
  // Two pieces of work of the Assistant's, each with two requirements and a delivery to decide on. No model is needed for them to be there.
  const subjects: AcceptanceSubject[] = [];
  for (const title of ["整理定价对比表", "整理发布清单"]) {
    await post("assistant/send", { text: title, request_id: randomUUID() });
    const { items } = await (await f.request(at("assistant/works"))).json() as { items: { work_id: string; title: string }[] }, id = items.find(work => work.title === title)!.work_id;
    const subject = { provider_id: "system.assistant.rules", subject: { kind: "assistant_work", id } };
    subjects.push(subject);
    await invoke(person, acceptanceActions.set, { subject, requirements: ["r1", "r2"].map(one => ({ id: one, statement: `要求 ${one}`, requires_person: true })) });
    await invoke({ ...person, actor_id: "agent:fixture", audience: "agent", principal: { kind: "assistant" }, acting_for: { provider_id: subject.provider_id, ...subject.subject } } as ActionCallContext, acceptanceActions.deliver, { subject, version: "v1" });
  }
  const standing = async (subject: AcceptanceSubject) => (await post<AcceptanceReadResult>("acceptance/read", { subjects: [subject] })).body.views[0]!.requirements.map(item => item.person);
  const onLine = async (subject: AcceptanceSubject, role: "approve" | "revise") => {
    const { tasks } = (await post<BackgroundTasksReadResult>("mainline/tasks", {})).body, row = tasks.find(one => one.subject.id === subject.subject.id)!;
    return post("mainline/tasks/decide", { source: row.source, subject: row.subject, decision: row.decisions.find(one => one.id.startsWith("acceptance:"))!.id, role, ...(role === "revise" ? { note: "还差含税价" } : {}) });
  };
  const [first, second] = subjects as [AcceptanceSubject, AcceptanceSubject];

  // The same request without the workbench page's own proof is no vote, and decides nothing.
  const outside = await f.request(at("acceptance/decide"), { method: "POST", body: { subject: first, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] } });
  assert.deepEqual([outside.status, (await outside.json() as { text_key?: string }).text_key], [403, "workbench.project.error.workbench-vote"]);
  assert.deepEqual([ballots.length, await standing(first)], [0, ["pending", "pending"]]);

  const accepted = await post<AcceptanceView>("acceptance/decide", { subject: first, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.deepEqual(await standing(first), ["accepted", "pending"]);
  const rest = await onLine(first, "approve");
  assert.equal(rest.status, 200, JSON.stringify(rest.body));
  assert.deepEqual(await standing(first), ["accepted", "accepted"]);
  const returned = await onLine(second, "revise");
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual((await post<AcceptanceReadResult>("acceptance/read", { subjects: [second] })).body.views[0]!.requirements.map(item => [item.person, item.decision?.note]), [["returned", "还差含税价"], ["returned", "还差含税价"]]);
  assert.deepEqual(ballots.map(ballot => ballot.team), [TEAM, TEAM, TEAM], "each was the person's vote in the team");
});
