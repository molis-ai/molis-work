import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { openEntryEventStream, openEntryTerminal, seedEntryProject, entryRequestHeaders } from "./fixtures/desktop-entry-streams.js";
import { desktopEntryAccount } from "./fixtures/desktop-entry-account.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const cliEntry = join(root, "dist/cli/main.js");
const webEntry = join(root, "dist/web/server.js");
const preload = fileURLToPath(new URL("./fixtures/desktop-entry-faults.mjs", import.meta.url));
for (const entry of [cliEntry, webEntry]) assert.ok(existsSync(entry), "Desktop launcher build is missing; run pnpm build");
const flags = ["--no-warnings", "--unhandled-rejections=strict", "--experimental-test-module-mocks"];

interface Observed {
  transport: number; transportClosed: boolean; host: number; hostClosed: boolean;
  args: string[]; order: string[];
  pendingClosed?: boolean;
  socketCloseDropped?: boolean;
}
interface Exit { code: number | null; signal: NodeJS.Signals | null }

function home(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), "molis-desktop-entry-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function cli(t: TestContext, args: string[], mode?: string) {
  const directory = home(t), report = join(directory, "observed.json");
  const result = spawnSync(process.execPath, [...flags, ...(mode ? ["--import", preload] : []), cliEntry, ...args], {
    cwd: root, encoding: "utf8", timeout: 15_000,
    env: { ...process.env, MOLIS_WORK_HOME: directory, MOLIS_WORK_DEBUG: "", MOLIS_WORK_LOCALE: "en",
      MOLIS_WORK_TEST_DESKTOP_FAULT: mode, MOLIS_WORK_TEST_DESKTOP_REPORT: report },
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null, result.stderr);
  return { ...result, directory, observed: mode ? JSON.parse(readFileSync(report, "utf8")) as Observed : undefined };
}

async function message(child: ChildProcess, exited: Promise<Exit>, stderr: () => string = () => "", timeout = 10_000): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await Promise.race([
      once(child, "message", { signal: controller.signal }).then(([value]) => value as Record<string, unknown>),
      exited.then(value => { throw new Error(`Desktop exited before its IPC handshake: ${JSON.stringify(value)}\n${stderr()}`); }),
    ]);
  } finally {
    clearTimeout(timer); controller.abort();
  }
}

/** `waits`: the milliseconds a test itself lets pass while the entry runs. */
async function web(t: TestContext, mode: string, prepare?: typeof seedEntryProject, waits = 0) {
  const directory = mkdtempSync(join(tmpdir(), "molis-desktop-entry-")), report = join(directory, "observed.json");
  const account = await desktopEntryAccount(t);
  const businessHome = await account.prepareHome(directory);
  let project;
  try { project = await prepare?.(businessHome); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
  const child = spawn(process.execPath, [...flags, "--import", preload, webEntry, "--home", directory, "--port", String(account.webPort)], {
    cwd: root, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...process.env, MOLIS_WORK_HOME: directory, MOLIS_WORK_DEBUG: "",
      ...account.environment,
      MOLIS_WORK_TEST_DESKTOP_FAULT: mode, MOLIS_WORK_TEST_DESKTOP_REPORT: report },
  });
  let stdout = "", stderr = "";
  child.stdout!.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr!.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const exited = new Promise<Exit>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  let deadline: NodeJS.Timeout | undefined;
  const reapAfter = (ms: number) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => child.kill("SIGKILL"), ms).unref();
  };
  child.once("close", () => clearTimeout(deadline));
  t.after(async () => {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    } finally {
      clearTimeout(deadline); rmSync(directory, { recursive: true, force: true });
    }
  });
  // Observe the preload separately. Arm the existing 10s handshake before letting the launcher run.
  const loaded = await message(child, exited, () => stderr, 30_000);
  assert.equal(loaded.type, "preloaded", stderr);
  const listening = message(child, exited, () => stderr);
  child.send({ type: "start" });
  const ready = await listening;
  assert.equal(ready.type, "ready", stderr);
  assert.equal(typeof ready.port, "number");
  const origin = `http://127.0.0.1:${ready.port}`;
  reapAfter(25_000 + waits);
  const identityHeaders = await account.login(directory, origin);
  // D0169: measure the actual 12s shutdown from the first signal, with 3s for the parent to observe exit.
  // A repeated signal goes straight to the child without moving this deadline.
  const stop = (signal: "SIGINT" | "SIGTERM") => {
    reapAfter(15_000);
    return child.kill(signal);
  };
  return { directory, businessHome, project, identityHeaders, child, stop, exited, origin, stdout: () => stdout, stderr: () => stderr,
    observed: () => JSON.parse(readFileSync(report, "utf8")) as Observed };
}

function log(stderr: string, directory: string, event: string, area: string, error = true) {
  const lines = stderr.trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 1, stderr);
  const { at, ...entry } = JSON.parse(lines[0]) as { at: string; [key: string]: unknown };
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.equal(entry.level, "error");
  assert.equal(entry.area, area);
  assert.equal(entry.event, event);
  assert.deepEqual(entry.error, error ? { name: "Error", code: "EIO" } : undefined);
  assert.doesNotMatch(stderr, /desktop-private|personal|stack|message/);
  assert.equal(stderr.includes(directory), false);
  return entry;
}

// Each process entry loads its own module graph from the build, starting from itself: a module cycle that reads a value before its
// module has run breaks only the entries that reach that module first (batch 113 W1-f ①b broke `im-server` this way). The material workers
// start their one job as they load and answer it first; with no job given that answer is a refusal, and only the load is checked here.
// The ExtensionHost is its own process, bundled on its own (`apps/local-host` build); its relay and per-plugin worker start from the data
// their owner hands them and are loaded by the ExtensionHost tests, which start them for real: `tests/code-package.test.ts` has no darwin
// skip, runs on Linux too, imports `ExtensionHost` by package name (so `dist/extension-host/host-relay.js`) and starts
// `dist/extension-host-process/extension-host.js` with node, whose code packages then load `dist/extension-host-process/worker.js`.
const processEntries = [
  cliEntry, webEntry, join(root, "dist/mcp/server.js"),
  ...["index", "im-server"].map(name => join(root, `apps/local-host/dist/${name}.js`)),
  ...["pdf", "documents", "html", "office"].map(name => join(root, `horizontal/materials/dist/material-${name}-worker.js`)),
  join(root, "apps/local-host/dist/extension-host-process/extension-host.js"),
];
test("every Desktop and Host process entry loads from its build output, each from a fresh module graph", async () => {
  for (const entry of processEntries) {
    const worker = new Worker(`import(${JSON.stringify(pathToFileURL(entry).href)}).then(() => require("node:worker_threads").parentPort.postMessage("loaded"))`,
      { eval: true, workerData: { homes: [] }, stdout: true, stderr: true });
    const loaded = await new Promise<unknown>(resolve => {
      worker.on("message", message => { if (message === "loaded") resolve(message); });
      worker.once("error", resolve);
      worker.once("exit", code => resolve(`exited with code ${code} while loading`));
    });
    await worker.terminate();
    assert.equal(loaded, "loaded", `${entry} does not load: ${loaded instanceof Error ? loaded.message : String(loaded)}`);
  }
});

test("RAC-118 Desktop CLI preserves normal help, argument forwarding and returned exit codes", t => {
  const help = cli(t, ["--help"]);
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /^Molis Work commands:/);
  const forwarded = cli(t, ["probe", "desktop-private-argument"], "cli-success");
  assert.equal(forwarded.status, 7);
  assert.equal(forwarded.stderr, "");
  assert.deepEqual(forwarded.observed?.args, ["probe", "desktop-private-argument"]);
});

test("RAC-118 Desktop CLI unexpected rejection exits 1 with one safe structured diagnostic", t => {
  const failed = cli(t, ["probe", "desktop-private-argument"], "cli-reject");
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.deepEqual(failed.observed?.args, ["probe", "desktop-private-argument"]);
  log(failed.stderr, failed.directory, "entry_failed", "cli");
});

/** The desktop shell as the Host meets it: its requests, its two credentials, and the account window's own calls. */
function shellOf(f: Awaited<ReturnType<typeof web>>) {
  const control = readFileSync(join(f.directory, "config", "web-control-token"), "utf8").trim();
  // Written as `shell_call` in the shell's loopback_http.rs writes them: no cookie and none of the headers a browser or `fetch` adds.
  const send = (method: string, path: string, credentials: Record<string, string>, body?: { type: string; bytes: string }) => new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const outgoing = request(f.origin + path, { method, agent: false, headers: { origin: f.origin, connection: "close", ...(body ? { "content-type": body.type, ...("transfer-encoding" in credentials ? {} : { "content-length": String(Buffer.byteLength(body.bytes)) }) } : {}),
      ...(method === "GET" ? {} : { "x-molis-work-idempotency-key": randomUUID() }), ...credentials } }, response => {
      let text = "";
      response.setEncoding("utf8").on("data", chunk => { text += chunk; }).on("end", () => { resolve({ status: response.statusCode!, body: text ? JSON.parse(text) : {} }); });
    });
    outgoing.on("error", reject); outgoing.end(body?.bytes);
  });
  const root = { "x-molis-work-control-token": control }, shell = { ...root, ...f.identityHeaders };
  const personal = (path: string, method = "POST") => send(method, "/api/personal/" + path, shell, method === "GET" ? undefined : { type: "application/json", bytes: "{}" });
  const prepare = async (intent: string) => {
    assert.equal((await personal("status?page=main-window", "GET")).status, 200);
    const started = await personal(`prepare?action=start&page=main-window&intent=${intent}`);
    assert.equal(started.status, 200);
    return started.body.id as string;
  };
  return { control, send, root, shell, personal, prepare };
}

test("the desktop shell's own requests reach the signed-in person's space with both of its credentials, and never with one of them, from a page, during a switch or after sign-out", async t => {
  const f = await web(t, "normal");
  const { control, send, root, shell, personal, prepare } = shellOf(f);
  const items = "/api/platform/shelf/items";
  const admit = (credentials: Record<string, string>, name: string) => send("POST", items, credentials, { type: "application/json",
    bytes: JSON.stringify({ filename: name, bytes_base64: Buffer.from(name).toString("base64") }) });
  const kept = () => readFileSync(join(f.businessHome, "plugin-files", "system.shelf", "catalog.json"), "utf8");

  const taken = await admit(shell, "from-the-shell.txt");
  assert.equal(taken.status, 200, JSON.stringify(taken.body));
  assert.match(kept(), /from-the-shell\.txt/, "it is kept in the signed-in person's own space");
  assert.equal(existsSync(join(f.directory, "plugin-files")), false, "and never in the installation's Home");
  const shelf = await send("GET", "/api/platform/shelf/", shell);
  assert.equal(shelf.status, 200);
  assert.ok(Array.isArray(shelf.body.recipes), "the drop wheel reads its recipes from the same place");
  const journey = randomUUID();
  assert.equal((await send("POST", "/api/onboarding/context", shell, { type: "application/json", bytes: JSON.stringify({ id: journey }) })).status, 201);
  const upload = await send("POST", `/api/onboarding/context/${journey}/files?path=notes.md`, { ...shell, "transfer-encoding": "chunked" }, { type: "application/octet-stream", bytes: "# Notes" });
  assert.equal(upload.status, 201, JSON.stringify(upload.body));

  // 125-3b: what the system shows of the person's notifications, whether or not a window is open.
  withPersonNotices(f.businessHome, true, notices => {
    notices.all.choose({ owner_id: "system.platform", channel_id: "stuck" }, "strong");
    notices.raise("stuck", null, { text: { literal: "The draft was not sent" } }, "draft");
  });
  const listens = (credentials: Record<string, string>) => new Promise<[number, string]>((resolve, reject) => {
    const outgoing = request(f.origin + "/api/events", { agent: false, headers: { origin: f.origin, connection: "close", accept: "text/event-stream", ...credentials } }, response => {
      response.setEncoding("utf8").once("data", (first: string) => { resolve([response.statusCode!, first]); outgoing.destroy(); });
    });
    outgoing.on("error", reject); outgoing.end();
  });
  const [heard, first] = await listens(shell);
  assert.equal(heard, 200);
  assert.match(first, /^event: attention$/m, "a stream starts by having the shell read");
  const shown = await send("GET", "/api/notifications/system", shell);
  assert.deepEqual([shown.status, shown.body.badge, (shown.body.standing as string[]).length], [200, 1, 1], JSON.stringify(shown.body));
  assert.deepEqual([(await listens(root))[0], (await send("GET", "/api/notifications/system", root)).status], [401, 401], "the control token alone hears and reads nothing");

  const refused = async (credentials: Record<string, string>, status: number, why: string) => {
    const before = kept();
    assert.equal((await admit(credentials, "refused.txt")).status, status, why);
    assert.equal(kept(), before, why);
  };
  await refused(root, 401, "the installation's control token alone reaches no account's space");
  await refused(f.identityHeaders, 403, "the native credential alone writes nothing");
  await refused({ ...f.identityHeaders, "x-molis-work-control-token": "x".repeat(control.length) }, 403, "a wrong control token");
  await refused({ ...shell, "x-molis-work-native-session": "x".repeat(43) }, 401, "a wrong native credential");
  for (const page of [{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "cross-site" }, { "x-molis-work-page-session": "page" }, { origin: "https://foreign.test" }] as Array<Record<string, string>>)
    await refused({ ...shell, ...page }, 403, "a page cannot pass for the shell: " + JSON.stringify(page));

  const switching = await prepare("switch");
  await refused(shell, 409, "while an account switch is being prepared");
  assert.equal((await personal(`prepare?action=cancel&page=main-window&id=${switching}`)).status, 200);
  assert.equal((await admit(shell, "after-the-switch-was-called-off.txt")).status, 200);
  const leaving = await prepare("logout");
  assert.equal((await personal(`prepare?action=ack&page=main-window&id=${leaving}`)).status, 200);
  assert.equal((await personal(`logout?page=main-window&preparation=${leaving}`)).status, 200);
  // Neither the shell's native credential, with or without the control token, nor what belonged to the space just left opens anything: not
  // that space, and not the device's own, which every account on this computer shares.
  const own = readFileSync(join(f.businessHome, "config", "web-control-token"), "utf8").trim();
  for (const [held, credentials] of Object.entries({
    "both of its credentials": shell, "the native one alone": f.identityHeaders, "a wrong native one": { ...shell, "x-molis-work-native-session": "x".repeat(43) },
    "the token of the space just left": { "x-molis-work-control-token": own }, "that token and the native one": { ...f.identityHeaders, "x-molis-work-control-token": own },
  })) {
    await refused(credentials, 401, "after signing out: " + held);
    const read = await send("GET", "/api/platform/shelf/", credentials);
    assert.equal(read.status, 401, "after signing out, reading: " + held);
  }
  assert.equal(existsSync(join(f.directory, "plugin-files")), false, "and nothing it carried was kept in the device's own space");
  assert.deepEqual([(await listens(shell))[0], (await send("GET", "/api/notifications/system", shell)).status], [401, 401], "nobody's notifications are shown then");
});

/** Two windows of the signed-in person, each with its own page session, and Shelf pages opened in them. */
async function pageFiles(t: TestContext, waits = 0) {
  const f = await web(t, "normal", seedEntryProject, waits), caller = shellOf(f), { send, control } = caller;
  const prefix = "/projects/" + f.project!.projectId, route = prefix + "/api/host/plugin-page-files";
  const json = (body: unknown) => ({ type: "application/json", bytes: JSON.stringify(body) });
  const openWindow = async () => {
    const { body } = await send("GET", "/api/personal/status", f.identityHeaders);
    const attached = await fetch(f.origin + "/api/personal/native-attach?ticket=" + String(body.browserSessionTicket), { method: "POST", body: "{}",
      headers: { origin: f.origin, "content-type": "application/json", "x-molis-work-control-token": control, "x-molis-work-idempotency-key": randomUUID() } });
    const account = attached.headers.get("set-cookie")!.split(";")[0]!;
    const html = await fetch(f.origin + prefix, { headers: { cookie: account } });
    const session = /molis-work-page-session" content="([^"]+)"/u.exec(await html.text())![1]!;
    return { cookie: [account, ...html.headers.getSetCookie().map(value => value.split(";")[0])].join("; "), "x-molis-work-page-session": session, "sec-fetch-site": "same-origin" };
  };
  type Window = Awaited<ReturnType<typeof openWindow>>;
  const openPage = async (window: Window) => {
    const opened = await send("POST", prefix + "/api/host/plugin-pages", window, json({ plugin_id: "system.shelf" }));
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    return String(opened.body.page_id);
  };
  const keep = async (window: Window, name: string) => {
    const { body } = await send("POST", "/api/platform/shelf/items", window, json({ filename: name, bytes_base64: Buffer.from(name).toString("base64") }));
    return (body.item as { relative_path: string }).relative_path;
  };
  const register = (window: Window, page: string, operation: string, paths: string[]) =>
    send("POST", route, { ...window, "x-molis-plugin-page": page }, json({ operation, paths }));
  /** `plugin_page_files` in the shell's page_files.rs. */
  const ask = (page: string, operation: string, paths: string[], credentials: Record<string, string> = caller.shell, at = route) =>
    send("POST", at, credentials, json({ page_id: page, operation, paths }));
  const contents = async (answer: ReturnType<typeof ask>) => {
    const { status, body } = await answer;
    assert.equal(status, 200, JSON.stringify(body));
    return (body.paths as string[]).map(path => readFileSync(path, "utf8"));
  };
  return { ...caller, f, prefix, openWindow, openPage, keep, register, ask, contents };
}

test("PG-113 the desktop shell gets exactly the files a page registered for one operation, once, and nothing for any other question", async t => {
  const { f, prefix, root, shell, send, openWindow, openPage, keep, register, ask, contents } = await pageFiles(t);
  const one = await openWindow(), two = await openWindow(), first = await openPage(one), second = await openPage(two);
  const a = await keep(one, "a.txt"), b = await keep(one, "b.txt");
  const registered = async (...input: Parameters<typeof register>) => { assert.deepEqual(await register(...input), { status: 200, body: {} }); };
  const unregistered = await ask(first, "open", [a]);
  assert.equal(unregistered.status, 403, "nothing was registered");
  const refused = async (why: string, ...input: Parameters<typeof ask>) => {
    const { status, body } = await ask(...input);
    assert.deepEqual([status, body.code, body.error], [403, unregistered.body.code, unregistered.body.error], why + ": the same answer as with nothing registered");
  };

  await registered(one, first, "open", [a]);
  assert.deepEqual(await contents(ask(first, "open", [a])), ["a.txt"]);
  await refused("a second use", first, "open", [a]);

  await registered(one, first, "copy", [a, b]);
  await refused("another operation", first, "open", [a, b]);
  await refused("fewer files", first, "copy", [a]);
  await refused("more files", first, "copy", [a, b, b]);
  await refused("another page", second, "copy", [a, b]);
  await refused("an invented page", randomUUID(), "copy", [a, b]);
  await refused("outside the page's project", first, "copy", [a, b], shell, "/api/host/plugin-page-files");
  assert.equal((await ask(first, "copy", [a, b], root)).status, 401, "the control token alone");
  assert.equal((await ask(first, "copy", [a, b], f.identityHeaders)).status, 403, "the native credential alone");
  assert.equal((await ask(first, "copy", [a, b], one)).status, 403, "the page's own window is not the shell");
  assert.equal((await register(two, first, "copy", [b])).status, 403, "another window cannot register for this page");
  assert.deepEqual(await contents(ask(first, "copy", [a, b])), ["a.txt", "b.txt"], "none of those used the registration up");

  await Promise.all([registered(one, first, "copy", [a]), registered(two, second, "copy", [b])]);
  await refused("the other page's files", first, "copy", [b]);
  await refused("the other page's files", second, "copy", [a]);
  assert.deepEqual(await contents(ask(second, "copy", [b])), ["b.txt"]);
  assert.deepEqual(await contents(ask(first, "copy", [a])), ["a.txt"]);

  await registered(one, first, "drag", [a]);
  await registered(one, first, "drag", [b]);
  await refused("a registration a newer one replaced", first, "drag", [a]);
  assert.deepEqual(await contents(ask(first, "drag", [b])), ["b.txt"]);

  await registered(one, first, "open", [a]);
  assert.equal((await send("DELETE", `${prefix}/api/host/plugin-pages/${first}`, one, { type: "application/json", bytes: "{}" })).status, 200);
  await refused("a closed page", first, "open", [a]);
  await registered(two, second, "open", [a]);
  assert.equal((await send("DELETE", "/api/web-session", two, { type: "application/json", bytes: "{}" })).status, 200);
  await refused("a page whose session ended", second, "open", [a]);
});

test("PG-113 files a page registered for the desktop shell are not given during a switch, after sign-out or after ten seconds", async t => {
  const lapse = 10_050;
  const { personal, prepare, openWindow, openPage, keep, register, ask, contents } = await pageFiles(t, lapse);
  const window = await openWindow(), page = await openPage(window), file = await keep(window, "a.txt");
  assert.equal((await register(window, page, "open", [file])).status, 200);
  await new Promise(resolve => setTimeout(resolve, lapse));
  assert.equal((await ask(page, "open", [file])).status, 403, "it lapsed");

  assert.equal((await register(window, page, "open", [file])).status, 200);
  const switching = await prepare("switch");
  assert.equal((await ask(page, "open", [file])).status, 409);
  assert.equal((await personal(`prepare?action=cancel&page=main-window&id=${switching}`)).status, 200);
  assert.deepEqual(await contents(ask(page, "open", [file])), ["a.txt"], "the switch was called off");

  assert.equal((await register(window, page, "open", [file])).status, 200);
  const leaving = await prepare("logout");
  assert.equal((await personal(`prepare?action=ack&page=main-window&id=${leaving}`)).status, 200);
  assert.equal((await personal(`logout?page=main-window&preparation=${leaving}`)).status, 200);
  assert.equal((await ask(page, "open", [file])).status, 401);
  assert.equal((await register(window, page, "open", [file])).status, 401, "the window's own session ended with it");
});

test("RAC-119 Desktop Web normal signal waits for real HTTP and Host cleanup, then exits 0", async t => {
  const f = await web(t, "normal");
  const response = await fetch(`${f.origin}/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { desktop_tui: boolean }).desktop_tui, true);
  assert.equal(f.stop("SIGTERM"), true);
  assert.deepEqual(await f.exited, { code: 0, signal: null });
  assert.deepEqual(f.observed(), { transport: 1, transportClosed: true, host: 1, hostClosed: true, args: [], order: ["transport", "transport_done", "host"] });
  assert.equal(f.stderr(), "");
  assert.ok(f.stdout().includes(`Molis Work Web: ${f.origin}`));
  const words = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  assert.ok(f.stdout().includes(words("workbench.web-launcher.project-list-note")));
});

test("RAC-119 Desktop Web stops live SSE and upgraded PTY connections with real cleanup and exit 0", async t => {
  const f = await web(t, "live-streams", seedEntryProject);
  assert.ok(f.project);
  const { projectId, pluginId, workspaceId } = f.project;
  const stream = await openEntryEventStream(t, f.origin, f.businessHome, projectId, f.identityHeaders);
  const terminal = await openEntryTerminal(t, f.origin, f.businessHome, async program => {
    const panelId = "rac119-live-pty";
    const ready = message(f.child, f.exited, f.stderr);
    f.child.send({ type: "pty-program", panelId, program: { ...program, cwd: f.businessHome } });
    assert.deepEqual(await ready, { type: "pty-program-ready", panelId });
    return panelId;
  }, f.identityHeaders);
  const state = await fetch(`${f.origin}/projects/${projectId}/api/plugins/${pluginId}/state`, { headers: f.identityHeaders });
  const body = await state.json();
  assert.equal(state.status, 200, JSON.stringify({ code: body.code, text_key: body.text_key }));
  assert.ok("workspace" in body, "an ordinary plugin read completes while the stream is open");
  assert.equal(body.workspace.workspace_id, workspaceId);
  assert.equal(stream.ended(), false);
  assert.equal(terminal.socket.readyState, terminal.socket.OPEN);
  assert.equal(f.stop("SIGTERM"), true);
  assert.deepEqual(await f.exited, { code: 0, signal: null }, JSON.stringify({ stderr: f.stderr(), observed: f.observed() }));
  await Promise.all([stream.closed, terminal.closed, terminal.stopped()]);
  assert.equal(f.observed().transport, 1);
  assert.equal(f.observed().transportClosed, true);
  assert.equal(f.observed().hostClosed, true);
  assert.doesNotMatch(f.stderr(), /"level":"error"|shutdown_timed_out|shutdown_failed/);
});

test("RAC-119 Desktop Web ends a real SSE whose owner has not ended it before HTTP close", async t => {
  const f = await web(t, "live-sse", seedEntryProject);
  assert.ok(f.project);
  const stream = await openEntryEventStream(t, f.origin, f.businessHome, f.project.projectId, f.identityHeaders);
  assert.equal(stream.ended(), false);
  assert.equal(f.stop("SIGTERM"), true);
  assert.deepEqual(await f.exited, { code: 0, signal: null }, JSON.stringify({ stderr: f.stderr(), observed: f.observed() }));
  await stream.closed;
  assert.equal(f.observed().transportClosed, true);
  assert.equal(f.observed().hostClosed, true);
  assert.doesNotMatch(f.stderr(), /"level":"error"|shutdown_timed_out|shutdown_failed/);
});

test("RAC-119 Desktop Web disconnects an unfinished authorized HTTP request before successful exit", async t => {
  const f = await web(t, "live-http");
  const entered = message(f.child, f.exited);
  let answered = false;
  const pending = request(`${f.origin}/api/settings/projects`, { method: "POST", headers: { ...entryRequestHeaders(f.businessHome, f.origin), ...f.identityHeaders, "content-length": "128" } }, response => { answered = true; response.resume(); });
  const disconnected = new Promise<void>(resolve => { pending.once("close", resolve); });
  pending.on("error", () => { /* Shutdown may reset a request whose body has not finished. */ });
  t.after(() => { pending.destroy(); });
  pending.write('{"display_name":');
  assert.equal((await entered).type, "pending-request");
  assert.equal(pending.destroyed, false);
  assert.equal(answered, false);
  assert.equal(f.stop("SIGTERM"), true);
  assert.deepEqual(await f.exited, { code: 0, signal: null }, JSON.stringify({ stderr: f.stderr(), observed: f.observed() }));
  await disconnected;
  assert.equal(f.observed().pendingClosed, true, JSON.stringify({ stderr: f.stderr(), observed: f.observed() }));
  assert.equal(f.observed().transportClosed, true);
  assert.equal(f.observed().hostClosed, true);
  assert.doesNotMatch(f.stderr(), /"level":"error"|shutdown_timed_out|shutdown_failed/);
});

test("RAC-119 Desktop Web reports callback or Host cleanup failure without claiming success", async t => {
  for (const mode of ["transport-reject", "host-reject"]) await t.test(mode, async t => {
    const f = await web(t, mode);
    // RAC-105-A-19: the child really holds the Home, including before any Agent work.
    const storageRoot=join(f.businessHome,"agent-runtime");
    assert.ok(existsSync(join(storageRoot,".molis-runtime-owner.db")));
    assert.throws(()=>acquireStorageOwner(storageRoot),{code:"storage.owner.busy"});
    assert.equal(f.stop("SIGINT"), true);
    assert.deepEqual(await f.exited, { code: 1, signal: null });
    assert.deepEqual(f.observed(), mode==="transport-reject"
      ? { transport: 1, transportClosed: true, host: 0, hostClosed: false, args: [], order: ["transport", "transport_done"] }
      : { transport: 1, transportClosed: true, host: 1, hostClosed: true, args: [], order: ["transport", "transport_done", "host"] });
    // A transport refusal prevents actual resource disposal; only process exit releases this failed entry's owner.
    const released=acquireStorageOwner(storageRoot);released.release();
    log(f.stderr(), f.directory, "shutdown_failed", "web");
  });
});

test("RAC-119 Desktop Web synchronous close refusal is diagnosed once without raw details", async t => {
  const f = await web(t, "transport-throw");
  assert.equal(f.stop("SIGTERM"), true);
  assert.deepEqual(await f.exited, { code: 1, signal: null });
  assert.equal(f.observed().transport, 1);
  assert.equal(f.observed().host, 0);
  log(f.stderr(), f.directory, "shutdown_failed", "web");
});

test("RAC-119 Desktop Web unfinished cleanup keeps its deadline alive and repeated signals never repeat close", async t => {
  for (const mode of ["transport-blocked", "host-blocked", "socket-close-blocked"]) await t.test(mode, async t => {
    const f = await web(t, mode);
    if (mode === "socket-close-blocked") {
      const response = await fetch(`${f.origin}/health`);
      assert.equal(response.status, 200); await response.text();
    }
    const closing = message(f.child, f.exited);
    const started = Date.now();
    assert.equal(f.stop("SIGTERM"), true);
    assert.equal((await closing).type, "closing");
    if (mode === "transport-blocked") assert.equal(f.child.kill("SIGINT"), true);
    assert.deepEqual(await f.exited, { code: 1, signal: null });
    assert.ok(Date.now() - started >= 11_800, "D0169 unfinished cleanup retains the real twelve-second deadline");
    const observed = f.observed();
    assert.equal(observed.transport, 1);
    assert.equal(observed.host, mode === "transport-blocked" ? 0 : 1);
    assert.equal(observed.hostClosed, mode !== "transport-blocked");
    if (mode === "socket-close-blocked") assert.equal(observed.socketCloseDropped, true);
    assert.deepEqual(log(f.stderr(), f.directory, "shutdown_timed_out", "web", false).fields, {
      deadline_ms: 12_000, remaining_cleanup_skipped: true,
    });
  });
});

test("D0169 Desktop Web lets a slow Home close finish beyond two seconds without a hard exit", async t => {
  const f = await web(t, "host-delayed");
  const closing = message(f.child, f.exited), started = Date.now();
  assert.equal(f.stop("SIGTERM"), true);
  assert.equal((await closing).type, "closing");
  assert.deepEqual(await f.exited, { code: 0, signal: null });
  assert.ok(Date.now() - started >= 3_300, "the Home's delayed cleanup actually ran");
  assert.equal(f.observed().hostClosed, true);
  assert.doesNotMatch(f.stderr(), /shutdown_timed_out|shutdown_failed/);
});
