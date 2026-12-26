import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { gitActions, type GitLocalOperation } from "@molis-ai/molis-work-plugin-git";
import { notePageCommand } from "../apps/local-host/dist/plugin-callers.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";

test("S-50 staging and a commit the person presses for on Git's page are done at once and can be taken back; asked for by anyone else, and every push, they wait on a card", { timeout: 120_000 }, async t => {
  const f = await gitHomeHost(t), { host, reference, workspaceId: workspace_id } = f, reviews = () => f.agent.agentHost.reviews;
  for (const [key, value] of [["user.name", "Lin"], ["user.email", "lin@example.test"], ["commit.gpgsign", "false"]] as const) f.git("config", key, value);
  await startProjectPlugins(host, reference);
  const person: ActionCallContext = await host.localPersonContext(reference), as = (caller: Partial<ActionCallContext>) => bindActionClient(host.actionClient(reference), () => ({ ...person, ...caller }));
  /** A request of the person's from an open plugin page, as the route's entry makes it; `pressed` is what the shell saw there. */
  const from = (plugin: string, pressed: boolean) => { const message_ref = randomUUID(); t.after(notePageCommand(message_ref, plugin, pressed)); return as({ user_action: { source: "web", conversation_ref: "web:p", message_ref } }); };
  const GIT = builtinPluginUuid("git"), page = from(GIT, true), pending = () => reviews().list(f.projectId).filter(row => reviews().receipt(row.review_id)?.status === "pending").length;
  const revision = async () => (await page.invoke(gitActions.summary, { workspace_id })).summary!.revision;
  const stage = (client: typeof page) => client.invoke(gitActions.prepareIndex, { workspace_id, action: "stage", operation_id: randomUUID() });
  const ask = async (client: typeof page, operation: GitLocalOperation) => client.invoke(gitActions.prepareOperation, { workspace_id, operation_id: randomUUID(), revision: await revision(), operation });
  const head = () => f.git("rev-parse", "HEAD").trim(), first = head();

  await writeFile(join(f.repo, "README.md"), "changed\n");
  // Only a press on Git's own page is their word: not the page asking by itself, a press on another plugin's page, or anyone acting for them.
  const others: Record<string, Partial<ActionCallContext>> = { "an AI": { audience: "agent", principal: { kind: "assistant" } }, "a tool": { audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" } },
    "a workflow": { audience: "workflow", principal: { kind: "workflow", workflow_id: "w" } }, "no page at all": {} };
  for (const [who, client] of [["the page, unpressed", from(GIT, false)], ["another plugin's page", from(builtinPluginUuid("coding"), true)], ...Object.entries(others).map(([who, caller]) => [who, as(caller)] as const)] as const) {
    const asked = await stage(client).catch((error: { code?: string }) => error);
    // Some may not ask at all; none that may gets it done by asking.
    if (!("review_id" in asked)) { assert.match(String(asked.code), /^actions\./u, who); continue; }
    assert.deepEqual([asked.outcome, pending(), f.git("diff", "--cached", "--name-only")], [undefined, 1, ""], who);
    assert.equal((await page.invoke(gitActions.withdrawOperation, { review_id: asked.review_id })).withdrawn, true, who);
  }
  assert.equal((await stage(as({ audience: "agent", principal: { kind: "assistant" } }))).outcome, undefined, "an AI may ask");
  await assert.rejects(stage(page), { code: "actions.conflict" }, "what waits for them comes first");
  for (const row of reviews().list(f.projectId)) if (reviews().receipt(row.review_id)?.status === "pending") await page.invoke(gitActions.withdrawOperation, { review_id: row.review_id });

  const staged = await stage(page);
  assert.deepEqual([staged.outcome, pending(), f.git("diff", "--cached", "--name-only").trim()], ["succeeded", 0, "README.md"]);
  // Said as it is when it did not work, and nothing is left waiting.
  const hook = join(f.repo, ".git", "hooks", "pre-commit");
  await writeFile(hook, "#!/bin/sh\necho no >&2\nexit 1\n", { mode: 0o755 });
  const refused = await ask(page, { action: "commit", message: "work" });
  assert.deepEqual([refused.outcome, pending(), head()], ["failed", 0, first]);
  await rm(hook);

  const made = await ask(page, { action: "commit", message: "work\n\nwhy" });
  assert.deepEqual([made.outcome, f.git("log", "-1", "--format=%P|%s").trim()], ["succeeded", `${first}|work`]);
  const [record] = (await page.invoke(gitActions.operations, { workspace_id })).items;
  assert.deepEqual([record!.review_id, record!.outcome, record!.decided_by], [made.review_id, "succeeded", person.actor_id], "it is on record as decided by them");
  await assert.rejects(ask(page, { action: "commit-undo", commit: first }), { code: "git.changed", text_key: "git.error.undo.moved" }, "only the commit they saw");
  assert.equal((await ask(page, { action: "commit-undo", commit: head() })).outcome, "succeeded");
  assert.deepEqual([head(), f.git("status", "--porcelain"), await readFile(join(f.repo, "README.md"), "utf8")], [first, "M  README.md\n", "changed\n"], "the change is staged again, and the file is as it was");
  await assert.rejects(ask(page, { action: "commit-undo", commit: first }), { text_key: "git.error.undo.first-or-merge" });

  assert.equal((await ask(page, { action: "commit", message: "work" })).outcome, "succeeded");
  f.git("init", "-q", "--bare", join(f.root, "remote.git")); f.git("remote", "add", "origin", join(f.root, "remote.git"));
  const push = await page.invoke(gitActions.prepareRemoteOperation, { workspace_id, operation_id: randomUUID(), revision: await revision(), operation: { action: "push", remote: "origin", set_upstream: true } });
  assert.deepEqual([push, pending()], [{ review_id: push.review_id }, 1], "a push leaves this computer: it waits, whoever asks");
  await page.invoke(gitActions.withdrawOperation, { review_id: push.review_id });
  f.git("push", "-q", "-u", "origin", "main");
  await assert.rejects(ask(page, { action: "commit-undo", commit: head() }), { text_key: "git.error.undo.pushed" });
});
