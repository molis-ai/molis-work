import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { createGitWorktreePort, readWriterIntegration, prepareWriterIntegration } from "@molis-ai/molis-work-plugin-git";
import { sourceRunKey, testReadContext, testVcs } from "./fixtures/test-vcs.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installGitWordsZh } from "./fixtures/git-words.js";

// Git words its refusals and uncertain outcomes by key (batch 109-2); these assertions read them as a Chinese reader does.
installGitWordsZh();
const exec = promisify(execFile);

test("a file changed on both sides is never overwritten as-is: a clean three-way merge or a person's resolution is what gets written", { timeout: 30_000 }, async () => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "integration-conflict-"))), root = path.join(home, "repo"); await mkdir(root);
  const git = (...args: string[]) => exec("git", args, { cwd: root });
  await git("init", "-q"); await git("config", "user.name", "Fixture"); await git("config", "user.email", "fixture@example.invalid");
  await writeFile(path.join(root, "clean.txt"), "one\ntwo\nthree\n"); await writeFile(path.join(root, "clash.txt"), "alpha\nbeta\n"); await writeFile(path.join(root, "append.ts"), "function a() {\n  return 1;\n}\n");
  await git("add", "."); await git("commit", "-qm", "base");
  // The child's round ran in Git's derived directory `child`; the platform answers its frozen place for `{ source_run }` (batch 109-2).
  const run = { session_id: "session", run_id: "run", subagent_id: "child" };
  const vcs = testVcs({ folders: { main: root }, source_runs: { [sourceRunKey(run)]: { workspace_id: "main", derived: "child" } } }), context = testReadContext(vcs, { main: root });
  const tree = await createGitWorktreePort(vcs, "main").create(vcs.writer({ workspace_id: "main" }), "child"), childRoot = tree.directory;
  const selection = { workspace_id: "main", source_run: run };
  try {
    // The child edits the last line of one file and the first line of another; the main workspace edits too.
    await writeFile(path.join(childRoot, "clean.txt"), "one\ntwo\nthree (child)\n"); await writeFile(path.join(childRoot, "clash.txt"), "alpha (child)\nbeta\n");
    await writeFile(path.join(root, "clean.txt"), "one (main)\ntwo\nthree\n"); await writeFile(path.join(root, "clash.txt"), "alpha (main)\nbeta\n");
    await writeFile(path.join(childRoot, "append.ts"), "function a() {\n  return 1;\n}\n\nfunction child() {\n  return 2;\n}\n");
    await writeFile(path.join(root, "append.ts"), "function a() {\n  return 1;\n}\n\nfunction main() {\n  return 3;\n}\n");
    const view = await readWriterIntegration(context, selection);
    const appended = view.files.find(file => file.path.join("/") === "append.ts")!;
    assert.match(appended.conflict!.merged_text, /<<<<<<< workspace\n\nfunction main\(\) \{\n  return 3;\n\}\n\|{7} base\n=======\n\nfunction child\(\) \{\n  return 2;\n\}\n>>>>>>> subtask/,
      "a shared closing brace stays inside both sides, so keeping both yields whole functions");
    const clean = view.files.find(file => file.path.join("/") === "clean.txt")!, clash = view.files.find(file => file.path.join("/") === "clash.txt")!;
    assert.equal(clean.selectable, false, "a conflict is never selectable as the child's plain version");
    assert.equal(clean.conflict?.clean, true); assert.equal(clean.conflict?.merged_text, "one (main)\ntwo\nthree (child)\n");
    assert.equal(clean.conflict?.base_text, "one\ntwo\nthree\n"); assert.equal(clean.reason, uiText.text("git.error.integration-merge-clean"));
    assert.equal(clash.conflict?.clean, false); assert.equal(clash.conflict?.markers, 1);
    assert.match(clash.conflict!.merged_text, /<<<<<<< workspace\nalpha \(main\)\n\|{7} base\nalpha\n=======\nalpha \(child\)\n>>>>>>> subtask/, "each side is shown whole, with the original between them");

    const cleanChoice = { path: [...clean.path], revision: clean.revision! };
    const clashChoice = { path: [...clash.path], revision: clash.revision! };
    await assert.rejects(prepareWriterIntegration(context, { ...selection, files: [cleanChoice] }), { code: "git.changed", text_key: "git.error.integration-merge-clean" }, "without a resolution the conflict stays blocked");
    await assert.rejects(prepareWriterIntegration(context, { ...selection, files: [clashChoice] }),
      { code: "git.changed", text_key: "git.error.integration-merge-conflicts", text_args: { count: 1 } });
    await assert.rejects(prepareWriterIntegration(context, { ...selection, files: [{ ...clashChoice, resolution: clash.conflict!.merged_text }] }), { code: "git.invalid", text_key: "git.error.integration-merge-markers" });
    await assert.rejects(prepareWriterIntegration(context, { ...selection, files: [{ ...clashChoice, resolution: "alpha (main)\nbeta\n" }] }), { code: "git.invalid", text_key: "git.error.integration-merge-same" });
    // BP coding/git conflict markers: a Markdown setext heading (a lone `=======` line) is content, not a conflict left over.
    const setext = "Alpha\n=======\nbeta\n";
    const heading = await prepareWriterIntegration(context, { ...selection, files: [{ ...clashChoice, resolution: setext }] });
    assert.equal(heading.files[0]!.after_text, setext, "a setext underline does not keep the file out of the hand-over");

    const resolvedClash = "alpha (main + child)\nbeta\n";
    const prepared = await prepareWriterIntegration(context, { ...selection, files: [
      { ...cleanChoice, resolution: clean.conflict!.merged_text },
      { ...clashChoice, resolution: resolvedClash }] });
    assert.deepEqual(prepared.files.map(file => file.after_text), ["one (main)\ntwo\nthree (child)\n", resolvedClash], "the review shows exactly the text that will be written");
    await prepared.execute(vcs.writer({ workspace_id: "main", document: prepared.document }));
    assert.equal(await readFile(path.join(root, "clean.txt"), "utf8"), "one (main)\ntwo\nthree (child)\n");
    assert.equal(await readFile(path.join(root, "clash.txt"), "utf8"), resolvedClash);

    // A resolution made against contents that have since changed is refused rather than applied to the new contents.
    await writeFile(path.join(childRoot, "clean.txt"), "one\ntwo\nthree (child again)\n");
    const again = (await readWriterIntegration(context, selection)).files.find(file => file.path.join("/") === "clean.txt")!;
    await writeFile(path.join(root, "clean.txt"), "one (main, later)\ntwo\nthree\n");
    await assert.rejects(prepareWriterIntegration(context, { ...selection, files: [{ path: [...again.path], revision: again.revision!, resolution: "x\n" }] }), { code: "git.changed", text_key: "git.error.integration-merge-stale" });
  } finally { vcs.close(); await rm(home, { recursive: true, force: true }); }
});

// BP coding/git conflict markers: the Coding integration editor counts only complete conflict blocks, so a Markdown file
// whose headings are underlined with `=======` can be handed over, and a real conflict block still waits for the person.
test("BP coding conflict markers: a setext heading is not a conflict in the integration editor, a real block still is", () => {
  const source = buildSync({ entryPoints: [fileURLToPath(new URL("../plugins/native/coding/src/browser/conflict-hunks.ts", import.meta.url))],
    bundle: true, write: false, format: "iife", globalName: "CodingHunks", platform: "browser", target: "es2022" }).outputFiles[0]!.text;
  const { hunks, take } = vm.runInNewContext(source + ";CodingHunks") as { hunks(text: string): { ours: string; theirs: string }[]; take(text: string, index: number, how: "ours" | "theirs" | "both"): string };
  const markdown = "Title\n=======\n\nSection\n-------\n\n<<<<<<< not closed\n>>>>>>> nor opened\n";
  assert.equal(hunks(markdown).length, 0, "a setext underline or stray marker line is content");
  const conflicted = "Title\n=======\n<<<<<<< main\nours\n||||||| base\nbase\n=======\ntheirs\n>>>>>>> child\nend\n";
  assert.deepEqual(JSON.parse(JSON.stringify(hunks(conflicted))), [{ ours: "ours\n", theirs: "theirs\n" }], "a complete block is still a conflict");
  assert.equal(take(conflicted, 0, "theirs"), "Title\n=======\ntheirs\nend\n", "taking a side leaves the heading alone");
});
