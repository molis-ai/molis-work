import assert from "node:assert/strict";
import test from "node:test";
import { ERASED_MARK as M, erasedParts, withoutPassages } from "@molis-ai/molis-work-contracts/services/memory-erase";

// 「抹掉几个字」: the page shows, before anything is done, exactly what the service does.
test("erased words go wherever they stand, the longest first, and the parts say which passage took what", () => {
  const cases: [string, string[], string][] = [
    ["门禁 2580，备用 25809", ["2580"], `门禁 ${M}，备用 ${M}9`],
    ["门禁 2580，备用 25809", ["2580", "25809"], `门禁 ${M}，备用 ${M}`],
    ["aaaa b aa", ["aa"], `${M}${M} b ${M}`],
    ["密码 ab-cd，ab 也是", ["ab-cd"], `密码 ${M}，ab 也是`],
    ["没有要抹的", ["2580"], "没有要抹的"],
    ["一样", [""], "一样"],
  ];
  for (const [text, passages, left] of cases) {
    assert.equal(withoutPassages(text, passages), left, text);
    const parts = erasedParts(text, passages);
    assert.equal(parts.map(part => part.text).join(""), text, "no word is lost or said twice");
    let at = 0;
    for (const part of parts) { assert.equal(part.from, at); at += part.text.length; assert.ok(part.passage === undefined || part.passage === part.text); }
  }
});
