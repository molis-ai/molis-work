// The person's checks through the public web server (115-3): the list a plugin's settings page gives a place to, read and changed by the platform's own
// requests; who may make them; and what a page under the platform's cover can and cannot reach.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDesktopWebCore, openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { checksFolder } from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";

const TOKEN = "checks-settings-token-0123456789", ROUTE = "/api/agent/checks", TYPES = { display_name: "Types", when: "after-changes", pace: "batch", command: "pnpm typecheck", files: [".ts"] } as const;

async function fixture(t: { after(work: () => Promise<void>): void }) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "checks-settings-"))), home = join(directory, ".molis-work");
  for (const name of ["app", "other"]) await mkdir(join(directory, name));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const [project, neighbour] = [await catalog.createProject({ display_name: "Cinema", actor_id: "user" }), await catalog.createProject({ display_name: "Next door", actor_id: "user" })];
  catalog.close();
  const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home, controlToken: TOKEN });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let key = 0;
  const request = async <T = { code?: string; error?: string }>(projectId: string, path: string, body?: unknown, extra: Record<string, string> = {}, token: string | null = TOKEN) => {
    const response = await fetch(`${origin}/projects/${encodeURIComponent(projectId)}${path}`, { method: body === undefined ? "GET" : "POST", headers: { origin, "x-molis-work-idempotency-key": `checks-${++key}`, ...(token ? { "x-molis-work-control-token": token } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, text, body: (/json/.test(response.headers.get("content-type") ?? "") ? JSON.parse(text) : {}) as T };
  };
  const directories = async (id: string) => (await request<ProjectDirectories>(id, "/api/project-settings/directories")).body;
  const link = async (id: string, folder: string) => {
    const { revision } = await directories(id), done = await request<ProjectDirectories>(id, "/api/project-settings/directories", { change: "set_default", input: { workspace_path: join(directory, folder), expected_revision: revision } });
    assert.equal(done.status, 200, done.text);
    return done.body.directories.find(item => item.default)!.workspace_id;
  };
  return { directory, project: project.project_id, neighbour: neighbour.project_id, request, link, directories,
    enable: async (id: string, plugin_id: string, off = false) => {
      const response = await fetch(`${origin}/api/settings/projects/${id}/plugins`, { method: off ? "DELETE" : "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": `enable-${++key}`, "x-molis-work-control-token": TOKEN },
        body: JSON.stringify({ plugin_id, expected_revision: await projectPluginRevisionAt(origin, id) }) });
      assert.equal(response.status, 200, await response.text());
    },
    /** A page that is not under a project, as the browser asks for it. */
    page: async (path: string, headers: Record<string, string> = {}) => { const response = await fetch(origin + path, { headers }); return { status: response.status, text: await response.text() }; } };
}

test("the list is one folder's; a change answers the list as it now is, and a neighbour's folder is not there", { timeout: 120_000 }, async t => {
  const f = await fixture(t), app = await f.link(f.project, "app"), other = await f.link(f.neighbour, "other");
  const read = await f.request<AgentChecksView>(f.project, ROUTE);
  assert.deepEqual([read.status, read.body.folder.workspace_id, read.body.checks], [200, app, []], read.text);
  const saved = await f.request<AgentChecksView>(f.project, `${ROUTE}?workspace=${app}`, { save: TYPES, shared: false });
  assert.deepEqual(saved.body.checks.map(row => [row.display_name, row.on, row.origin]), [["Types", true, "own"]], saved.text);
  const off = await f.request<AgentChecksView>(f.project, `${ROUTE}?workspace=${app}`, { turn: saved.body.checks[0]!.check_id, on: false });
  assert.deepEqual(off.body.checks.map(row => row.on), [false]);
  for (const body of [undefined, { save: TYPES, shared: false }]) assert.equal((await f.request(f.project, `${ROUTE}?workspace=${other}`, body)).body.code, "actions.missing");
  assert.deepEqual((await f.request<AgentChecksView>(f.neighbour, ROUTE)).body.checks, []);
  assert.deepEqual((await f.request<AgentChecksView>(f.project, ROUTE, { remove: saved.body.checks[0]!.check_id })).body.checks, []);
});

test("a check that is on stands with the person's other lasting allows, by its own name and command", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  await f.request(f.project, ROUTE, { save: TYPES, shared: false });
  type Entry = { owner: string; id: string; expected: string; title: string; actor: string; scope: string[] };
  const listed = async () => (JSON.parse((await f.page("/api/settings/authorizations?project_id=" + f.project, { "x-molis-work-control-token": TOKEN })).text) as { entries: Entry[] }).entries.filter(entry => entry.owner === "command");
  const [entry] = await listed();
  assert.deepEqual([entry?.title, entry?.actor, entry?.scope[0]], ["Types", "检查与 Hooks", "pnpm typecheck"]);
});

test("a new project's default folder has its list before it is there; running one makes it", { timeout: 120_000 }, async t => {
  const f = await fixture(t), [output] = (await f.directories(f.project)).directories;
  const made = async () => (await f.directories(f.project)).directories[0]!.state;
  const saved = await f.request<AgentChecksView>(f.project, ROUTE, { save: TYPES, shared: false });
  assert.deepEqual([saved.body.folder.workspace_id, saved.body.checks.length, await made()], [output!.workspace_id, 1, "not_created"], saved.text);
  const tried = await f.request<{ state: string }>(f.project, ROUTE, { try: { ...TYPES, command: "true" } });
  assert.deepEqual([tried.status, await made()], [200, "ok"], tried.text);
});

test("a conversation in a worktree has its folder's switches and the worktree's own hooks file", () => {
  const folder = (id: string) => ({ workspace_id: id, name: id, read_only: false, prepare: async () => {}, at: { project_id: "p", workspace_id: id, folder: `/${id}`, read_only: false } });
  const folders = [folder("app"), folder("other")];
  assert.deepEqual([checksFolder(folders, undefined, undefined), checksFolder(folders, "other", "/other"), checksFolder(folders, "gone", undefined)], [folders[0], folders[1], undefined]);
  assert.deepEqual(checksFolder(folders, "app", "/trees/one"), { workspace_id: "app", name: "app", read_only: false, at: { project_id: "p", workspace_id: "app", folder: "/trees/one", read_only: false } });
});

test("a refusal says in the person's words what is wrong, and changes nothing", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  const refused = async (body: unknown) => { const { status, body: { error } } = await f.request(f.project, ROUTE, body); return [status, error]; };
  assert.deepEqual(await refused({ save: { ...TYPES, command: "  " }, shared: false }), [400, "请先输入要运行的命令。"]);
  assert.deepEqual(await refused({ save: { ...TYPES, files: ["ts"] }, shared: false }), [400, "「ts」不是有效的文件后缀，请按 .ts 格式填写。"]);
  assert.deepEqual(await refused({ remove: "no-such-check" }), [400, "这条检查已不存在，列表已更新。"]);
  for (const two of [{ remove: "a", decide: [], shown: [] }, {}, { turn: "a" }, { decide: [] }]) assert.equal((await refused(two))[0], 400);
  assert.deepEqual((await f.request<AgentChecksView>(f.project, ROUTE)).body.checks, []);
});

test("only the person's own workbench reaches them: not without its token, and not a plugin's page", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  for (const body of [undefined, { save: TYPES, shared: false }]) {
    assert.ok([401, 403].includes((await f.request(f.project, ROUTE, body, {}, null)).status), "no control token");
    assert.ok([401, 403].includes((await f.request(f.project, ROUTE, body, { "x-molis-plugin-page": "page-of-a-plugin" })).status), "a page's own request");
  }
  assert.deepEqual((await f.request<AgentChecksView>(f.project, ROUTE)).body.checks, []);
});

test("Coding's settings page has the platform's list above its own page, drawn outside the plugin's frame, in the person's language", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  await f.enable(f.project, CODING_PLUGIN_ID);
  const page = await f.page(`/settings/${CODING_PLUGIN_ID}?project=${f.project}`);
  assert.equal(page.status, 200, page.text.slice(0, 400));
  const sections = page.text.match(/<section\b[^>]*\sdata-checks(?=[\s>])[^>]*>/g) ?? [];
  assert.equal(sections.length, 1, "the platform hosts one checks section");
  const section = sections[0]!;
  assert.match(section, /\sclass="mw-settings-section checks"/);
  assert.match(section, /\sdata-slot="settings-section"/);
  assert.ok(section.includes(` data-prefix="/projects/${f.project}"`), "the section reads the current project's checks");
  assert.match(page.text, /检查与 Hooks/);
  // Opened from a conversation, it begins with that conversation's folder.
  assert.match((await f.page(`/settings/${CODING_PLUGIN_ID}?project=${f.project}&checks_folder=second%22%3E`)).text, /data-folder="second&quot;&gt;"/);
  assert.match((await f.page(`/settings/${CODING_PLUGIN_ID}?project=${f.project}&checks_open=one%22%3E`)).text, /data-open="one&quot;&gt;"/, "and with the check it came to see");
  assert.match((await f.page(`/settings/${CODING_PLUGIN_ID}?project=${f.project}`, { cookie: "molis_work_locale=en" })).text, /Checks and hooks/);
  assert.doesNotMatch((await f.request(f.project, "/settings/workspaces")).text, /<section[^>]*data-checks|写后检查器/, "the folders page no longer has them");
});

test("the list stays where it is while the plugin that gives it a place is off, for its checks go on; and the card is told of a page only while there is one", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  await f.enable(f.project, CODING_PLUGIN_ID);
  assert.equal((await f.request<AgentChecksView>(f.project, ROUTE)).body.settings_page, CODING_PLUGIN_ID);
  await f.request(f.project, ROUTE, { save: TYPES, shared: false });
  await f.enable(f.project, CODING_PLUGIN_ID, true);
  const page = await f.page(`/settings/${CODING_PLUGIN_ID}?project=${f.project}`), list = (await f.request<AgentChecksView>(f.project, ROUTE)).body;
  assert.equal((page.text.match(/<section\b[^>]*\sdata-checks(?=[\s>])/g) ?? []).length, 1, page.text.slice(0, 300));
  assert.deepEqual([list.settings_page, list.checks.map(row => row.on)], [undefined, [true]]);
});

test("turning a check off in one project leaves the same one on in another project of the same folder", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  for (const id of [f.project, f.neighbour]) { await f.link(id, "app"); await f.request(id, ROUTE, { save: TYPES, shared: false }); }
  const on = async (id: string) => (await f.request<AgentChecksView>(id, ROUTE)).body.checks.map(row => row.on), [check] = (await f.request<AgentChecksView>(f.neighbour, ROUTE)).body.checks;
  await f.request(f.neighbour, ROUTE, { turn: check!.check_id, on: false });
  assert.deepEqual([await on(f.project), await on(f.neighbour)], [[true], [false]]);
});

test("a command that would run a file's name is refused in the person's words, and so is a whole file name where an ending is asked for", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  const refused = async (more: object) => { const { status, body: { error } } = await f.request(f.project, ROUTE, { save: { ...TYPES, ...more }, shared: false }); return [status, error]; };
  assert.deepEqual(await refused({ pace: "file", command: "bash -c 'eslint {file}'" }), [400, "文件名会被当作命令执行。请勿将 {file} 写在 bash -c 等引号内，而应单独作为一个参数。"]);
  assert.deepEqual(await refused({ files: ["package.json"] }), [400, "「package.json」不是有效的文件后缀，请按 .ts 格式填写。"]);
});

test("S-directory-read-only tryOnce over HTTP is refused on read-only project folders and runs nothing", { timeout: 120_000 }, async t => {
  const f = await fixture(t);
  await f.link(f.project, "app");
  const { revision } = await f.directories(f.project);
  const added = await f.request<ProjectDirectories>(f.project, "/api/project-settings/directories", {
    change: "add",
    input: { workspace_path: join(f.directory, "other"), access: "read", expected_revision: revision },
  });
  assert.equal(added.status, 200, added.text);
  const readOnly = added.body.directories.find(item => item.canonical_path === join(f.directory, "other"));
  assert.ok(readOnly && readOnly.access === "read", added.text);
  const tried = await f.request(f.project, `${ROUTE}?workspace=${encodeURIComponent(readOnly.workspace_id)}`, {
    try: { ...TYPES, command: "echo ran > pwned.txt" },
  });
  assert.equal(tried.status, 403, tried.text);
  assert.equal(tried.body.code, "projects.directory_read_only", tried.text);
  assert.equal(await access(join(f.directory, "other", "pwned.txt")).then(() => true, () => false), false);
});
