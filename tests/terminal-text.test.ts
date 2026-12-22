import assert from "node:assert/strict";
import test from "node:test";
import { terminalText } from "../apps/local-host/dist/terminal-text.js";

const of = (output: string, more: object = {}) => ({ run: Symbol(), written: output.length, output, cols: 40, rows: 10, ...more });

test("a terminal's words are what its screen shows, not the bytes that drew it", async () => {
  assert.deepEqual((await terminalText(of("\u001b[31mred\u001b[0m plain\r\n10%\r55%\r100%\r\n中文宽字\r\n$ "), 0)).lines, ["red plain", "100%", "中文宽字", "$ "]);
});

test("only the lines since the last reading are given, from the one it stopped in", async () => {
  const before = "$ first\r\none\r\n$ ", all = before + "second\r\ntwo\r\n$ ";
  const { lines, clipped } = await terminalText(of(all), before.length);
  assert.deepEqual([lines, clipped], [["$ second", "two", "$ "], false]);
});

test("output older than what the Host keeps is named as left out", async () => {
  const kept = "tail\r\n$ ";
  assert.equal((await terminalText({ ...of(kept), written: 500_000 }, 0)).clipped, true);
});
