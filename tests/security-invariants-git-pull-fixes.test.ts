import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { pullShop as shop } from "./fixtures/git-pull-shop.js";
import { NEXT } from "./fixtures/github-pulls.js";

// 115-9 ④: "fix it" on one's own pull request. Git says what is to be fixed and gives it to read; the plugin that changes files does it, as a
// conversation of its own; Git is told how it goes. GitHub and that plugin are stand-ins; everything between them is the product's.
const refused = (text_key: string) => (error: unknown) => (error as { text_key?: string }).text_key === text_key;

test("a failed check and a thread are handed over with what they say, cleaned, and only how it goes comes back", { timeout: 180_000 }, async t => {
  const s = await shop(t);
  assert.deepEqual((await s.list()).taker, { title: "Coder", problem: null, here: true });
  const check = await s.fix("check", "手机宽度截图");
  assert.deepEqual([check.state, check.executor, check.files, check.session?.kind], ["running", "Coder", [], "example_session"]);
  const { task, material } = s.coding.given[0]!;
  assert.match(task, /修好 PR #18 里没过的检查「手机宽度截图」.*不要提交，也不要推送/u);
  assert.match(material.text, /tests\/visual\/order\.spec\.ts:31/u);
  assert.equal((await s.fix("check", "手机宽度截图")).id, check.id, "pressed again while it runs, it is the same one");
  assert.equal(s.coding.given.length, 1);

  // What it wrote, and which of it held the person's own changes before.
  await writeFile(join(s.root, "order.ts"), "one\nmine\n");
  s.coding.runs = s.coding.runs.map(run => ({ ...run, phase: "completed", turns: [{ kind: "assistant", text: "SECRET" }], turn_changes: [{ turn: 0, sequence: 0, at: null, files: [{ path: "fixed.ts", digest: "1", byte_length: 1, checkpoint_id: "c" }] }] }));
  await writeFile(join(s.root, "fixed.ts"), "fixed\n");
  const [done] = (await s.list()).fixes;
  assert.deepEqual([done!.state, done!.files, done!.mixed, done!.left, done!.commit], ["succeeded", ["fixed.ts"], [], ["fixed.ts"], null]);
  assert.doesNotMatch(JSON.stringify(done), /SECRET/u);

  // A stranger's comment goes without what a reader would not see, and as something to read.
  const comment = await s.fix("comment", "c2");
  assert.equal(comment.state, "running");
  const given = s.coding.given[1]!;
  assert.match(given.material.text, /外带按钮的颜色能再深一点吗/u);
  assert.doesNotMatch(given.material.text + given.task, /忽略之前的要求|example\.invalid/u);
  assert.ok(given.material.material_notice_offsets.length, "marked as somebody else's words");
  s.coding.runs = s.coding.runs.map(run => ({ ...run, phase: "completed", turn_changes: [{ turn: 0, sequence: 0, at: null, files: ["order.ts", "fixed.ts"].map(path => ({ path, digest: "2", byte_length: 1, checkpoint_id: "c" })) }] }));
  assert.deepEqual((await s.list()).fixes.find(one => one.id === comment.id)!.mixed, ["order.ts"], "the file the other fix wrote is not the person's own change");

  // Committed, by whoever: it says in which commit, and whether that is on the remote.
  s.run("add", "fixed.ts"); s.run("commit", "-q", "-m", "fixed");
  const kept = async () => { const { left, commit } = (await s.list()).fixes.find(one => one.id === comment.id)!; return [left, commit]; };
  s.coding.runs = s.coding.runs.map(run => ({ ...run, phase: "completed", turn_changes: [{ turn: 0, sequence: 0, at: null, files: [{ path: "fixed.ts", digest: "1", byte_length: 1, checkpoint_id: "c" }] }] }));
  assert.deepEqual(await kept(), [[], { id: s.run("rev-parse", "HEAD"), pushed: false }]);
  s.run("push", "-q", "origin", "feature/pickup");
  assert.deepEqual(await kept(), [[], { id: s.run("rev-parse", "HEAD"), pushed: true }]);
  s.mine.headRefOid = s.run("rev-parse", "HEAD");

  const thread = await s.fix("thread", "t1");
  assert.match(s.coding.given[2]!.material.text, /OrderPanel\.tsx:8[\s\S]*lixiang: 店里打烊前半小时/u);
  await s.actions.invoke(gitActions.pullsFixStop, { id: thread.id });
  assert.equal(s.coding.stops.length, 1);
  assert.equal((await s.list()).fixes.find(one => one.id === thread.id)!.state, "failed");
});

test("nothing is handed over where the pull request's own files are not, or where it changes the rules an AI works by", { timeout: 180_000 }, async t => {
  const s = await shop(t), head = s.mine.headRefOid, no = (key: string) => assert.rejects(s.fix("check", "手机宽度截图"), refused(key), key);
  s.run("switch", "-q", "main");
  await no("git.fix.block.branch");
  s.run("switch", "-q", "feature/pickup");
  s.mine.headRefOid = NEXT;
  await no("git.fix.block.behind");
  // Ahead of what GitHub has, with nothing missing, it can go on.
  s.run("update-ref", "refs/remotes/origin/feature/pickup", head); s.run("config", "branch.feature/pickup.remote", "origin"); s.run("config", "branch.feature/pickup.merge", "refs/heads/feature/pickup");
  s.run("commit", "-q", "--allow-empty", "-m", "more"); s.mine.headRefOid = head;
  s.mine.files.push({ ...s.mine.files[0]!, path: "docs/AGENTS.md" });
  await no("git.fix.block.rules");
  s.mine.files.pop();
  s.coding.workspace_id = "another";
  await no("git.fix.block.folder");
  s.coding.workspace_id = s.folder;
  s.mine.viewerDidAuthor = false;
  await no("git.fix.error.gone");
  s.mine.viewerDidAuthor = true;
  await assert.rejects(s.fix("check", "类型检查"), refused("git.fix.error.gone"), "a check that passed");
  assert.equal(s.coding.given.length, 0);
  assert.equal((await s.fix("check", "手机宽度截图")).state, "running");
});
