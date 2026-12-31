import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { attachMolisWorkPtySocket } from "@molis-ai/molis-work-app-local-host/testing";
import { listenerAttachments } from "./fixtures/web-core-attachments.js";

const MB = 1024 * 1024, TOTAL = 60 * MB;

async function terminal(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "molis-slow-page-")), server = createServer(), connections = new Set<Socket>(), token = ["fixture", "slow", "page"].join("-");
  server.on("connection", socket => { connections.add(socket); socket.once("close", () => connections.delete(socket)); });
  const pty = attachMolisWorkPtySocket(listenerAttachments(server), token, home);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { pty.killAll(); for (const socket of connections) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  let printed = 0;
  const page = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/pty`), got = { bytes: 0, text: "", closed: false };
    socket.on("message", raw => { const message = JSON.parse(raw.toString()) as { type: string; data?: string }; if (message.type === "data") { got.bytes += message.data!.length; got.text = (got.text + message.data!).slice(-200); } });
    socket.on("close", () => { got.closed = true; });
    t.after(() => socket.terminate());
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
    socket.send(JSON.stringify({ type: "auth", token }));
    await new Promise<void>(resolve => socket.once("message", () => resolve()));
    return { socket, got };
  };
  const start = () => {
    pty.spawn({ panelId: "loud", command: "/bin/sh", args: ["-c", `head -c ${TOTAL} /dev/zero | tr '\\0' x; echo; echo ALL-PRINTED; exec cat`], cwd: home });
    pty.follow("loud", () => ({ print(data: string) { printed += data.length; }, resize() {} }));
  };
  return { pty, page, start, printed: () => printed };
}

const until = async (holds: () => boolean, what: string, ms = 30_000) => {
  for (const end = Date.now() + ms; !holds();) { assert.ok(Date.now() < end, what); await new Promise(resolve => setTimeout(resolve, 20)); }
};
/** The program printed nothing more for a while. */
const settled = async (printed: () => number) => { for (let before = -1; before !== printed();) { before = printed(); await new Promise(resolve => setTimeout(resolve, 400)); } };

test("a page that takes nothing holds the program instead of the Host keeping all it prints, and gets every byte once it reads on", { timeout: 60_000 }, async t => {
  const f = await terminal(t), { socket, got } = await f.page();
  socket.pause();
  f.start();
  await until(() => f.printed() > 0, "the program prints");
  await settled(f.printed);
  assert.ok(f.printed() < TOTAL / 2, `the program waits: ${f.printed()} of ${TOTAL} characters were taken`);
  socket.resume();
  await until(() => got.text.includes("ALL-PRINTED"), "the rest arrives");
  assert.ok(got.bytes >= TOTAL, "nothing was dropped on the way");
  assert.equal(got.closed, false);
});

test("a page that stays that far behind is let go, so the program and the other pages go on", { timeout: 60_000 }, async t => {
  const f = await terminal(t), stuck = await f.page(), reading = await f.page();
  stuck.socket.pause();
  f.start();
  await until(() => reading.got.text.includes("ALL-PRINTED"), "the other page has it all");
  assert.ok(reading.got.bytes >= TOTAL);
  assert.ok(f.pty.alive("loud"));
});
