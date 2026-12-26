import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openGoalBrowser, type SharedGoalChrome } from "./goal-browser.js";
import { pluginFrameBrowser } from "./plugin-frame-browser.js";
import { setProjectDefaultFolder } from "./project-directories-http.js";
import type { TestContext } from "node:test";

/** Git's own page: since C-10 Git renders only in its own frame, never inside Coding's page (SLIM-17 / S-72). */
export async function gitEditor(t: TestContext, conflicts = false, chrome?: SharedGoalChrome) {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, chrome ? { chrome } : {});
  if (!browser) return null;
  assert.ok(browser.projectId);
  const root = join(browser.homeDirectory, "editable-repository");
  await mkdir(root);
  const options = { cwd: root, encoding: "utf8" as const,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } };
  const git = (...command: string[]) => execFileSync("git", command, options).trim();
  git("init", "-q", "-b", "main");
  for (const [name, value] of [["user.name", "Fixture"], ["user.email", "fixture@example.test"],
    ["commit.gpgsign", "false"], ["core.hooksPath", "/dev/null"]]) git("config", "--local", name, value);
  for (const file of ["one.txt", "two.txt"]) await writeFile(join(root, file), `base ${file}\n`);
  git("add", "."); git("commit", "-qm", "Initial");
  if (conflicts) {
    git("checkout", "-qb", "incoming");
    for (const file of ["one.txt", "two.txt"]) await writeFile(join(root, file), `incoming ${file}\n`);
    git("commit", "-qam", "Incoming changes");
    git("checkout", "-q", "main");
    for (const file of ["one.txt", "two.txt"]) await writeFile(join(root, file), `current ${file}\n`);
    git("commit", "-qam", "Current changes");
    const merge = spawnSync("git", ["merge", "incoming"], options);
    assert.equal(merge.status, 1, merge.stderr);
    assert.equal(git("diff", "--name-only", "--diff-filter=U").split("\n").length, 2);
  }
  const workspace = await setProjectDefaultFolder(browser.web, browser.projectId, root);
  const frame = await pluginFrameBrowser(t, browser, builtinPluginUuid("git"));
  const show = async () => {
    // The list, or the file that was open in its place.
    await frame.waitFor("['browser', 'results'].some(part => document.querySelector('[data-git-' + part + ']')?.checkVisibility()) && !document.querySelector('[data-git-refresh]').disabled", 30_000);
  };
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("git")}` }, browser.sessionId));
  await show();
  return { browser, frame, root, show, git, workspace };
}

/** The list, from wherever the page is. */
export async function toList(frame: NonNullable<Awaited<ReturnType<typeof gitEditor>>>["frame"]) {
  if (!await frame.evaluate("document.querySelector('[data-git-browser]').checkVisibility()")) await frame.click("[data-git-close]");
  await frame.waitFor("document.querySelector('[data-git-browser]').checkVisibility()");
}
export async function chooseConflict(frame: NonNullable<Awaited<ReturnType<typeof gitEditor>>>["frame"], position: number) {
  const selector = `[data-git-group=conflicts] [data-git-path]:nth-child(${position})`;
  await toList(frame);
  await frame.click(selector);
}

export async function edit(ctx: NonNullable<Awaited<ReturnType<typeof gitEditor>>>, field: string, text: string, saved = true) {
  await ctx.frame.evaluate(`(() => { const editor = document.querySelector('[data-git-${field}]'); editor.value = ${JSON.stringify(text)}; editor.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  if (saved) await ctx.frame.waitFor("document.querySelector('[data-git-draft-status]').dataset.state === 'ready'");
}
/**
 * The page asks by itself, with nobody pressing: what a press would have approved waits on its card, as what an AI asks for does. A press just before
 * counts for a few seconds, so the person first turns to something outside the page, where the shell takes back what that press allowed.
 */
export async function askUnpressed({ browser, frame }: Pick<NonNullable<Awaited<ReturnType<typeof gitEditor>>>, "browser" | "frame">, selector: string) {
  await browser.evaluate("document.querySelector('[data-bar-menu=projects]').focus()");
  await browser.waitFor("document.activeElement.matches('[data-bar-menu=projects]')");
  await frame.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
export async function decide(ctx: NonNullable<Awaited<ReturnType<typeof gitEditor>>>, decision: "approve" | "reject") {
  const selector = `[data-host-review-slot] [data-agent-review-${decision}]`;
  await ctx.browser.waitFor(`(() => {
    const control = document.querySelector(${JSON.stringify(selector)});
    if (!control?.checkVisibility() || control.disabled) return false;
    control.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const rect = control.getBoundingClientRect();
    return control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })()`);
  await ctx.browser.click(selector);
  await confirmWhenAsked(ctx.browser, selector);
}
/** The Host asks again only about a card that does not show whole or has not stood still (S-47). Either way the person has decided once this returns. */
export async function confirmWhenAsked(browser: { waitFor(condition: string, timeoutMs?: number): Promise<unknown>; evaluate<T>(expression: string): Promise<T>; click(selector: string): Promise<void> }, pressed: string) {
  const asked = "[data-page-dialog=confirm][open] [type=submit]";
  await browser.waitFor(`document.querySelector(${JSON.stringify(asked)})?.checkVisibility() || !document.querySelector(${JSON.stringify(pressed)})?.checkVisibility()`, 20_000);
  if (await browser.evaluate<boolean>(`document.querySelector(${JSON.stringify(asked)}) !== null`)) await browser.click(asked);
}
