// What the work line shows on one line: a name a person gave and what is to be approved as they are, a model's Markdown without its marks (decision 91).
import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { plainLine, renderLineEvent, renderStackCard } from "../apps/workbench/dist/work-line-parts.js";

test("R-63 a name with underscores, stars or a leading number is not taken for Markdown", () => {
  installHostUiText();
  const owner = { name: "Assistant", glyph: "sparkle" as const };
  for (const title of ["修一下 __init__.py 里的 __all__", "2024. 年度总结", "- 待定 - 名单", "# 频道", "给 *.ts 加检查"]) {
    const html = renderLineEvent({ id: "1", title, kind: "", owner, state: "wait", stateLabel: "", note: "**先**看 `README`" } as never);
    assert.ok(html.includes(`<span class="work-event-name">${title}</span>`), title);
    assert.ok(html.includes("先看 README"));
  }
  const command = "rm -rf `cat **/list.txt` && ls *.ts *.js";
  const card = (decision?: object) => renderStackCard({ id: "1", title: "清理", owner, more: 0, ask: command, ...(decision ? { decision } : {}) } as never);
  assert.ok(card({ task: "t", id: "d", busy: false, answers: ["approve"] }).includes("rm -rf `cat **/list.txt` &amp;&amp; ls *.ts *.js"), "what is approved is what will run");
});

test("R-63 one line of a model's words loses the marks and keeps every word", () => {
  for (const [said, shown] of [["## 要点\n- 先看 **范围**\n- 再看 [说明](https://example.com/a_b)", "要点 先看 范围 再看 说明"], ["1. 甲\n2. 乙", "甲 乙"], ["2024. 总结", "2024. 总结"],
    ["改 `__init__.py` 和 a__b__c", "改 __init__.py 和 a__b__c"], ["5 ** 2 和 ~~旧~~ 新", "5 ** 2 和 旧 新"], ["```ts\nconst a = 1;\n```", "const a = 1;"]] as const) assert.equal(plainLine(said), shown);
});
