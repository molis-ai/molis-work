import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { codingMentions } from "../plugins/native/coding/src/browser/mentions.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

test("ja in Los Angeles: explain a missing service, then offer all the definitions it supplies when installed", async t => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const ja = pageTextForPacks("ja", [shippedPagePack("coding", "ja")]);
  const file = "項目.custom", signal = new AbortController().signal;
  let result: WorkspaceSymbols = { outcome: "no-service" };
  const picker = codingMentions({ translate: ja, workspace: () => "project", files: async () => ({ files: [file] }), symbols: async () => result });
  await assert.rejects(picker(file + "#", signal), { message: ja("coding.palette.no-service") });

  const names = [...Array.from({ length: 350 }, (_, index) => "項目" + index), "最後の定義"];
  result = { outcome: "symbols", fingerprint: "revision", symbols: names.map((name, line) => ({
    name, range: { start: { line, character: 0 }, end: { line, character: name.length } },
  })) };
  assert.deepEqual((await picker(file + "#", signal)).map(row => row.title), names);
  assert.deepEqual((await picker(file + "#最後", signal)).map(row => row.insert), ["@" + file + "#最後の定義"]);
});
