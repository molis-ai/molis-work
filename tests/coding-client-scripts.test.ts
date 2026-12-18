import assert from "node:assert/strict";
import test from "node:test";
import { codingFirstPaint, loadCodingClient } from "./coding-page.js";

test("Coding's registered module paints the active directory from the initial page data", async () => {
  await loadCodingClient();
  const data = { sessions: [{ session_id: "first", state: "idle", title: "Confirm <label>", updated_at: "2026-05-03T18:30:00Z" }] };
  const html = codingFirstPaint("p1", data, "en");
  assert.match(html, /data-coding-session="first"/);
  assert.ok(html.includes("Confirm &lt;label&gt;"));
  assert.ok(html.includes('data-coding-rules-settings="/projects/p1/settings/workspaces"'));
  assert.ok(html.includes('href="/settings/runtimes?client=agent%3Aprologue&amp;project=p1"'));
  assert.doesNotMatch(html, /data-coding-settings|data-git-browser|data-companion=/);
  assert.throws(() => codingFirstPaint("p1", undefined), /directory unavailable/i);
});
