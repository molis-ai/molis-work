import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ExternalSessionBoardView, ExternalSessionListOutput } from "@molis-ai/molis-work-contracts/services/sessions";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { CODING_OPEN } from "./fixtures/coding-composer.js";
import { openConversation, TASK_COLUMN_SHOWN } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { pageText } from "./fixtures/page-text.js";
import { writeSessionTools } from "./fixtures/session-tools.js";

const PERSON: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };

// 115-6: the session page puts a session on the task board of the project's latest conversation, and the board leads back to it.
test("a session followed from its menu runs on Coding's task board, and its line there opens the session", { timeout: 240_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "molis-follow-page-"))), user = path.join(root, "user"), bin = path.join(root, "bin"), web = path.join(root, "web"), id = randomUUID();
  t.after(async () => {
    for (const pid of (await readFile(path.join(user, "commands"), "utf8").catch(() => "")).split("\n").filter(Boolean)) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone */ }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (const dir of [path.join(user, ".claude/projects/p"), bin, web]) await mkdir(dir, { recursive: true });
  await writeSessionTools(bin);
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: web, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: "Check the mobile layout" } })}\n`);
  const { home, page, id: talk, start, at, column } = await openConversation(t, () => cogniaModelResponse("Reviewed."), "", { sessions: { homeRoot: user, env: { PATH: bin, HOME: user } } });
  const project = home.project.project_id, service = home.host.sessions!.service;
  await service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, PERSON);
  await service.waitForDiscoveryIdle();
  const session_key = (await home.call<ExternalSessionListOutput>(project, "/api/sessions/list?view=all")).body.sessions[0]!.session_key;
  await service.attributionSet({ session_key, decision: { kind: "project", project_id: project } }, PERSON);

  const item = "document.querySelector('[data-session-board]')", ready = `${item}?.getAttribute('aria-busy') === 'false'`;
  const menu = async () => {
    await page.command("Page.navigate", { url: `${home.origin}/projects/${project}/?openPlugin=sessions` });
    // The workbench comes back to the session that was open.
    await page.wait(`Boolean(${item}) || document.querySelector('[data-session-key="${session_key}"]')?.checkVisibility()`, { timeoutMs: 30_000 });
    if (!await page.evaluate(`Boolean(${item})`)) await page.click(`[data-session-key="${session_key}"]`);
    await page.wait(`Boolean(${item})`, { timeoutMs: 30_000 });
    await page.click("[data-sessions-detail] .sessions-menu summary");
    await page.wait(ready, { timeoutMs: 30_000 });
  };
  await menu();
  assert.deepEqual(await page.evaluate(`[${item}.disabled, ${item}.querySelector('small').textContent]`), [true, "此项目当前没有可添加到任务板的对话。"], "why it cannot be followed yet is said in place");
  await home.ended(await start("Review the release."));
  await menu();
  await page.click("[data-session-board]");
  await page.wait("document.querySelector('[data-toast]')?.textContent.includes('仅显示标题和进度')", { timeoutMs: 30_000 });
  assert.equal((await home.call<ExternalSessionBoardView>(project, "/api/sessions/board", { session_key })).body.on?.title, "Release review");

  await page.command("Page.navigate", { url: `${home.origin}/projects/${project}/?openPlugin=${CODING_PLUGIN_ID}` });
  const frame = await at(`[data-work-surface="${CODING_PLUGIN_ID}"]`);
  await frame.waitFor(`document.querySelector('[data-coding-session="${talk}"]')?.checkVisibility()`, 30_000);
  await frame.click(`[data-coding-session="${talk}"]`);
  await page.wait(CODING_OPEN, { timeoutMs: 30_000 });
  await service.control.send({ session_key, message_id: randomUUID(), text: "slow" }, PERSON);
  await page.wait(TASK_COLUMN_SHOWN, { timeoutMs: 30_000 });
  const side = await column(), line = "[data-coding-tasks] button[data-task]";
  const running = line + "[data-state=running]";
  await side.waitFor(`document.querySelector('${running}')?.textContent.includes('Check the mobile layout')`, 30_000);
  const task = await side.evaluate<string>(`document.querySelector('${running}').dataset.task`);
  assert.ok(task);
  await service.control.stop({ session_key }, PERSON);
  const held = line + `[data-state=held][data-task=${JSON.stringify(task)}]`;
  const paused = pageText("zh", "coding")("coding.tasks.held");
  await side.waitFor(`document.querySelector(${JSON.stringify(held)})?.textContent.includes(${JSON.stringify(paused)})`, 30_000);
  assert.ok(await side.evaluate<boolean>(`document.querySelector(${JSON.stringify(held)}).textContent.includes('Check the mobile layout')`));
  // Once the project's sessions are followed, the same line names the tool and counts what came that the person has not seen.
  const person = { ...PERSON, project_id: project };
  await service.follows.set({ following: true }, person);
  await service.follows.check();
  await appendFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "assistant", uuid: randomUUID(), sessionId: id, cwd: web, timestamp: new Date().toISOString(), message: { role: "assistant", content: "It fits at 390 px." } })}\n`);
  await service.follows.check();
  const fresh = pageText("zh", "coding")("coding.tasks.fresh", { count: 1 });
  await side.waitFor(`(text => text.includes(${JSON.stringify(fresh)}) && text.includes('Claude Code'))(document.querySelector(${JSON.stringify(held)})?.textContent ?? '')`, 30_000);
  await side.click(held, 1, "center", 30_000);
  await page.wait(`document.querySelector('[data-sessions-detail] .sessions-detail-title')?.checkVisibility() && document.querySelector('.sessions-detail-title').textContent === 'Check the mobile layout'`, { timeoutMs: 30_000 });
});
