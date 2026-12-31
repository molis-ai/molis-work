import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginVcsRunInput } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { assertManifest } from "@molis-ai/molis-work-plugin-sdk";
import { compareChange } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createGitPlugin, gitActions, gitManifest } from "@molis-ai/molis-work-plugin-git";
import { mountGitClientHarness, waitUntil } from "./fixtures/git-client.js";
import { installGitWordsZh } from "./fixtures/git-words.js";
import { pageText } from "./fixtures/page-text.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";

async function gitDirectory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "git-directory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.after(installGitWordsZh());
  const options = { cwd: root, encoding: "utf8" as const, env: { ...process.env, LC_ALL: "C", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], options);
  const directories = [
    { workspace_id: "other", default: false, display_name: "Other", state: "ok" },
    { workspace_id: "repo", default: true, display_name: "Repo", state: "ok" },
  ];
  const unexpected = () => assert.fail("Listing Git changes needs only the folder list and repository status");
  const vcs = {
    available: async () => true,
    scratch: unexpected, readFile: unexpected, isCredentialFile: unexpected, indexState: unexpected, signingKeys: unexpected, commitIdentity: unexpected,
    async run({ program, directory, args }: PluginVcsRunInput) {
      assert.equal(program, "git");
      assert.deepEqual(directory, { workspace_id: "repo" });
      const { status, stdout, stderr } = spawnSync("git", ["--no-optional-locks", ...args], options);
      assert.ok(status !== null, stderr);
      return { exit_code: status, stdout, stderr };
    },
  };
  const writes = new Set<string>([gitActions.commitsHandOver.capability_id, gitActions.commitsTake.capability_id]), kept = new Map<string, string>(), told = { count: 0 };
  const id = gitManifest.plugin_uuid, provider = { provider_id: id, plugin_id: id, plugin_install_id: "git-test", kind: "plugin" as const, title: gitManifest.name };
  const harness = createIsolatedPluginHarness({
    ownerActorId: LOCAL_PERSON_ACTOR_ID,
    defaultCaller: {
      actor_id: LOCAL_PERSON_ACTOR_ID,
      project_id: "isolated-test-project",
      audience: "user",
      principal: { kind: "human", entry: "workbench" },
      permissions: [...new Set([...gitManifest.actions!.flatMap(action => action.action.permissions), ...projectDirectoryActions.get.action.permissions])],
    },
    stubs: [{
    view: { ...projectDirectoryActions.get, provider: { provider_id: "projects", kind: "system", title: "Projects" }, availability: { available: true } },
    invoke: () => ({
      project_id: "isolated-test-project",
      directories: directories.map(entry => ({
        ...entry,
        canonical_path: root,
        realpath_verified: true,
        access: "read_write" as const,
      })),
      source_links: [],
      instructions: { off: false, trusted: true },
      revision: "1",
    }),
  }], plugins: [{
    id, actions: gitManifest.actions!.map(action => ({ ...action, provider, availability: { available: true } })),
    invoke: (ref, input, caller) => plugin.actions!.find(handler => handler.capability_id === ref.capability_id)!
      .handle({ ...caller, beforeEffect: async () => { if (!writes.has(ref.capability_id)) assert.fail("A directory read must not write"); } }, input),
  }],
  });
  const actions = { ...harness.boundActions, availability: () => ({ available: true as const }), invokeQuery: unexpected };
  const plugin = await createGitPlugin().start({
    plugin_id: id, provider_id: id, install_id: "git-test", installation_generation: "1", deployment: "local",
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", grants: gitActions.state.action.permissions, requireGrant: permission => assert.equal(permission, "storage:private"),
    services: { actions, vcs, storage: { get: (key: string) => kept.get(key) ?? null, set: (key: string, value: string) => { kept.set(key, value); }, delete: (key: string) => kept.delete(key) }, ui: { register: unexpected, unregister: unexpected, invalidate: () => { told.count++; } } },
  });
  return { root, git, options, directories, harness, told, invoke: harness.boundActions.invoke,
    list: (limit: number, search = "") => harness.boundActions.invoke(gitActions.directoryList, { limit, search }),
    state: (page_size: number, cursor?: string | null) => harness.boundActions.invoke(gitActions.state, { page_size, ...(cursor !== undefined ? { cursor } : {}) }),
  };
}

const tools = { page: "directory", search: { key: "common.directory-list.search" } };

test("Git exposes the owner's project read and distinguishes a missing folder, a plain folder and an empty repository from read failures", async t => {
  assertManifest(gitManifest);
  const source = gitManifest.actions!.find(entry => isDirectoryListSource(entry.action))!;
  assert.equal(source.capability_id, "git.directory.list");
  assert.equal(source.action.scope, "project");
  assert.deepEqual(source.action.permissions, gitActions.state.action.permissions);
  const { root, git, list, directories, harness } = await gitDirectory(t);
  const empty = { tools, sections: [], more: 0 };
  const linked = directories.splice(0);
  assert.deepEqual(await list(10), empty);
  directories.push(...linked);
  assert.deepEqual(await list(10), empty);
  git("init", "-q", "-b", "main");
  assert.deepEqual(await list(10), empty);
  await assert.rejects(harness.actions.invoke({ actor_id: "someone-else", project_id: "isolated-test-project",
    principal: { kind: "human", entry: "workbench" }, audience: "user", permissions: source.action.permissions }, source, { limit: 10 }),
    { code: "actions.owner_mismatch" });
  writeFileSync(join(root, ".git", "index"), "unreadable index");
  await assert.rejects(list(10), { code: "git.read_failed" });
});

test("Git orders conflicts, staged files and changes as on the page and counts all omitted rows", async t => {
  const { root, git, options, list, state } = await gitDirectory(t);
  git("init", "-q", "-b", "main");
  const conflict = join(root, "merge.txt");
  writeFileSync(conflict, "base\n");
  writeFileSync(join(root, "old.txt"), "rename\n");
  git("add", "."); git("commit", "-qm", "base");
  git("checkout", "-qb", "incoming");
  writeFileSync(conflict, "incoming\n"); git("commit", "-qam", "incoming");
  git("checkout", "-q", "main");
  writeFileSync(conflict, "main\n"); git("commit", "-qam", "main");
  const merge = spawnSync("git", ["merge", "incoming"], { ...options,
    env: { ...options.env, GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" } });
  assert.equal(merge.status, 1, merge.stderr);
  git("mv", "old.txt", "renamed.txt");
  writeFileSync(join(root, "both.txt"), "index\n"); git("add", "both.txt");
  writeFileSync(join(root, "both.txt"), "worktree\n");
  writeFileSync(join(root, "another.txt"), "untracked\n");
  const all = await list(10);
  assert.deepEqual(all.sections.map(section => section.rows.map(row => row.title)),
    [["merge.txt"], ["both.txt", "renamed.txt"], ["another.txt", "both.txt"]]);
  assert.equal(all.more, 0);
  assert.equal(new Set(all.sections.flatMap(section => section.rows.map(row => row.id))).size, 5);
  for (const [locale, labels] of [["zh", ["冲突", "已暂存", "未暂存"]], ["en", ["Conflicts", "Staged", "Not staged"]], ["ja", ["競合", "ステージ済み", "未ステージ"]]] as const) {
    const pack = shippedPagePack("git", locale);
    assert.deepEqual(all.sections.map(({ title_text }) => {
      assert.ok(title_text && "key" in title_text);
      return pack.messages[title_text.key];
    }), labels);
  }
  assert.deepEqual(await list(2), { tools,
    sections: [all.sections[0], { ...all.sections[1], rows: [all.sections[1]!.rows[0]] }], more: 3 });
  const matches = await list(1, "BOTH.");
  assert.deepEqual(matches.sections.flatMap(section => section.rows.map(row => row.title)), ["both.txt"]);
  assert.equal(matches.more, 1, "the unstaged change of the same file is still a separate match");
  const page = await state(10);
  assert.equal(page.workspace.workspace_id, "repo");
  assert.deepEqual(page.items.map(item => item.path.join("/")), all.sections.flatMap(section => section.rows.map(row => row.title)));
});

test("the shipped page opens the selected side by directory id, even before the first read and past the first page", async t => {
  const { root, git, list, state } = await gitDirectory(t);
  git("init", "-q", "-b", "main");
  mkdirSync(join(root, "src"));
  const name = '两 边,["v1"].ts', file = join(root, "src", name);
  writeFileSync(file, "index\n"); git("add", "src");
  writeFileSync(file, "worktree\n");
  for (let i = 0; i < 70; i++) writeFileSync(join(root, "file-" + i), "new\n");
  const { sections } = await list(100);
  const staged = sections[0]!.rows[0]!, change = sections[1]!.rows.at(-1)!;
  assert.equal(staged.title, name + " · src", "the file's own name first: the directory is narrow");
  assert.equal(change.title, staged.title);
  const side = { workspace_id: "repo", workspace_name: "Repo", path: "src/" + name, source_plugin_id: gitManifest.plugin_uuid, content_version: 1 };
  const page = mountGitClientHarness(t, (path, _method, body, query) => {
    if (path === "/git/state") return state(Number(query.get("page_size")), query.get("cursor"));
    if (path === "/git/summary") return { workspace: { workspace_id: "repo" }, summary: null };
    if (path === "/git/diff") return { result: { outcome: "diff" }, selected: { ...body, version: 1, reference: { version_uuid: body!.side } } };
    if (path === "/api/host/plugin-page-actions") return { view: compareChange("git-change-set", { before: side, after: side }, { before: "", after: "comparison" }) };
    assert.fail(path);
  });
  const select = (itemId: string) => page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId } });
  const check = async (itemId: string, side: string) => {
    const action = pageText("zh", "git")(side === "index" ? "git.action.unstage" : "git.action.stage");
    await waitUntil(() => !page.q("[data-git-index-action]").hidden && page.q("[data-git-index-action]").textContent === action, "diff opened on " + side);
    assert.deepEqual(structuredClone(page.bodies.get("POST /git/diff")!.at(-1)), { workspace_id: "repo", path: ["src", name], side });
    assert.equal(page.q("[data-git-title]").textContent, "src/" + name);
    assert.equal(page.q("[data-git-diff] [data-kind=insert] code").textContent, "+comparison");
    assert.deepEqual([page.q("[data-git-browser]").hidden, page.q("[data-git-results]").hidden], [true, false], "the open file has the whole page");
    assert.equal(JSON.parse(page.root.getAttribute("data-assistant-context")!).object.id, itemId);
  };
  page.setVisible(true);
  select(change.id);
  await check(change.id, "worktree");
  select(staged.id);
  await check(staged.id, "index");
  assert.equal(page.count("POST /git/diff"), 2);
  assert.equal(page.q('[data-git-side="index"]').getAttribute("aria-pressed"), "true");
  page.q('[data-git-side="worktree"]').click();
  await check(change.id, "worktree");
  assert.equal(page.q('[data-git-side="worktree"]').getAttribute("aria-pressed"), "true");
  page.q("[data-git-close]").click();
  assert.equal(page.root.getAttribute("data-assistant-context"), null);
  assert.deepEqual([page.q("[data-git-browser]").hidden, page.q("[data-git-results]").hidden], [false, true]);
  select("unrelated");
  assert.equal(page.count("POST /git/diff"), 3);
});

test("a directory jump to a different folder opens the requested pull number only there", async t => {
  const reads: string[] = [];
  const page = mountGitClientHarness(t, (path, _method, _body, query) => {
    const id = query.get("workspace_id") ?? "first", workspace = { workspace_id: id, name: id };
    if (path === "/git/state") return { workspace, elsewhere: id !== "first", items: [], handed: [], next_cursor: null, view: { phase: "ready", counts: { staged: 0, changes: 0, conflicts: 0 } } };
    if (path === "/git/summary") return { workspace, summary: null };
    if (path === "/git/pulls") {
      const pull = { number: 18, title: "Pickup", head: "pickup", base: "main", url: "https://github.com/shop/" + id + "/pull/18", mine: true, standing: { turn: "you", state: "ready" } };
      return { state: "ready", repository: { owner: "shop", name: id }, open: [pull], open_total: 1, merged: [] };
    }
    if (path === "/git/pulls/sends") { reads.push(id); return { sends: [], now: "2026-12-31T00:00:00Z" }; }
    assert.fail(path);
  });
  page.blocked.add("GET /git/pulls/detail");
  page.blocked.add("GET /git/pulls/discussion");
  page.setVisible(true);
  await waitUntil(() => !!page.root.querySelector(".pr-row"), "first folder lists #18");
  page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: 'folder:["second","pull:18"]' } });
  await waitUntil(() => reads.length > 0, "a pull was opened");
  assert.deepEqual(reads, ["second"]);
});

test("a press on the old folder's file cannot stage the same path in the next folder", async t => {
  const { root, git, state } = await gitDirectory(t);
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "note.txt"), "in the first folder\n");
  const first = await state(1), other = { workspace_id: "other", name: "Other" };
  const page = mountGitClientHarness(t, (path, _method, _body, query) => {
    if (path === "/git/state") return query.get("workspace_id") === "other" ? { ...first, workspace: other, elsewhere: true } : first;
    if (path === "/git/summary") return { workspace: first.workspace, summary: null };
    assert.fail(path);
  });
  page.setVisible(true);
  await waitUntil(() => !page.q("[data-git-refresh]").disabled, "first folder ready");
  const single = '[data-git-single="stage"]', old = page.q(single), read = "GET /git/summary", write = "POST /git/prepare-index";
  page.blocked.add(read);
  page.blocked.add(write);
  page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: 'branch:["other","origin","main"]' } });
  await waitUntil(() => page.pending.has(read), "new folder chosen, still reading its branch");
  old.click();
  assert.equal(page.count(write), 0);
  assert.equal(old.checkVisibility(), false);
  page.pending.get(read)![0]!.resolve({ workspace: other, summary: null });
  await waitUntil(() => !page.q("[data-git-refresh]").disabled, "second folder ready");
  old.click();
  assert.equal(page.count(write), 0, "the old button cannot act even after the new list arrives");
  page.q(single).click();
  await waitUntil(() => page.count(write) === 1, "only the current button stages the file");
  const operation = page.bodies.get(write)![0]!;
  assert.deepEqual(structuredClone([operation.workspace_id, operation.action, operation.files]), ["other", "stage", [{ path: ["note.txt"] }]]);
});

test("a newer choice on the first page wins while a directory selection is loading the next page", async t => {
  const { root, git, list, state } = await gitDirectory(t);
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "note.txt"), "index\n"); git("add", ".");
  writeFileSync(join(root, "note.txt"), "worktree\n");
  const { sections } = await list(2);
  const first = await state(1), second = await state(1, first.next_cursor);
  const page = mountGitClientHarness(t, path => {
    if (path === "/git/state") return first;
    if (path === "/git/summary") return { workspace: first.workspace, summary: null };
    if (path === "/git/diff") return { result: { outcome: "binary", message: "Binary file" } };
    assert.fail(path);
  });
  page.setVisible(true);
  await waitUntil(() => !page.q("[data-git-refresh]").disabled, "first page ready");
  const read = "GET /git/state";
  page.blocked.add(read);
  const select = (section: number) => page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: sections[section]!.rows[0]!.id } });
  select(1);
  await waitUntil(() => page.pending.has(read), "second page in flight");
  select(0);
  assert.equal(page.bodies.get("POST /git/diff")![0]!.side, "index");
  page.pending.get(read)![0]!.resolve(second);
  await waitUntil(() => page.root.querySelectorAll("[data-git-path]").length === 2, "second page loaded");
  assert.equal(page.count("POST /git/diff"), 1);
  assert.equal(JSON.parse(page.root.getAttribute("data-assistant-context")!).object.id, sections[0]!.rows[0]!.id);
});

test("what another page hands over is picked and filled in once, and never replaces what the person wrote", async t => {
  const { root, git, invoke, state, told } = await gitDirectory(t);
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "kept.txt"), "one\n"); git("add", "."); git("commit", "-qm", "base");
  mkdirSync(join(root, "src"));
  // The round's own files, one of them past the first page; one it changed that is committed by now; and one of the person's own.
  for (let i = 0; i < 70; i++) writeFileSync(join(root, "file-" + i), "new\n");
  writeFileSync(join(root, "src", "late.ts"), "new\n");
  const hand = (paths: string[], message: string) => invoke(gitActions.commitsHandOver, { workspace_id: "repo", paths, message });
  const opened = await hand(["file-0", "src/late.ts", "kept.txt"], "Fix the button\n\n- late.ts");
  assert.equal(opened.surface, gitManifest.plugin_uuid);
  assert.equal(git("diff", "--cached", "--name-only"), "", "nothing is staged by it");
  const page = mountGitClientHarness(t, async (path, _method, body, query) => {
    if (path === "/git/state") return state(Number(query.get("page_size")), query.get("cursor"));
    if (path === "/git/summary") return { workspace: { workspace_id: "repo" }, summary: null };
    if (path === "/git/commits/taken") return invoke(gitActions.commitsTake, body as { workspace_id: string });
    assert.fail(path);
  });
  const select = (intent: string) => page.root.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: opened.item_id, intent } });
  const picked = () => [...page.root.querySelectorAll("[data-git-path]")].filter(row => row.getAttribute("aria-selected") === "true").map(row => JSON.parse(row.dataset.gitPath!)[0].join("/"));
  const message = () => (page.q("[data-git-commit-message]") as unknown as HTMLTextAreaElement), said = () => page.q("[data-git-sc-status]").textContent;
  page.setVisible(true);
  select("open");
  await waitUntil(() => said() !== "", "handed over");
  assert.deepEqual(picked(), ["file-0", "src/late.ts"]);
  assert.equal(message().value, "Fix the button\n\n- late.ts");
  assert.equal(said(), pageText("zh", "git")("git.handed.some", { count: 2, total: 3 }));
  // A press in the page makes the workbench say again what the tab holds: what was picked since stays.
  select("restore");
  assert.equal(page.count("POST /git/commits/taken"), 1);
  message().value = "Mine";
  // Its tab is on show already: the workbench says nothing, the page is only told to read again.
  const before = told.count;
  await hand(["file-1"], "Another round");
  assert.equal(told.count, before + 1);
  await page.fireRefresh();
  await waitUntil(() => page.count("POST /git/commits/taken") === 2 && picked().join() === "file-1", "the next one");
  assert.equal(message().value, "Mine");
  assert.match(said()!, new RegExp(pageText("zh", "git")("git.handed.message-kept"), "u"));
  assert.deepEqual(await invoke(gitActions.commitsTake, { workspace_id: "repo" }), { handed: null }, "it is given once");
  await assert.rejects(invoke(gitActions.commitsHandOver, { workspace_id: "gone", paths: ["a"], message: "" }), { code: "git.workspace_unavailable" });
});
