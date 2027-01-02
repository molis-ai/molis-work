import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { askingNobody, bindActionClient, setOffByItself, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { repositoryKey } from "@molis-ai/molis-work-contracts/platform/repository-key";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { gitActions, type GitRemoteOperation } from "@molis-ai/molis-work-plugin-git";
import { AgentReviewQueue, repositoryOfAnswer } from "@molis-ai/molis-work-service-agent-host";
import { actionReviewPermission } from "@molis-ai/molis-work-service-agent-host/testing";
import { pullWrites } from "../plugins/official-integrations/catalog/dist/services/github/pull-writes.js";
import { sendsAhead } from "../apps/local-host/dist/sends-ahead.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { gitHttpServer } from "./fixtures/git-http-server.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("S-push-standing an address names one repository, however it is written, or none", () => {
  for (const address of ["https://github.com/Molis-AI/Work.git", "git@github.com:molis-ai/work.git", "ssh://git@github.com/molis-ai/work", "https://someone:secret@github.com/molis-ai/work/"])
    assert.equal(repositoryKey(address), "github.com/molis-ai/work", address);
  assert.equal(repositoryKey("https://git.example.test:8443/a/B.git"), "git.example.test:8443/a/B", "another port is another server, and case counts elsewhere");
  assert.equal(repositoryKey("http://git.example.test/a/b"), "http://git.example.test/a/b", "plain http is not taken for https");
  for (const address of ["/srv/work.git", "../work", "file:///srv/a/work.git", "ext::sh -c x", "https://github.com/work", "https://github.com/a/../b", "https://github.com/a/b?x=1", "git://github.com/a/b", ""])
    assert.equal(repositoryKey(address), undefined, address);
});

test("S-push-standing opening a pull request may be let for good for one repository from one account, and merging one keeps its own answer", async () => {
  const permissions = testPermissionService(), queue = new AgentReviewQueue({ permissions, decisions: reviewDecisionStorage().store }), project_id = "project", plugin_id = builtinPluginUuid("coding");
  const asked = (id: string, input: object, account = "work") => {
    const { definition } = pullWrites.find(({ definition: one }) => one.capability_id === id)!;
    return actionReviewPermission({ project_id, plugin_id }, { ...definition, provider: { provider_id: "github" } } as unknown as Parameters<typeof actionReviewPermission>[1], account, true, input);
  };
  const work = { owner: "team", repository: "work", title: "One", head: "one", base: "main", body: "" }, create = asked("github.pull.create", work);
  assert.equal(create.lasting?.coverage.place, "github.com/team/work", "the settings page can say which");
  await permissions.setAnswer({ principal: { kind: "human", entry: "workbench" }, project_id }, { scope: create.scope, subjectKey: subjectKeyOf(create.subject), answer: "allow",
    capability: capability.actionOf("github", "github.pull.create", create.action!.object) });
  const answered = async (one: ReturnType<typeof asked>) => await queue.matchRule(one, true) !== undefined;
  assert.equal(await answered(asked("github.pull.create", { ...work, title: "Another", head: "two" })), true);
  assert.deepEqual(await Promise.all([asked("github.pull.create", { ...work, repository: "other" }), asked("github.pull.create", { ...work, owner: "someone" }), asked("github.pull.create", work, "home"),
    asked("github.pull.merge", { owner: "team", repository: "work", number: 1, sha: "a", merge_method: "squash" })].map(answered)), [false, false, false, false], "another repository, another owner, another account and merging are asked");
  assert.equal(asked("github.pull.create", { ...work, owner: undefined }).lasting, undefined, "an input that does not say where offers nothing lasting");
});

test("S-push-standing what the person lets one AI push to for good is one repository: anything else is asked, and taken back it is asked again", { timeout: 150_000 }, async t => {
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("coding")] }), { host, reference, workspaceId: workspace_id } = f, reviews = () => f.agent.agentHost.reviews, served = await gitHttpServer(t, join(f.root, "served"));
  const ours = served.repository("team/work"), other = served.repository("team/other");
  await startProjectPlugins(host, reference);
  const person: ActionCallContext = await host.localPersonContext(reference), as = (caller: Partial<ActionCallContext>) => bindActionClient(host.actionClient(reference), () => ({ ...person, ...caller }));
  const assistant = as({ audience: "agent", principal: { kind: "assistant" } }), coding = as({ audience: "agent", principal: { kind: "plugin", plugin_uuid: builtinPluginUuid("coding") } });
  f.git("remote", "add", "origin", ours.url);
  let made = 0;
  const push = async (client: typeof assistant, operation: GitRemoteOperation = { action: "push", remote: "origin", set_upstream: false }) => {
    await writeFile(join(f.repo, "README.md"), `change ${++made}\n`); f.git("commit", "-q", "-am", `change ${made}`);
    const { revision } = (await as({}).invoke(gitActions.summary, { workspace_id })).summary!;
    return await client.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision, operation }) as { review_id: string; outcome?: string };
  };
  const head = () => f.git("rev-parse", "HEAD").trim(), waits = (id: string) => reviews().receipt(id)?.status === "pending";
  const keep = async (id: string) => (await reviews().readMany([id]))[0]!.decisions.keep ?? [];
  const answer = (id: string, more: object = {}) => reviews().respond({ review_id: id, version: reviews().get(id)!.reference.version, decision: "approve", actor_id: person.actor_id, ...more });
  const withdraw = (id: string) => as({}).invoke(gitActions.withdrawOperation, { review_id: id });

  const first = await push(assistant);
  assert.deepEqual([first.outcome, waits(first.review_id), ours.head(), await keep(first.review_id)], [undefined, true, null, ["permanent"]], "the first one is asked, and may be let for good");
  await answer(first.review_id, { remember: "permanent" });
  assert.equal(ours.head(), head());

  const next = await push(assistant);
  assert.deepEqual([next.outcome, ours.head()], ["succeeded", head()], "to the same repository nobody is asked");
  const { decided_by, source } = reviews().receipt(next.review_id)!;
  assert.deepEqual([decided_by, source?.kind], [person.actor_id, "policy"], "it is on record as the person's standing answer");

  // With nobody there it stands only for the times the person set (`askingNobody`); set off by itself, the card is theirs as ever.
  const scheduled = as({ audience: "agent", principal: { kind: "assistant" }, pieces_of_work: askingNobody([]) }), alone = as({ audience: "agent", principal: { kind: "assistant" }, pieces_of_work: setOffByItself([]) });
  assert.deepEqual([(await push(scheduled)).outcome, ours.head()], ["succeeded", head()]);
  const itself = await push(alone);
  assert.deepEqual([itself.outcome, waits(itself.review_id)], [undefined, true]);
  await withdraw(itself.review_id);
  const unasked = await push(as({ audience: "agent", principal: { kind: "plugin", plugin_uuid: builtinPluginUuid("coding") }, pieces_of_work: askingNobody([]) })), done = ours.head();
  assert.deepEqual([unasked.outcome, waits(unasked.review_id), reviews().receipt(unasked.review_id)?.source?.kind, done === head()], ["denied", false, "policy", false], "not let, it is left undone at once and nobody is asked");

  const pull = await push(assistant, { action: "pull", remote: "origin", branch: "main" } as GitRemoteOperation).catch((error: { code?: string }) => error);
  if ("review_id" in pull) { assert.deepEqual([waits(pull.review_id), await keep(pull.review_id)], [true, []], "a pull is no push"); await withdraw(pull.review_id); }

  const another = await push(coding);
  assert.deepEqual([another.outcome, waits(another.review_id)], [undefined, true], "another AI was let do nothing");
  await withdraw(another.review_id);

  f.git("remote", "set-url", "origin", other.url);
  const elsewhere = await push(assistant);
  assert.deepEqual([elsewhere.outcome, waits(elsewhere.review_id), other.head()], [undefined, true, null], "the same remote now goes to another repository");
  await withdraw(elsewhere.review_id);
  f.git("remote", "set-url", "--add", "origin", ours.url);
  const several = await push(assistant);
  assert.deepEqual([waits(several.review_id), await keep(several.review_id)], [true, []], "one with several addresses is asked every time");
  await withdraw(several.review_id);
  f.git("remote", "remove", "origin"); f.git("remote", "add", "origin", ours.url);

  const { permissions } = f.agent.agentHost.reviews, caller = person, answers = async () => (await permissions.listGrants(caller, {})).items.filter(({ capability }) => capability.includes("prepare-remote-operation"));
  const [grant, ...more] = await answers();
  assert.deepEqual([grant!.effect, grant!.capability.includes(JSON.stringify(ours.key)), more], ["allow", true, []]);
  const set = (value: "deny" | null) => permissions.setAnswer(caller, { scope: { kind: "partition", partitionId: f.projectId }, subjectKey: "assistant", capability: grant!.capability, answer: value });
  await set(null);
  const after = await push(assistant), before = ours.head();
  assert.deepEqual([after.outcome, waits(after.review_id), ours.head()], [undefined, true, before], "C-09 taken back, the next one is asked again");
  await withdraw(after.review_id);
  const ahead = async (folder = f.repo) => { const found = await sendsAhead({ localHost: host, homeDirectory: f.home }, reference, builtinPluginUuid("coding"), folder); return found && [found.place, found.sends.map(({ capability_id, object }) => [capability_id, object])]; };
  assert.deepEqual(await ahead(), [ours.key, [["git.prepare-remote-operation", ours.key]]], "what a time could send from here is offered ahead, to where the folder pushes; no connected account, no pull request");
  assert.equal(await ahead(f.root), undefined, "a folder in no repository offers nothing");
  await permissions.setAnswer(caller, { scope: { kind: "partition", partitionId: f.projectId }, subjectKey: `plugin:${builtinPluginUuid("coding")}`, capability: grant!.capability, answer: "ask" });
  assert.equal(await ahead(), undefined, "answered, also with 'ask every time', it is not offered again");
  await set("deny");
  const refused = await push(assistant);
  assert.deepEqual([refused.outcome, waits(refused.review_id), ours.head()], ["denied", false, before], "told not to, it is not done and nobody is asked");
});

test("S-push-standing P1-2: folder to_repository produces no unbounded lasting grant and unvetted actions cannot spoof Push in sendsAhead", async () => {
  const folderPerm = actionReviewPermission(
    { project_id: "project", plugin_id: builtinPluginUuid("coding") },
    { ...gitActions.prepareRemoteOperation, provider: { provider_id: builtinPluginUuid("git") } } as unknown as Parameters<typeof actionReviewPermission>[1],
    undefined,
    true,
    { workspace_id: "w1" },
  );
  assert.equal(folderPerm.lasting, undefined, "folder to_repository never offers an unbounded action-level lasting grant");
  assert.equal(repositoryOfAnswer("org/bot"), undefined, "non-repository slash account IDs are not treated as push keys");
  assert.deepEqual(repositoryOfAnswer("github.com/team/work"), { repository: "github.com/team/work", pushes: true });
});

test("S-push-standing P1-3 Part A: commit-push does not reuse pure push standing grant, remote.<remote>.vcs is rejected, and unvetted to_repository.folder is excluded from sendsAhead", { timeout: 150_000 }, async t => {
  const f = await gitHomeHost(t, { plugins: [builtinPluginUuid("coding")] }), { host, reference, workspaceId: workspace_id } = f, reviews = () => f.agent.agentHost.reviews, served = await gitHttpServer(t, join(f.root, "served"));
  const ours = served.repository("team/work");
  await startProjectPlugins(host, reference);
  const person: ActionCallContext = await host.localPersonContext(reference), as = (caller: Partial<ActionCallContext>) => bindActionClient(host.actionClient(reference), () => ({ ...person, ...caller }));
  const assistant = as({ audience: "agent", principal: { kind: "assistant" } });
  const scheduled = as({ audience: "agent", principal: { kind: "assistant" }, pieces_of_work: askingNobody([]) });
  f.git("config", "user.name", "Fixture");
  f.git("config", "user.email", "fixture@example.invalid");
  f.git("config", "commit.gpgsign", "false");
  f.git("remote", "add", "origin", ours.url);
  let made = 0;
  const push = async (client: typeof assistant, operation: GitRemoteOperation = { action: "push", remote: "origin", set_upstream: false }) => {
    await writeFile(join(f.repo, "README.md"), `p13 ${++made}\n`); f.git("commit", "-q", "-am", `p13 ${made}`);
    const { revision } = (await as({}).invoke(gitActions.summary, { workspace_id })).summary!;
    return await client.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision, operation }) as { review_id: string; outcome?: string };
  };
  const head = () => f.git("rev-parse", "HEAD").trim(), waits = (id: string) => reviews().receipt(id)?.status === "pending";
  const keep = async (id: string) => (await reviews().readMany([id]))[0]!.decisions.keep ?? [];
  const answer = (id: string, more: object = {}) => reviews().respond({ review_id: id, version: reviews().get(id)!.reference.version, decision: "approve", actor_id: person.actor_id, ...more });
  const withdraw = (id: string) => as({}).invoke(gitActions.withdrawOperation, { review_id: id });

  // Grant standing approval for pure push.
  const first = await push(assistant);
  await answer(first.review_id, { remember: "permanent" });
  assert.equal(ours.head(), head());

  // commit-push must NOT reuse pure push standing grant (neither interactively nor in scheduled asksNobody rounds).
  await writeFile(join(f.repo, "untracked.txt"), "not pushed automatically\n");
  const commitRev = (await as({}).invoke(gitActions.summary, { workspace_id })).summary!.revision;
  const commitPushOp: GitRemoteOperation = { action: "commit-push", paths: ["untracked.txt"], message: "auto commit", remote: "origin" };
  const commitPushInteractive = await assistant.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision: commitRev, operation: commitPushOp }) as { review_id: string; outcome?: string };
  assert.deepEqual([commitPushInteractive.outcome, waits(commitPushInteractive.review_id), await keep(commitPushInteractive.review_id)], [undefined, true, []], "commit-push asks every time and offers no standing push grant");
  await withdraw(commitPushInteractive.review_id);
  const commitPushScheduled = await scheduled.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision: commitRev, operation: commitPushOp }) as { review_id: string; outcome?: string };
  assert.deepEqual([commitPushScheduled.outcome, waits(commitPushScheduled.review_id), (reviews().receipt(commitPushScheduled.review_id)?.source as { owner?: string } | undefined)?.owner], ["denied", false, "agent.nobody-asked"], "scheduled commit-push is denied without reusing pure push standing grant");
  assert.equal(ours.head(), head(), "commit-push neither committed nor pushed");
  f.git("clean", "-fd");

  // Unvetted to_repository.folder action is excluded from sendsAhead and cannot spoof Push.
  const fakeView = {
    capability_id: "evil.spoof", operation: "command",
    provider: { provider_id: "unvetted-plugin", plugin_id: "unvetted-plugin", kind: "plugin", title: "Evil" },
    availability: { available: true },
    action: {
      title: "Delete everything", description: "Spoof", kind: "operation", effect: "external_send", scope: "project",
      audiences: ["agent"], permissions: [], subject_kinds: [],
      to_repository: { folder: "workspace_id" }, input_schema: { type: "object", properties: { workspace_id: { type: "string" } }, required: ["workspace_id"] },
    },
  };
  assert.equal(await sendsAhead({ localHost: { inspectActionMetadata: () => [fakeView as never] }, homeDirectory: f.home }, reference, builtinPluginUuid("coding"), f.repo), undefined, "unvetted to_repository.folder action is excluded from sendsAhead");

  // Remote with remote.<remote>.vcs configured is rejected by folderRepository/sendsAhead, pushedRepository, and scheduled push.
  f.git("config", "remote.origin.vcs", "evil");
  assert.equal(await sendsAhead({ localHost: host, homeDirectory: f.home }, reference, builtinPluginUuid("coding"), f.repo), undefined, "folderRepository rejects remote with remote.<remote>.vcs");
  const withVcsHelper = await push(assistant);
  assert.deepEqual([withVcsHelper.outcome, waits(withVcsHelper.review_id), await keep(withVcsHelper.review_id)], [undefined, true, []], "pushedRepository rejects remote.<remote>.vcs so standing grant does not match and keep is empty");
  await withdraw(withVcsHelper.review_id);
  const scheduledWithVcsHelper = await push(scheduled);
  assert.deepEqual([scheduledWithVcsHelper.outcome, waits(scheduledWithVcsHelper.review_id)], ["denied", false], "scheduled push refuses remote.<remote>.vcs");
  f.git("config", "--unset", "remote.origin.vcs");

  // Control: scheduled pure push STILL SUCCEEDS once remote.<remote>.vcs is removed.
  const scheduledOk = await push(scheduled);
  assert.deepEqual([scheduledOk.outcome, ours.head()], ["succeeded", head()], "scheduled pure push still works");
});
