// Security invariant S-14 (docs/system/SECURITY-INVARIANTS.md; spec F15/D9): what a page can ask the desktop shell to do.
//
// The Tauri shell loads the workbench from the local web host and gives that origin commands to handle
// Shelf files or open a link. Unused native PTY commands have been removed (SYS-14).
// Host identity is checked before custom commands; the capability files also restrict which origins
// (`remote.urls`), which windows, which permissions. This test pins all three, so widening any of them (a wildcard host or port,
// a new window, a new permission such as a shell, filesystem, HTTP or updater plugin) fails here and has to be argued for in the
// review that changes this file.
//
// RES-08 (specs/proactive-assistant/resident-runtime-design.md §6): the Host's port is no longer fixed. The capability files are
// templates in `runtime-capabilities/` with `{port}` where the port goes; the shell grants them at start for the one port the Host
// there proved (`host_port.rs`, Rust tests `res08_s14_…`), and nothing in `capabilities/` is granted statically any more.
//
// What is verified separately on a real macOS desktop build (tracked in docs/system/SECURITY-INVARIANTS.md S5): real WKWebView
// command reachability for top-level main vs opaque plugin srcdoc iframes and non-blank rendering under the strict static placeholder CSP.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const SHELL = fileURLToPath(new URL("../apps/desktop/src-tauri/", import.meta.url));
const MAIN_RS = fileURLToPath(new URL("../apps/desktop/adapters/tauri/src/main.rs", import.meta.url));

interface Capability { identifier: string; windows: string[]; remote?: { urls: string[] }; permissions: unknown[]; webviews?: string[]; local?: boolean; platforms?: string[] }
const TEMPLATES = join(SHELL, "runtime-capabilities");
const templateFiles = readdirSync(TEMPLATES).filter(name => name.endsWith(".json")).sort();
const capabilities: Capability[] = templateFiles.map(name => JSON.parse(readFileSync(join(TEMPLATES, name), "utf8")) as Capability);

/** The web host the shell loads, by its two loopback names, on the proved port. A fixed or other port, a scheme other than http, another host or a wildcard host is a different promise. */
const ORIGIN_PATTERN = /^http:\/\/(?:127\.0\.0\.1|localhost):\{port\}\/(?:[A-Za-z0-9_\-/]*\*)?$/;
const PERMISSIONS = new Map<string, string[]>([
  ["default", ["allow-native-language", "allow-shelf-desktop", "core:app:default", "core:event:default", "core:webview:default", "core:window:allow-start-dragging", "core:window:default", "core:default"].sort()],
  ["context-directories", ["allow-context-directories"]],
  // Personal login was added by this branch: fixed loopback account routes only, not a general HTTP bridge.
  ["main-external-links", ["allow-open-external-url", "allow-personal-account-request"]],
  // Going back a version (U3 §5.4): one command, from 设置 › 更新 in the main window only (S-desktop-rollback-main-only).
  ["main-rollback", ["allow-rollback-to-previous"]],
  // RES-08: 设置 › 运行 (the main window's page only).
  ["main-running", ["allow-runtime-settings"]],
]);

test("RES-08 S-14 nothing is granted statically: no capability file sits outside the templates the shell fills with the proved port", () => {
  const statics = readdirSync(SHELL).includes("capabilities") ? readdirSync(join(SHELL, "capabilities")).filter(name => name.endsWith(".json")) : [];
  assert.deepEqual(statics, [], "a file in capabilities/ would be granted for whatever port it names, before any Host proved itself");
  // That the shell fills these templates with the proved port alone is the Rust test host_port.rs「res08_s14_grants_reach_only_the_proved_port」.
});

test("S-14 every capability reaches only the local web host's own origin, on named windows, with the pinned permissions", () => {
  assert.deepEqual(capabilities.map(capability => capability.identifier).sort(), [...PERMISSIONS.keys()].sort(), "a new capability file needs a line in this test");
  for (const capability of capabilities) {
    assert.ok(capability.remote?.urls?.length, `${capability.identifier}: a capability without remote.urls would apply to the shell's own files, not to this host`);
    for (const url of capability.remote!.urls) assert.match(url, ORIGIN_PATTERN, `${capability.identifier}: ${url}`);
    assert.ok(capability.windows.length > 0 && capability.windows.every(window => window === "main"), `${capability.identifier}: windows ${capability.windows}`);
    assert.ok(!capability.windows.some(window => window.includes("*")), `${capability.identifier}: a wildcard window`);
    assert.equal(capability.webviews, undefined, `${capability.identifier}: webview scoping is not used; windows are the unit`);
    const granted = capability.permissions.map(permission => { assert.equal(typeof permission, "string", `${capability.identifier}: a permission with a scope object`); return permission as string; }).sort();
    assert.deepEqual(granted, PERMISSIONS.get(capability.identifier), `${capability.identifier}: the granted permissions changed`);
  }
});

test("S-14 no capability grants a plugin that reaches outside the app: shell, filesystem, HTTP, process, updater, opener, dialogs, clipboard, global shortcuts", () => {
  const forbidden = /^(?:shell|fs|http|process|updater|opener|dialog|os|clipboard-manager|global-shortcut|notification|deep-link|autostart|store|sql|stronghold|upload|websocket|positioner|log|cli|barcode-scanner|nfc|biometric|haptics|geolocation)\b/;
  for (const capability of capabilities) for (const permission of capability.permissions as string[]) assert.doesNotMatch(permission, forbidden, `${capability.identifier}: ${permission}`);
  // The core sets the shell uses are the default ones; nothing that opens a window of another origin or evaluates script.
  for (const capability of capabilities) for (const permission of capability.permissions as string[]) assert.doesNotMatch(permission, /^core:(?:webview|window):allow-(?:create|eval|set-webview|internal|navigate|print)/, `${capability.identifier}: ${permission}`);
});

test("S-14 each permission is defined in the shell, allows only commands the shell registers, and the capabilities grant no command that does not exist", () => {
  const definitions = new Map<string, string[]>();
  for (const name of readdirSync(join(SHELL, "permissions")).filter(file => file.endsWith(".toml"))) {
    const text = readFileSync(join(SHELL, "permissions", name), "utf8");
    for (const block of text.split("[[permission]]").slice(1)) {
      const identifier = /identifier\s*=\s*"([^"]+)"/.exec(block)?.[1];
      const allowed = /commands\.allow\s*=\s*\[([^\]]*)\]/.exec(block)?.[1] ?? "";
      assert.ok(identifier, `${name}: a permission without an identifier`);
      definitions.set(identifier, [...allowed.matchAll(/"([^"]+)"/g)].map(match => match[1]!));
    }
  }
  const registered = new Set([...(/generate_handler!\[([\s\S]*?)\]/.exec(readFileSync(MAIN_RS, "utf8"))?.[1] ?? "").matchAll(/(?:[A-Za-z_]+::)?([a-z_][a-z0-9_]*)\s*,?/g)].map(match => match[1]!));
  assert.ok(registered.has("native_set_locale") && registered.has("files_open"), "the command list was read");
  for (const [identifier, commands] of definitions) for (const command of commands) assert.ok(registered.has(command), `${identifier} allows ${command}, which the shell does not register`);
  for (const capability of capabilities) for (const permission of capability.permissions as string[]) {
    if (permission.startsWith("core:")) continue;
    assert.ok(definitions.has(permission), `${capability.identifier}: ${permission} is defined nowhere`);
  }
  // SYS-14: process spawning is only the authenticated WebSocket service, never a second native entry.
  const spawning = capabilities.filter(capability => (capability.permissions as string[]).some(permission => (definitions.get(permission) ?? []).includes("pty_spawn")));
  assert.deepEqual(spawning, []);
  for (const command of ["pty_spawn", "pty_write", "pty_resize", "pty_kill"]) assert.equal(registered.has(command), false);
});

// PG-113, RAC-738: a page's files reach the shell as relative paths plus the Host route and the page's id. The shell asks the Host
// which files those are and checks the answer before it opens, copies or drags anything (the Rust cases `rac_737_…` in
// page_files.rs), so nothing in the main window can name a path of its own. The old commands took absolute paths.
test("S-14 the shell's file commands are granted for a page's relative paths, the window sends the route and the page, and the old path-taking command names are gone", () => {
  const main = readFileSync(MAIN_RS, "utf8");
  const permission = readFileSync(join(SHELL, "permissions", "shelf.toml"), "utf8");
  const client = readFileSync(new URL("../apps/workbench/src/browser/plugin-frame/native-files.ts", import.meta.url), "utf8");
  for (const old of ["shelf_open_path", "shelf_copy_files", "shelf_drag_out", "shelf_admit_paths"]) {
    for (const [where, text] of [["main.rs", main], ["permissions/shelf.toml", permission], ["native-files.ts", client]] as const) assert.equal(text.includes(old), false, `${where} still names ${old}`);
  }
  const allowed = [...(/commands\.allow\s*=\s*\[([^\]]*)\]/.exec(permission)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1]!);
  for (const command of ["files_open", "files_copy", "files_drag_out"]) assert.ok(allowed.includes(command), `${command} has no permission`);
  // The window sends the route and the page's id, and no longer asks the Host itself or passes the answer on.
  assert.match(client, /invoke\("files_open"/); assert.match(client, /"files_copy"/); assert.match(client, /"files_drag_out"/);
  assert.match(client, /endpoint: route\("\/api\/host\/plugin-page-files"\)/);
  assert.doesNotMatch(client, /molisWorkRequest|files\.paths|\.paths\[0\]/, "the window must not hold the absolute paths");
});

test("S-14 the shell's own configuration does not turn on remote IPC for every domain or load anything but the local placeholder first", () => {
  const configuration = JSON.parse(readFileSync(join(SHELL, "tauri.conf.json"), "utf8")) as { app: { windows: Array<{ label: string; url: string }>; security?: Record<string, unknown> }; build: { frontendDist: string } };
  assert.deepEqual(configuration.app.windows.map(window => window.label).sort(), ["main"]);
  for (const window of configuration.app.windows) assert.equal(window.url, "index.html", `${window.label} starts from the local placeholder, not from a web address`);
  for (const key of Object.keys(configuration.app.security ?? {})) assert.ok(["csp"].includes(key), `app.security.${key}: a security setting was added; decide what it means for remote pages and update this test`);
  const csp = configuration.app.security?.csp;
  assert.equal(typeof csp, "string", "102-2 S-14/S-21: tauri.conf.json placeholder CSP must not be null");
  assert.match(csp as string, /\bdefault-src 'none'/);
  assert.match(csp as string, /\bstyle-src 'self'/);
  assert.match(csp as string, /\bscript-src 'none'/);
  assert.doesNotMatch(csp as string, /unsafe-inline|unsafe-eval/);
  const placeholderHtml = readFileSync(new URL("../apps/desktop/webview-placeholder/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(placeholderHtml, /<style\b|<script\b/i, "placeholder HTML uses external placeholder.css with zero inline style/script");
  assert.match(placeholderHtml, /<link\s+rel="stylesheet"\s+href="placeholder\.css"/);
  assert.equal(JSON.stringify(configuration).includes("dangerousRemoteDomainIpcAccess"), false);
  assert.equal(JSON.stringify(configuration).includes("dangerousDisableAssetCspModification"), false);
  assert.equal(configuration.build.frontendDist, "../webview-placeholder");
  const mainWindow = configuration.app.windows.find(window => window.label === "main") as { create?: boolean } | undefined;
  assert.equal(mainWindow?.create, false, "F-wb2-33/34: main window is created in setup() with on_new_window attached");
  const mainSource = readFileSync(MAIN_RS, "utf8");
  assert.match(mainSource, /\.on_new_window\([\s\S]*?external_links::handle_new_window_request\(&url\)[\s\S]*?NewWindowResponse::Deny/);
});

test("RES-08 RES-11 S-14 the runtime commands: 设置 › 运行与更新 alone changes the two switches", () => {
  const byId = new Map(capabilities.map(capability => [capability.identifier, capability]));
  assert.deepEqual(byId.get("main-running")!.windows, ["main"]);
  assert.deepEqual(byId.get("main-running")!.remote!.urls, ["http://127.0.0.1:{port}/settings/update*"]);
  for (const capability of capabilities) {
    if (capability.identifier !== "main-running") {
      for (const permission of capability.permissions as string[]) assert.doesNotMatch(permission, /^allow-runtime-/, `${capability.identifier} carries ${permission}`);
    }
  }
  const permission = readFileSync(join(SHELL, "permissions", "runtime.toml"), "utf8");
  const blocks = Object.fromEntries(permission.split("[[permission]]").slice(1).map(block => [/identifier\s*=\s*"([^"]+)"/.exec(block)![1]!,
    [...(/commands\.allow\s*=\s*\[([^\]]*)\]/.exec(block)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1]!).sort()]));
  assert.deepEqual(blocks, { "allow-runtime-settings": ["runtime_settings_get", "runtime_settings_set"] });
  // That each command checks its caller before it does anything is the Rust test runtime.rs「res08_s14_runtime_commands_refuse_every_other_window_and_origin」.
});

test("S-desktop-rollback-main-only going back a version is granted to the main window's update page alone", () => {
  const grant = capabilities.filter(capability => (capability.permissions as string[]).includes("allow-rollback-to-previous"));
  assert.deepEqual(grant.map(capability => capability.identifier), ["main-rollback"], "no other capability carries it");
  assert.deepEqual(grant[0]!.windows, ["main"], "not any other window");
  assert.deepEqual(grant[0]!.remote!.urls, ["http://127.0.0.1:{port}/settings/update*"], "only the page with the confirm dialog");
  const permission = readFileSync(join(SHELL, "permissions", "rollback.toml"), "utf8");
  assert.match(permission, /commands\.allow = \["rollback_to_previous"\]/u, "the permission allows that one command");
  // That the command checks the window and its address before it stops anything is the Rust test rollback.rs「s_desktop_rollback_main_only_refuses_every_other_window_and_origin」.
});

// SYS-14 S-14: the production HTTP server proves this Home's identity over the exact bytes.
test("SYS-14 health answers fresh challenges without disclosing the control token", async t => {
  const f = await serveHomeRuntime(t);
  await f.project("Identity probe");
  const proofs = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const challenge = randomBytes(32).toString("base64url");
    const response = await fetch(`${f.origin}/health?challenge=${challenge}`);
    assert.equal(response.status, 200);
    const body = await response.text();
    const proof = response.headers.get("x-molis-work-proof");
    assert.equal(proof, createHmac("sha256", f.token).update(challenge + "\n").update(body).digest("base64url"));
    assert.equal(Buffer.byteLength(body), Number(response.headers.get("content-length")));
    assert.equal(body.includes(f.token), false);
    assert.equal(JSON.parse(body).status, "ok");
    assert.equal(JSON.parse(body).desktop_tui, true);
    assert.equal(typeof JSON.parse(body).active_work, "number");
    assert.ok(JSON.parse(body).active_work >= 0);
    proofs.push(proof);
  }
  assert.notEqual(proofs[0], proofs[1], "a previous response cannot answer the next challenge");
  const plain = await fetch(`${f.origin}/health`);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get("x-molis-work-proof"), null);
  const invalid = await fetch(`${f.origin}/health?challenge=not-a-nonce`);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("x-molis-work-proof"), null);
});
