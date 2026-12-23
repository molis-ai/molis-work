import assert from "node:assert/strict";
import test from "node:test";

// 104-1b: the Issues page keeps a naming refusal's facts, not a rendered sentence, so a restored capture speaks the current language;
// a reply cut short at the output limit shows the platform's one sentence. The page module reads `t` and `say` once, as it loads.
Object.assign(globalThis, { t: { text: (key: string) => `[${key}]` }, say: { text: () => "" } });
const { invalidNamingNote, issueNoteText } = await import("../plugins/native/issues/src/browser/note.js");

test("104-1b the Issues page note keeps a refused reply's facts and names the platform's sentence for a cut-short one", () => {
  const text = '  {"status":"named",\r\n"title":"保存  🟢 后内容消失  ';
  const cut = JSON.parse(JSON.stringify(invalidNamingNote({ body: { code: "issues.model_reply_invalid", error: "", details: { json_invalid: true, text, truncated: true } } })));
  assert.deepEqual(cut, { reply: text, json_invalid: true as const, truncated: true as const });
  assert.equal(issueNoteText(cut), "[common.model.answer-truncated]");
  const invalid = invalidNamingNote({ body: { code: "issues.model_reply_invalid", error: "", details: { json_invalid: true, text } } });
  assert.deepEqual(invalid, { reply: text, json_invalid: true });
  assert.equal(issueNoteText(invalid), "[issues.naming.incomplete-answer]");
  const validCutText = '{"status":"named","title":"Half cut","type":"bug"}';
  const validCut = invalidNamingNote({ body: { code: "issues.model_reply_invalid", error: "", details: { json_invalid: false, text: validCutText, truncated: true } } });
  assert.deepEqual(validCut, { reply: validCutText, truncated: true });
  assert.equal(issueNoteText(validCut), "[common.model.answer-truncated]");
});
