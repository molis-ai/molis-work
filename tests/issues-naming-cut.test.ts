import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostUiText, LOCALE_COOKIE, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";

// 104-1b: Issues' two naming routes and the page note they feed. Kept apart from issue-naming.test.ts, which loads Issues' built
// package: this file reads the page's note module from source (a test loads a package from one side only).
installHostUiText();
const issuesEnglish = JSON.parse(readFileSync(new URL("../plugins/native/issues/locales/en.json", import.meta.url), "utf8")).messages as Record<string, string>;
type IssueListItem = { id: string; title: string; description: string };

function cut(text: string): Response {
  const events = [
    { type: "message_start", message: { id: "cut", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

test("104-1b both Issues naming routes keep cut-short replies without saving or asking again", async t => {
  // Give the page's note renderer the Host's text tools, as the workbench does before loading a client.
  const prior = { t: globalThis.t, say: globalThis.say };
  Object.assign(globalThis, { t: uiText, say });
  t.after(() => { Object.assign(globalThis, prior); });
  const { invalidNamingNote, issueNoteText } = await import("../plugins/native/issues/src/browser/note.js");
  const home = await mkdtemp(join(tmpdir(), "issues-cut-"));
  const text = '  {"status":"named",\r\n"title":"保存  🟢 后内容消失  ';
  const model = await recordingTextModel(t, home, () => cut(text));
  const f = await serveHomeRuntime(t, { homeDirectory: home, completeText: undefined });
  const space = await f.personal([builtinPluginUuid("issues")]);
  const base = `/projects/${space.project_id}/api/plugins/${builtinPluginUuid("issues")}`;
  const post = (path: string, body: unknown) => f.request(`${base}/${path}`, { method: "POST", headers: { cookie: `${LOCALE_COOKIE}=en` }, body });
  const draft_id = crypto.randomUUID(), description = "  Saving loses  my changes.\r\n保存后消失。  ";
  assert.equal((await post("prepare", { draft_id, description })).status, 200);
  for (const [path, body] of [["name-draft", { draft_id }], ["suggest-name", { description }]] as const) {
    await t.test(path, async () => {
      const before = model.requests.length;
      const response = await post(path, body);
      assert.equal(response.status, 502);
      assert.equal(model.requests.length, before + 1);
      const failure = await response.json() as { code: string; error: string; details: unknown };
      assert.equal(failure.code, "issues.model_reply_invalid");
      assert.deepEqual(failure.details, { json_invalid: true, text, truncated: true });
      assert.notEqual(failure.error, issuesEnglish["issues.naming.incomplete-answer"], "cut short, not an incomplete answer");
      const restored = JSON.parse(JSON.stringify(invalidNamingNote({ body: failure })));
      assert.equal(restored.reply, text);
      assert.equal(restored.json_invalid, true);
      assert.equal(restored.truncated, true);
      for (const locale of ["zh", "en", "ja"] as const) {
        runWithLocale(locale, () => assert.equal(issueNoteText(restored), uiText.text("common.model.answer-truncated")));
      }
    });
  }
  const list = async () => (await (await f.request(`${base}/list`)).json() as { items: IssueListItem[] }).items;
  assert.deepEqual(await list(), []);
  const title = "Changes disappear on save";
  assert.equal((await post("capture", { draft_id, title, type: "bug" })).status, 200);
  assert.deepEqual((await list()).map(item => [item.id, item.title, item.description]), [[draft_id, title, description]]);
  assert.equal(model.requests.length, 2, "saving the held draft by hand never asks the model again");
});

