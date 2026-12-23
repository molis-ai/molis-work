import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitSnapshot } from "../apps/local-host/dist/configured-sources.js";
import { readSource } from "@molis-ai/molis-work-host-base";
import { repositoryDns, RESEARCH_REVISION } from "./fixtures/research-library.js";

test("a withdrawn pull and arbitrary request headers are refused before any dispatch", async () => {
  const url = new URL("https://example.com/feed");
  let sent = 0;
  const ports = { async fetch() { sent++; return new Response("unused"); } };
  const call = { signal: new AbortController().signal, current() {}, async beforeEffect() {} };
  for (const fields of [{ address: "https://other.example/" }, { Cookie: "x" }, { Authorization: "x" }, { etag: "header\r\nmore" }]) {
    await assert.rejects(readSource(url, "typed", fields as never, call, ports), { code: "provider_protocol_invalid" });
  }
  await assert.rejects(readSource(url, "typed", undefined, { ...call, async beforeEffect() { throw new Error("withdrawn"); } }, ports), /withdrawn/u);
  assert.equal(sent, 0);
});

test("a snapshot rejects escapes, links and large files, pins its reads and cleans up after cancellation", async t => {
  const home = await mkdtemp(join(tmpdir(), "snapshot-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  repositoryDns(t, "93.184.216.34");
  const controller = new AbortController(), { signal } = controller;
  const call = { signal, current: () => signal.throwIfAborted(), async beforeEffect() { signal.throwIfAborted(); } };
  const reads: string[] = [];
  const snapshot = gitSnapshot(home, new URL("https://example.com/a/b.git"), call, async (_, args, _signal, resolve) => {
    assert.equal(resolve, "example.com:443:93.184.216.34");
    if (args[0] === "rev-parse") return RESEARCH_REVISION;
    if (args[0] === "ls-tree") return "100644 blob a 2\tok\0" + "120000 blob b 3\tlink\0" + "100644 blob c 16777217\tlarge\0" + "100644 blob d 4\t../outside\0";
    if (args[0] === "cat-file") { reads.push(args[2]!); controller.abort(); }
    return "";
  });
  try {
    const { readText } = await snapshot.snapshot();
    for (const path of ["../outside", "/outside", "link", "main:ok"]) await assert.rejects(readText(path), /regular file in this snapshot/u);
    await assert.rejects(readText("large"), /Snapshot file too large/u);
    assert.deepEqual(reads, []);
    await assert.rejects(readText("ok"), { name: "AbortError" });
    assert.deepEqual(reads, [RESEARCH_REVISION + ":ok"]);
  } finally { await snapshot.close(); }
  assert.deepEqual(await readdir(join(home, "cache", "temp")), []);
});
