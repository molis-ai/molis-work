// 115-2: a command the AI runs can serve this Mac's ports while its conversation has the network, and only then (S-agent-network, S-command-sandbox).
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { commandRounds } from "./fixtures/command-round.js";

const SERVER = `const http = require("node:http"), fs = require("node:fs");
const server = http.createServer((_request, response) => response.end("served"));
server.on("error", error => { fs.writeFileSync("answer.txt", error.code); });
server.listen(0, "127.0.0.1", () => fs.writeFileSync("answer.txt", String(server.address().port)));`;

test("a development server the AI starts answers outside the sandbox, and going offline stops it and keeps the next one off", {
  timeout: 60_000, skip: process.platform !== "darwin" && "Linux gives every command a loopback of its own",
}, async t => {
  const f = await commandRounds(t), project = f.owner.project_id, talk = f.adapter.conversation!, answer = join(f.directory, "answer.txt");
  writeFileSync(join(f.directory, "server.cjs"), SERVER);
  await f.permissions.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: project }, project, "workspace-auto");
  const serve = { executable: "node", argv: ["server.cjs"] };
  const answered = async () => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 15))) if (existsSync(answer)) return readFileSync(answer, "utf8");
    throw new Error("the command never started");
  };
  const first = await f.start("Start the server", [serve, { text: "Stopped." }]), session = { runtime_id: "prologue", session_id: first.session_id };
  const origin = `http://127.0.0.1:${await answered()}`;
  assert.equal(await (await fetch(origin)).text(), "served");
  assert.deepEqual(f.queue.list(project, "pending"), [], "nobody is asked");
  await talk.setNetwork(session, "off");
  await assert.rejects(fetch(origin), { name: "TypeError", message: "fetch failed" }, "it stopped with the network");
  assert.equal((await f.next(first)).view?.phase, "completed", "the round goes on without it");

  rmSync(answer);
  const second = await f.start("Start it again", [serve, { text: "Done." }], { session });
  assert.equal(await answered(), "EPERM");
  assert.equal((await f.next(second)).view?.phase, "completed");
});
