import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TestContext } from "node:test";
import { WebSocket } from "ws";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, WEB_CONTROL_TOKEN_RELATIVE_PATH } from "@molis-ai/molis-work-app-local-host";
import { recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";

/** Starts `program` as a live project terminal through whatever door the Host offers (a plugin's `services.terminal`; the `/pty` channel only
 * attaches) and answers its panel. */
export type EntryTerminalStart = (program: { command: string; args: string[] }) => Promise<string>;

export function entryRequestHeaders(home: string, origin: string): Record<string, string> {
  return { origin, "content-type": "application/json", "x-molis-work-control-token": readFileSync(join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8").trim(), "x-molis-work-idempotency-key": randomUUID() };
}

export async function seedEntryProject(homeDirectory: string) {
  // A fresh catalog can plan membership before installation. Consent needs the actual
  // install's confirmed grants in this account's Home, before the desktop child opens it.
  await new MolisWorkLocalHost({ homeDirectory, completeText: null }).close();
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory });
  try {
    const { project_id: projectId } = await catalog.createProject({ display_name: "Shutdown stream fixture", actor_id: "test-user" });
    const pluginId = builtinPluginUuid("git");
    catalog.addProjectPlugin({ project_id: projectId, plugin_id: pluginId, actor_id: "test-user" });
    await recordProjectEnabledConsentAtHome(homeDirectory, projectId, [pluginId]);
    return { projectId, pluginId, workspaceId: catalog.defaultDirectory(projectId).workspace_id };
  } finally { await catalog.close(); }
}

/**
 * The actual IM HTTP/session/room/SSE owners; no replacement stream handler. In the order the page goes: connecting says who is signed in
 * and answers with that person's discussion session, which everything after it uses.
 */
export async function openEntryEventStream(t: TestContext, origin: string, home: string, projectId: string, identityHeaders: Record<string, string> = {}) {
  const post = async (route: string, cookie?: string) => {
    const response = await fetch(origin + route, { method: "POST", headers: { ...entryRequestHeaders(home, origin), ...identityHeaders, ...(cookie ? { cookie } : {}) }, body: "{}" });
    assert.equal(response.status, 200, await response.clone().text());
    return response;
  };
  const cookie = (await post("/projects/" + projectId + "/api/im/connect")).headers.get("set-cookie")!.split(";")[0]!;
  const session = await fetch(origin + "/im/api/session", { headers: { ...identityHeaders, cookie } });
  assert.equal(session.status, 200);
  assert.ok((await session.json() as { member: { display_name: string } | null }).member?.display_name, "the person signed in is known without giving a name");
  const { room } = await (await post("/im/api/projects/" + projectId + "/room", cookie)).json() as { room: { id: string } };
  const response = await fetch(origin + "/im/api/rooms/" + room.id + "/events", { headers: { ...identityHeaders, cookie } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  const reader = response.body!.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /event: ready/);
  let ended = false;
  const closed = (async () => {
    try { while (!(await reader.read()).done) { /* A live SSE may heartbeat before shutdown. */ } }
    catch { /* A stopped transport may end with a reset rather than an SSE trailer. */ }
    ended = true;
  })();
  t.after(async () => { await reader.cancel().catch(() => undefined); await closed; });
  return { closed, ended: () => ended };
}

// The PTY child writes its pid with writeFileSync, which creates the file before it fills it: until the number is there, the file names
// no process (Number("") is 0). The same reading as pidIn in tests/ci-linux-probe.test.ts and waitForPid in tests/ci-product-subset.test.ts.
function pidIn(file: string): number {
  const pid = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : 0;
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; return false; }
}

/** Real authenticated PTY WebSocket attached to a real child `start` started, owned by the Host's PTY. */
export async function openEntryTerminal(t: TestContext, origin: string, home: string, start: EntryTerminalStart, identityHeaders: Record<string, string> = {}) {
  const socket = new WebSocket(origin.replace("http:", "ws:") + "/pty", { origin, headers: identityHeaders });
  const closed = new Promise<void>(resolve => { socket.once("close", resolve); });
  await once(socket, "open");
  const ready = once(socket, "message");
  socket.send(JSON.stringify({ type: "auth", token: readFileSync(join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH), "utf8").trim() }));
  assert.equal(JSON.parse(String((await ready)[0])).type, "ready");
  const pidFile = join(home, "shutdown-pty.pid");
  let pid: number | undefined;
  t.after(async () => {
    socket.terminate(); await closed;
    const child = pid ?? pidIn(pidFile);
    if (child && processAlive(child)) process.kill(child, "SIGKILL");
  });
  const panelId = await start({ command: process.execPath, args: ["-e", 'require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)', pidFile] });
  const spawned = once(socket, "message");
  socket.send(JSON.stringify({ type: "spawn", panelId, attachOnly: true }));
  const reply = JSON.parse(String((await spawned)[0]));
  const until = Date.now() + 2000;
  while (pidIn(pidFile) === 0 && Date.now() < until) await delay(20);
  const observedPid = pidIn(pidFile);
  if (observedPid) pid = observedPid;
  assert.equal(reply.type, "spawned");
  assert.ok(existsSync(pidFile), "the real PTY child started");
  assert.ok(Number.isSafeInteger(observedPid) && observedPid > 0 && processAlive(observedPid));
  const stopped = async () => {
    const deadline = Date.now() + 1500;
    while (processAlive(pid!) && Date.now() < deadline) await delay(20);
    assert.equal(processAlive(pid!), false, "the server close owner killed its real PTY child");
  };
  return { socket, closed, stopped };
}
