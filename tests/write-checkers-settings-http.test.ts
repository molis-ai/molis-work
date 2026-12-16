// The after-write checkers in the project's settings (specs/prologue-adoption §6.0p.13): PA-40, PA-41, PA-42. The page's
// requests go through the public web server, with the same local control guard in front; what may be saved is the action's
// to say (tests/coding-checkers-settings.test.ts), so here the route only has to carry it there and back unchanged.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDesktopWebCore, openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { writeCheckerFieldsOf, writeCheckerFromFields, writeCheckersAfter } from "@molis-ai/molis-work-app-workbench";
import type { AgentWriteChecker, AgentWriteCheckerList } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";

const TOKEN = "write-checkers-settings-token-0123456789";
const ROUTE = "/api/project-settings/write-checkers";
const DIRECTORIES = "/api/project-settings/directories";
const NODE: AgentWriteChecker = { checker_id: "node", display_name: "Node 语法", executable: "node", args: ["--check", "{file}"], applies_to: [".js"] };

/** A throwaway Home with two projects, each linking its own folder through the same requests the settings page makes. */
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "write-checkers-settings-"));
  const home = join(directory, ".molis-work");
  await mkdir(join(directory, "app")); await mkdir(join(directory, "other"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "写后检查设置", actor_id: "user" });
  const neighbour = await catalog.createProject({ display_name: "隔壁项目", actor_id: "user" });
  catalog.close();
  const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home, controlToken: TOKEN });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let key = 0;
  const request = async (projectId: string, path: string, body?: unknown, token: string | null = TOKEN, extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { origin, accept: "application/json", "x-molis-work-idempotency-key": `write-checkers-${++key}`, ...extra };
    if (token) headers["x-molis-work-control-token"] = token;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}/projects/${encodeURIComponent(projectId)}${path}`, { method: body === undefined ? "GET" : "POST", headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    return { status: response.status, type: response.headers.get("content-type") ?? "", text, body: /json/.test(response.headers.get("content-type") ?? "") ? JSON.parse(text) as Record<string, unknown> : null };
  };
  /** One change of the project's folders, from the revision read now, as the settings page makes it. */
  const change = async (projectId: string, name: string, input: Record<string, unknown>) => {
    const read = await request(projectId, DIRECTORIES);
    assert.equal(read.status, 200, read.text);
    const changed = await request(projectId, DIRECTORIES, { change: name, input: { ...input, expected_revision: (read.body as { revision: string }).revision } });
    assert.equal(changed.status, 200, changed.text);
    return JSON.parse(changed.text) as ProjectDirectories;
  };
  /** Makes the folder the project's output, where a round writes and the after-write checks run (SSC-15). */
  const link = async (projectId: string, folder: string) => {
    const canonical = await realpath(join(directory, folder));
    const after = await change(projectId, "set_default", { workspace_path: canonical });
    const output = after.directories.find(item => item.default);
    assert.ok(output && output.canonical_path === canonical, JSON.stringify(after));
    return output.workspace_id;
  };
  return {
    project: project.project_id, neighbour: neighbour.project_id, request, link, change,
    /** A page or asset that is not under a project, as the browser asks for it. */
    get: async (path: string) => { const response = await fetch(origin + path); return { status: response.status, text: await response.text() }; },
    lists: async () => ((await request(project.project_id, ROUTE)).body as { lists: AgentWriteCheckerList[] }).lists,
    save: (body: unknown, token: string | null = TOKEN) => request(project.project_id, ROUTE, body, token),
    async close() { await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); },
  };
}

// "Authorized" below is what the list action returns. A folder that is authorized but whose real path is not verified never gets a
// group either, and that half is PA-26's (tests/coding-checkers-settings.test.ts, A2-1); this file only has the page ask the same two
// actions and show what they give, so it adds the folders it links itself and takes one back.
test("PA-40 the workspaces settings page has the after-write checks, one group per folder this project has authorized", { timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const page = await f.request(f.project, "/settings/workspaces");
    assert.equal(page.status, 200);
    assert.match(page.text, /data-write-checkers>/);
    for (const name of ["display_name", "executable", "args", "applies_to", "cwd", "timeout_seconds"]) assert.match(page.text, new RegExp(`name="${name}"`), name);
    assert.match(page.text, /<input class="mw-input"[^>]*name="timeout_seconds"[^>]*step="0\.001"/, "a time limit in fractions of a second can be typed");
    // A new project writes in its default location until the person chooses another (SSC-17): that is its one group.
    const read = await f.request(f.project, "/api/project-settings/directories");
    const defaultOutput = (read.body as { directories: Array<{ workspace_id: string; default: boolean }> }).directories.find(item => item.default)!.workspace_id;
    assert.deepEqual(await f.lists(), [{ workspace_id: defaultOutput, version: 0, checkers: [] }], "no folder linked yet: only the default output's group");

    const app = await f.link(f.project, "app");
    const other = await f.link(f.neighbour, "other");
    assert.deepEqual(await f.lists(), [{ workspace_id: app, version: 0, checkers: [] }], "the neighbour's folder is not this project's");
    const foreign = await f.save({ workspace_id: other, expected_version: 0, checkers: [NODE] });
    assert.equal(foreign.status, 400, foreign.text);
    assert.equal(foreign.body?.code, "agent.directory_unauthorized");

    assert.equal((await f.save({ workspace_id: app, expected_version: 0, checkers: [NODE] })).status, 200);
    // The person sets the default back to the default location (the folder stays linked) and then removes the folder from the project.
    await f.change(f.project, "set_default", { default_output: true });
    const moved = await f.change(f.project, "remove", { workspace_id: app });
    assert.equal(moved.directories.some(item => item.workspace_id === app), false, JSON.stringify(moved));
    assert.deepEqual(await f.lists(), [{ workspace_id: defaultOutput, version: 0, checkers: [] }], "a folder taken back has no group");
    const refused = await f.save({ workspace_id: app, expected_version: 1, checkers: [] });
    assert.equal(refused.status, 400, refused.text);
    assert.equal(refused.body?.code, "agent.directory_unauthorized");
  } finally { await f.close(); }
});

test("PA-43 the page's markup holds every sentence; its program holds none, asks before deleting in a dialog, and only the pages with the section carry it", { timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const bundle = (await readFile(new URL("../apps/workbench/dist/write-checkers-client.js", import.meta.url), "utf8")).trim();
    assert.match(bundle, /^const molisWorkWriteCheckers = \(host\) => \{/, "the build makes the program a page global the workspaces script can look for");
    assert.doesNotMatch(bundle, /confirm\(|innerHTML|insertAdjacentHTML|outerHTML/, "no browser dialog of its own, and nothing a person typed is read as markup");
    assert.doesNotMatch(bundle, /\p{Script=Han}/u, "no sentence of its own: the host writes them in the page's language");

    const page = await f.request(f.project, "/settings/workspaces");
    assert.equal(page.status, 200);
    const section = page.text.slice(page.text.indexOf("<section class=\"mw-settings-section settings-section\" data-slot=\"settings-section\" data-say="), page.text.indexOf("</section>", page.text.indexOf("data-write-checkers>")));
    assert.match(section, /<template data-wc="group">[\s\S]*<strong role="heading" aria-level="3">\{folder\}<\/strong>[\s\S]*<template data-wc="row">[\s\S]*<template data-wc="remove">/, "the group's name is a heading; the rows and the delete question are templates");
    assert.match(section, /<template data-wc="remove"><dialog class="mw-dialog mw-dialog--alert" data-slot="alert-dialog"[\s\S]*<h2 id="write-checkers-remove-title">删除检查器「\{name\}」？<\/h2>[\s\S]*value="remove"/, "deleting asks in the catalog's alert dialog");
    for (const named of ["添加检查器（{folder}）", "修改 {name}", "上移 {name}", "删除 {name}"]) assert.ok(section.includes(`aria-label="${named}"`), `a button is read out with the name of what it changes: ${named}`);
    assert.match(section, /<dialog class="mw-dialog mw-dialog--form"[^>]*data-wc="dialog"/, "adding and changing use the catalog's form dialog");
    assert.ok(section.includes("&quot;stale&quot;:&quot;这组检查器已在别处改过，已重新读取，请再改一次。&quot;"), "the page's short sentences are carried as data");

    const english = await f.request(f.project, "/settings/workspaces", undefined, TOKEN, { cookie: "molis_work_locale=en" });
    assert.ok(english.text.includes('aria-label="Add checker ({folder})"') && english.text.includes('aria-label="Edit {name}"'), "the same markup in English");
    assert.ok(english.text.includes("Delete checker “{name}”?") && english.text.includes("&quot;stale&quot;:&quot;These checkers were changed elsewhere"), "and the dialog and the data");

    const inline = page.text.slice(page.text.indexOf("<script>", page.text.indexOf("data-settings-toast")));
    assert.ok(inline.includes(bundle), "the project settings page carries the program");
    assert.ok(inline.indexOf(bundle) < inline.indexOf("typeof molisWorkWriteCheckers"), "before the script that looks for it");

    const global = await f.get("/settings/models");
    assert.equal(global.status, 200);
    assert.ok(!global.text.includes("molisWorkWriteCheckers = ") && !global.text.includes("data-write-checkers>") && !global.text.includes("data-wc=\"list\""), "the global settings page has no such section and gets no such program");
    // The settings script it shares hands the section to the directories program, which binds the checkers only when their program is there.
    assert.ok(/molisWorkBindProjectDirectories\?\.\(/.test(global.text), "the shared settings script binds the directories only when their program is there");
    assert.ok(!/molisWorkBindProjectDirectories\s*=[^=]/.test(global.text) || /typeof molisWorkWriteCheckers\s*===?\s*["']function["']/.test(global.text),
      "and the directories program binds the checkers only when their program is there");
    const workbench = await f.get("/assets/molis-work-workbench.js");
    assert.equal(workbench.status, 200);
    // The host tightens the whitespace and syntax of every script it serves, so the bundle is not there byte for byte.
    const made = workbench.text.search(/const molisWorkWriteCheckers\s*=\s*\(?[A-Za-z_$][\w$]*\)?\s*=>\s*\{/);
    assert.ok(made >= 0 && workbench.text.includes("/api/project-settings/write-checkers"), "the Workbench program carries it, for the settings opened inside the workbench");
    assert.ok(made < workbench.text.indexOf("typeof molisWorkWriteCheckers"), "ahead of the script that binds it");
  } finally { await f.close(); }
});

test("PA-41 the page saves through the route; stale or omitted expected_version succeeds locally while invalid or unauthenticated saves change nothing", { timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const app = await f.link(f.project, "app");
    const first = await f.save({ workspace_id: app, expected_version: 0, checkers: [NODE] });
    assert.equal(first.status, 200, first.text);
    const kept = { ...NODE, cwd: "." };
    assert.deepEqual(first.body, { workspace_id: app, version: 1, checkers: [kept] });

    // P1-06: single-user local save with stale expected_version succeeds (LWW) and increments version.
    const updatedName = "Node  syntax and formatting 🛠️ ".repeat(5) + "for scripts";
    const stale = await f.save({ workspace_id: app, expected_version: 0, checkers: [{ ...NODE, display_name: updatedName, timeout_ms: 200_001 }] });
    assert.equal(stale.status, 200, stale.text);
    const keptUpdated = { ...NODE, display_name: updatedName, cwd: ".", timeout_ms: 200_001 };
    assert.deepEqual(stale.body, { workspace_id: app, version: 2, checkers: [keptUpdated] });

    const invalid = await f.save({ workspace_id: app, expected_version: 2, checkers: [{ ...NODE, args: ["--check"] }] });
    assert.equal(invalid.status, 400, invalid.text);
    assert.equal(invalid.body?.code, "agent.write_checker_invalid");
    assert.match(JSON.stringify(invalid.body), /检查器「Node 语法」的参数里要有一个、也只能有一个 \{file\}/, "the action's own words reach the page");

    // Every language names the rule, not the generic "check your input".
    for (const [locale, says] of [["en", /enter the program as a name found on PATH/], ["ja", /プログラム名（PATH 上で検索）/]] as const) {
      const refused = await f.request(f.project, ROUTE, { workspace_id: app, expected_version: 2, checkers: [{ ...NODE, executable: "/tmp/not-a-program-name" }] }, TOKEN, { cookie: `molis_work_locale=${locale}` });
      assert.equal(refused.status, 400, refused.text);
      assert.match(String(refused.body?.error), says, locale);
    }

    const bare = await f.save({ workspace_id: app, expected_version: 2, checkers: [] }, null);
    assert.equal(bare.status, 403, bare.text);
    assert.equal(bare.body?.code, "host.request_refused", "the local control guard refuses it before the route");
    assert.deepEqual(await f.lists(), [{ workspace_id: app, version: 2, checkers: [keptUpdated] }], "nothing refused was kept");

    // Omitting expected_version also succeeds cleanly.
    const second = await f.save({ workspace_id: app, checkers: [] });
    assert.equal(second.status, 200, second.text);
    assert.equal((second.body as AgentWriteCheckerList | null)?.version, 3);
  } finally { await f.close(); }
});

test("PA-42 the form becomes the contract's shape, and a row's button changes only its own checker", () => {
  const fields = { display_name: " Biome ", executable: "Biome", args: "check --title \"two words\" \"\" {file}", applies_to: "js, .mjs，ts .js", cwd: " src ", timeout_seconds: "2.5" };
  const checker = writeCheckerFromFields(fields, ["biome", "biome-2"], null);
  assert.deepEqual(checker, { checker_id: "biome-3", display_name: "Biome", executable: "Biome", args: ["check", "--title", "two words", "", "{file}"],
    applies_to: [".js", ".mjs", ".ts"], cwd: "src", timeout_ms: 2500 });
  assert.deepEqual(writeCheckerFromFields({ ...fields, cwd: "", timeout_seconds: " " }, ["biome"], "kept-id"),
    { checker_id: "kept-id", display_name: "Biome", executable: "Biome", args: checker.args, applies_to: checker.applies_to },
    "a change keeps its id and leaves the empty fields absent");
  assert.equal(writeCheckerFromFields({ ...fields, executable: "-./" }, [], null).checker_id, "checker");

  assert.equal(writeCheckerFieldsOf({ ...NODE, cwd: "." }).timeout_seconds, "");
  const kept = { ...checker, cwd: "src", timeout_ms: 2500 };
  assert.deepEqual(writeCheckerFieldsOf(kept), { display_name: "Biome", executable: "Biome", args: "check --title \"two words\" \"\" {file}", applies_to: ".js .mjs .ts", cwd: "src", timeout_seconds: "2.5" });
  assert.deepEqual(writeCheckerFromFields(writeCheckerFieldsOf(kept), [], kept.checker_id), kept, "a checker read back and saved unchanged is the same checker");
  assert.deepEqual(writeCheckerFromFields({ ...fields, args: "--check" }, [], null).args, ["--check"], "no {file}: the page does not refuse, the action does");

  const a = { ...NODE, checker_id: "a" }, b = { ...NODE, checker_id: "b" }, c = { ...NODE, checker_id: "c" };
  assert.deepEqual(writeCheckersAfter([a, b, c], "c", "up"), [a, c, b]);
  assert.deepEqual(writeCheckersAfter([a, b, c], "a", "up"), [a, b, c]);
  assert.deepEqual(writeCheckersAfter([a, b, c], "b", "remove"), [a, c]);
  const changed = { ...b, display_name: "改过" };
  assert.deepEqual(writeCheckersAfter([a, b, c], "b", changed), [a, changed, c]);
  assert.deepEqual(writeCheckersAfter([a, b], null, c), [a, b, c]);
});

test("PA-42 editing another field preserves literal quotes, backslashes, empty and spaced arguments without shell evaluation", () => {
  const args = ['say "hello"', "C:\\tools\\checker", "", "two words", 'quote"only', "tail\\", "$(echo literal)", "{file}"];
  const kept = { ...NODE, args, cwd: ".", timeout_ms: 2500 };
  const fields = writeCheckerFieldsOf(kept);
  assert.equal(fields.args, String.raw`"say \"hello\"" "C:\\tools\\checker" "" "two words" "quote\"only" "tail\\" "$(echo literal)" {file}`);
  assert.deepEqual(writeCheckerFromFields({ ...fields, display_name: "Changed name" }, [], kept.checker_id),
    { ...kept, display_name: "Changed name" });
  assert.deepEqual(writeCheckerFromFields({ ...fields, args: String.raw`"C:\tools\checker" "a\"b" "one\\two" "" {file}` }, [], kept.checker_id).args,
    ["C:\\tools\\checker", 'a"b', "one\\two", "", "{file}"], "only escaped quotes and backslashes are decoded inside groups");
});
