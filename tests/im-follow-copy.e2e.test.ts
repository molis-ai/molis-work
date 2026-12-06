import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

// BLIND-25 + VUX-26: native right-rail project discussion preserves DOM across SSE updates, follows at the end,
// stays put when a reader scrolls up, and returns to latest via the jump pill.
test("RAC-129-IM / VUX-26 BLIND-25: native discussion preserves DOM, follows at the end, and stays put for a reader", { timeout: 120_000 }, async t => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  await waitFor("document.querySelector('[data-side-tabs] [data-side-tab][aria-selected=true]')");
  await click("[data-side-tab=\"discussion\"]");
  await waitFor("document.querySelector('[data-discussion-dock]')?.checkVisibility()", 20_000);
  // First visit prompts for a display name inline.
  await waitFor("document.querySelector('[data-discussion-dock-name-form] input')?.checkVisibility()", 20_000);
  await evaluate(`(() => { const form = document.querySelector('[data-discussion-dock-name-form]'); form.querySelector('input').value = '读者'; form.requestSubmit(); })()`);
  await waitFor("document.querySelector('[data-discussion-dock-name-gate]')?.hidden === true", 20_000);
  const stream = "document.querySelector('[data-discussion-dock-messages]')";

  const room = await evaluate<string>(`(async () => {
    const answer = await fetch('/im/api/projects/' + ${JSON.stringify(projectId)} + '/room', { credentials: 'same-origin', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return (await answer.json()).room.id; })()`);
  const post = (body: string) => evaluate<number>(`fetch('/im/api/rooms/${room}/messages', { credentials: 'same-origin', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: crypto.randomUUID(), body: ${JSON.stringify(body)} }) }).then((r) => r.status)`);
  for (let index = 1; index <= 30; index++) assert.equal(await post(`第 ${index} 条：${"把要说的事说清楚。".repeat(4)}`), 200);
  await waitFor(`${stream}.textContent.includes('第 30 条')`, 20_000);
  await waitFor(`${stream}.dataset.follow === 'following' && ${stream}.scrollHeight - ${stream}.scrollTop - ${stream}.clientHeight <= 2`);
  await evaluate(`window.__rac129Row = ${stream}.querySelector('[data-message]')`);

  // Scroll up: detached; new message arrives without moving the reader, and 回到最新消息 appears.
  const box = await evaluate<{ x: number; y: number }>(`(() => { const r = ${stream}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await command("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: -600 }, sessionId);
  await waitFor(`${stream}.dataset.follow === 'detached'`);
  await new Promise(resolve => setTimeout(resolve, 300));
  const reading = await evaluate<number>(`${stream}.scrollTop`);
  assert.equal(await post("第 31 条：读者往上看时到的"), 200);
  await waitFor(`${stream}.textContent.includes('第 31 条')`, 20_000);
  await waitFor("document.querySelector('[data-discussion-dock-latest]').hidden === false");
  assert.equal(await evaluate<number>(`${stream}.scrollTop`), reading, "a message arriving does not move a reader who scrolled up");
  assert.equal(await evaluate<boolean>(`(() => { const old = window.__rac129Row; return old.isConnected && ${stream}.querySelector('[data-message="' + CSS.escape(old.dataset.message) + '"]') === old; })()`), true, "unchanged message DOM survives SSE redraw");

  await click("[data-discussion-dock-latest]");
  await waitFor(`${stream}.dataset.follow === 'following' && ${stream}.scrollHeight - ${stream}.scrollTop - ${stream}.clientHeight <= 2`, 10_000);
  await waitFor("document.querySelector('[data-discussion-dock-latest]').hidden === true");
});
