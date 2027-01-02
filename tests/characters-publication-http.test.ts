import "./fixtures/host-provisions.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { readCurrentRole, resolveRoleCharacter } from "../apps/local-host/dist/characters-host.js";

/** No plugin here brings a role. */
const noPlugins = (project_id: string) => ({ project_id, list: () => [], read: () => null });
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { platformSurfaceClientScript } from "@molis-ai/molis-work-app-workbench";
import { renderCharacters } from "@molis-ai/molis-work-app-workbench/testing";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openCharacters } from "./fixtures/characters-store.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

test("ROLE-01 ROLE-04 ROLE-07 ROLE-08 roles are saved, added to a project, frozen and listed through the real project routes without requiring Coding", async t => {
  const home = mkdtempSync(join(tmpdir(), "characters-http-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const first = await catalog.createProject({ display_name: "角色发布", actor_id: "web-user" });
  const second = await catalog.createProject({ display_name: "角色复用", actor_id: "web-user" });
  assert.equal(catalog.listProjectPlugins(first.project_id).includes(builtinPluginUuid("coding")), false);
  catalog.close();
  const token = "character-test-control-token-123456789";
  let server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token });
  const start = async () => {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string"); return `http://127.0.0.1:${address.port}`;
  };
  let origin = await start();
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); });
  const request = async (project: string, method: string, path: string, body?: unknown, authorized = true) => {
    const response = await fetch(`${origin}/projects/${project}/api/platform/characters${path}`, {
      method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), ...(authorized ? { "x-molis-work-control-token": token } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  // RAC-459: the Assistant's picker in a project reads the same catalog the page does, through Characters' public action.
  const choices = async (project: string) => {
    const response = await fetch(`${origin}/projects/${project}/api/assistant/characters`, { headers: { origin, "x-molis-work-control-token": token } });
    assert.equal(response.status, 200);
    const { catalog, role_tools } = await response.json() as { catalog: CharacterRoleCatalog; role_tools: string[] };
    for (const tool of ["ask-user", "read-file", "list", "search"]) assert.ok(role_tools.includes(tool), tool);
    // A read-write folder given for one round lets the Assistant edit there, each change reviewed (user 2026-12-16); commands stay out.
    for (const tool of ["write", "edit-file"]) assert.ok(role_tools.includes(tool), tool);
    assert.ok(!role_tools.includes("run-command"), "run-command");
    return catalog;
  };
  const a = (method: string, path: string, body?: unknown, authorized = true) => request(first.project_id, method, path, body, authorized);
  const b = (method: string, path: string, body?: unknown) => request(second.project_id, method, path, body);
  const patch = { title: "证据核对 <script>", instructions: "先验证实际结果。\n未验证项目保留 UNVERIFIED。", host_tools: ["read-file", "search"] };
  assert.equal((await a("POST", "/originals", patch, false)).status, 403);
  // ROLE-01: creating a role makes it available at once.
  const skills = [{ source: { kind: "plugin", plugin_id: builtinPluginUuid("coding") }, skill_id: "evidence-review" }];
  const created = await a("POST", "/originals", { ...patch, skills, owner_actor_id: "other" }); assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.character.instructions, patch.instructions);
  const id = created.body.character.character_id, path = `/originals/${id}`;
  const read = async () => (await a("POST", "/roles/content", { role: { kind: "personal", character_id: id } })).body;
  assert.deepEqual((await read()).skills, skills);
  assert.equal((await a("PUT", path, { ...patch, skills: [skills[0], skills[0]] })).status, 400);
  assert.equal((await a("PUT", path, patch)).status, 200);
  assert.deepEqual((await read()).skills, skills, "omitting skill references preserves them");
  assert.equal((await a("PUT", path, { ...patch, skills: [] })).status, 200);
  assert.deepEqual((await read()).skills ?? [], [], "explicitly clearing every skill survives a fresh read");
  // RAC-71: the Host's door answers what the person's action answers: a role that is not there is 404, a body that is no object 400.
  const missing = await a("POST", "/originals/missing/state", { state: "disabled" });
  assert.deepEqual([missing.status, missing.body.code], [404, "characters.not_found"]);
  const shapeless = await a("POST", path + "/state", [1]);
  assert.deepEqual([shapeless.status, shapeless.body.code], [400, "actions.input_invalid"]);
  // S2A-P1-07 (decision 97): both refusals read as their dictionary words in a shipped language, never the English developer message.
  const shipped = (key: string) => (["zh", "en", "ja"] as const).map(locale => pageText(locale)(key));
  for (const refusal of [missing, shapeless]) {
    // A key the answer keeps is what it reads as; one with no key left reads as its kind's shared sentence.
    const key = typeof refusal.body.text_key === "string" ? refusal.body.text_key : "common.error.invalid";
    assert.ok(shipped(key).includes(refusal.body.error), JSON.stringify(refusal.body));
  }
  assert.doesNotMatch(String(missing.body.error), /^Character /u);
  assert.notEqual(shapeless.body.error, "Invalid character request");
  // ROLE-04: a member in this project, both sections following the original.
  const added = await a("POST", "/members", { character_id: id }); assert.equal(added.status, 200, JSON.stringify(added.body));
  const member = added.body.role.current.member_id as string, choice = { kind: "project", member_id: member } as const;
  assert.deepEqual(added.body.role.current.original, { kind: "personal", character_id: id });
  const frozen = resolveRoleCharacter(home, "web-user", first.project_id, choice, noPlugins(first.project_id));
  assert.deepEqual([frozen.instructions, frozen.owner_actor_id, frozen.project_id], [patch.instructions, "web-user", first.project_id]);
  assert.throws(() => resolveRoleCharacter(home, "other-user", first.project_id, choice, noPlugins(first.project_id)), { code: "characters.disabled", kind: "invalid", text_key: "common.error.character-removed" }, "another person never resolves this member");
  assert.throws(() => resolveRoleCharacter(home, "web-user", second.project_id, choice, noPlugins(second.project_id)), { code: "characters.disabled", kind: "invalid", text_key: "common.error.character-removed" }, "a member of one project is not another project's role");
  // ROLE-07: the running round retains its admitted content across an edit.
  const edited = await a("PUT", path, { ...patch, instructions: "新的做事方式" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body)); assert.equal(edited.body.character.instructions, "新的做事方式");
  assert.equal(frozen.instructions, patch.instructions);
  assert.equal(resolveRoleCharacter(home, "web-user", first.project_id, choice, noPlugins(first.project_id)).instructions, "新的做事方式", "a new choice follows the original's newest version");
  // The picker lists the original and this project's member; another project has the original and no member.
  const offered = await choices(first.project_id);
  assert.deepEqual(offered.members.map(item => [item.role.current.member_id, item.title, item.availability.available]), [[member, patch.title, true]]);
  const elsewhere = await choices(second.project_id);
  assert.deepEqual([elsewhere.members.length, elsewhere.originals.map(item => item.ref.character_id)], [0, [id]]);
  // ROLE-08: a turned-off member is offered with Characters' reason and refused as a new choice, while the current content remains readable.
  const turnedOff = await a("POST", `/members/${member}/state`, { state: "disabled" });
  assert.equal(turnedOff.status, 200, JSON.stringify(turnedOff.body));
  assert.throws(() => resolveRoleCharacter(home, "web-user", first.project_id, choice, noPlugins(first.project_id)), { code: "characters.disabled" });
  assert.deepEqual((await choices(first.project_id)).members.map(item => item.availability), [{ available: false, reason: "disabled" }]);
  assert.equal(readCurrentRole(home, "web-user", first.project_id, frozen.ref, noPlugins(first.project_id)).instructions, "新的做事方式");
  const fromOtherProject = await b("POST", "/roles/content", { role: choice });
  assert.deepEqual([fromOtherProject.status, fromOtherProject.body.code], [404, "characters.not_found"]);
  await new Promise<void>(resolve => server.close(() => resolve()));
  server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token }); origin = await start();
  const reopened = await a("GET", "/roles"); assert.equal(reopened.status, 200);
  assert.deepEqual([reopened.body.originals[0].ref.character_id, reopened.body.members[0].availability.available], [id, false]);
  // Deleting the original ends access for new and running rounds alike.
  const records = openCharacters(home, "web-user"); records.service.setState(id, "tombstoned"); records.close();
  assert.throws(() => readCurrentRole(home, "web-user", first.project_id, frozen.ref, noPlugins(first.project_id)), { code: "characters.not_found", kind: "not_found", text_key: "workbench.characters.error.not-found" });
  // Plan C: the project's roles page is 项目设置 › 角色, embedded in project settings.
  const page = await fetch(`${origin}/projects/${first.project_id}/settings/characters?embed=1`, { headers: { "x-molis-work-control-token": token } }); assert.equal(page.status, 200);
  const html = await page.text(); assert.ok(html.includes('data-settings-panel="characters"')); assert.ok(html.includes('data-character-api="/projects/' + first.project_id));
});

test("Character manager client parses and its server-rendered route is escaped", () => {
  // RAC-69: the bundled client parses, and registers the surface's factory with the workbench's deferred loader (CHR-1).
  const client = platformSurfaceClientScript("/assets/platform/characters.js");
  assert.doesNotThrow(() => new Function(client)); assert.match(client, /molisWorkbenchPluginFactories/);
  const html = renderCharacters({ route_prefix: '/projects/"<script>', primitives: { escape: value => escapeHtml(String(value)) } });
  assert.ok(!html.includes('/projects/"<script>'));
  assert.ok(html.includes('data-character-drawer'));
});

test("HTTP import previews lazily, rejects forged input and preserves the content read before a source update", async t => {
  const home = mkdtempSync(join(tmpdir(), "character-import-http-")), config = join(home, "codex"), skill = join(config, "skills", "guide");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  mkdirSync(skill, { recursive: true }); writeFileSync(join(config, "AGENTS.md"), "RULE"); writeFileSync(join(skill, "SKILL.md"), "---\nname: Guide\ndescription: Fixture\n---\nRead guide.txt"); writeFileSync(join(skill, "guide.txt"), "OLD_ATTACHMENT");
  const project = await catalog.createProject({ display_name: "Import", actor_id: "web-user" }); catalog.close();
  const token = "character-http-fixture-control-123456789", server = createMolisWorkWebServer({ homeDirectory: home, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address() as { port: number }, origin = `http://127.0.0.1:${address.port}`, prefix = `/projects/${project.project_id}/api/platform/characters`;
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(home, { recursive: true, force: true }); });
  const request = async (path: string, body?: unknown, authorized = true) => { const response = await fetch(origin + prefix + path, { method: body === undefined ? "GET" : "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), ...(authorized ? { "x-molis-work-control-token": token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; };
  assert.equal((await request("/imports/discover", { runtime_id: "codex", config_root: config }, false)).status, 403);
  const scan = await request("/imports/discover", { runtime_id: "codex", config_root: config }); assert.equal(scan.status, 200);
  const candidate = scan.body.candidates[0], s = candidate.snapshot.skills[0]; assert.equal(s.files[0].content, undefined); assert.ok(s.files.every((f: { bytes: unknown }) => typeof f.bytes === "number"));
  const selection = { rule_paths: candidate.snapshot.rules.map((r: { path: string }) => r.path), skill_ids: [s.id] };
  const preview = await request("/imports/file", { candidate_id: candidate.candidate_id, skill_id: s.id, path: "guide.txt" }); assert.equal(preview.body.content, "OLD_ATTACHMENT");
  // RAC-71: the Host's door answers the action's own refusal: a path outside the scanned skill and a forged candidate are 400 characters.invalid.
  const outside = await request("/imports/file", { candidate_id: candidate.candidate_id, skill_id: s.id, path: "../AGENTS.md" }); assert.deepEqual([outside.status, outside.body.code], [400, "characters.invalid"]);
  const forged = await request("/imports", { candidate_id: "forged", snapshot: candidate.snapshot, selection }); assert.deepEqual([forged.status, forged.body.code], [400, "characters.invalid"]);
  const imported = await request("/imports", { candidate_id: candidate.candidate_id, selection }); assert.equal(imported.status, 200); const id = imported.body.character.character_id;
  const repeated = await request("/imports", { candidate_id: candidate.candidate_id, selection }); assert.equal(repeated.body.replayed, true); assert.equal(repeated.body.character.character_id, id);
  const original = await request(`/originals/${id}/file`, { skill_id: s.id, path: "guide.txt" }); assert.equal(original.status, 200);
  writeFileSync(join(skill, "guide.txt"), "NEW_ATTACHMENT"); const rescanned = (await request("/imports/discover", { runtime_id: "codex", config_root: config })).body.candidates[0];
  const updated = await request("/imports", { candidate_id: rescanned.candidate_id, selection, existing: { character_id: id } }); assert.equal(updated.status, 200); assert.equal(updated.body.character.character_id, id);
  const missing = await request("/imports", { candidate_id: rescanned.candidate_id, selection, existing: { character_id: "missing" } }); assert.deepEqual([missing.status, missing.body.code], [404, "characters.not_found"]);
  assert.equal((await request(`/originals/${id}/file`, { skill_id: s.id, path: "guide.txt" })).body.content, "NEW_ATTACHMENT");
  assert.equal(original.body.content, "OLD_ATTACHMENT");
  // The role list names the imported Skills and carries none of their files' contents.
  const list = await request("/roles"); assert.equal(list.body.originals.length, 1); assert.deepEqual(list.body.originals[0].imported_skills.map((k: { id: string }) => k.id), [s.id]); assert.doesNotMatch(JSON.stringify(list.body), /_ATTACHMENT/u);
  const records = openCharacters(home, "web-user"); records.service.setState(id, "tombstoned"); records.close();
  const fresh = await request("/imports", { candidate_id: rescanned.candidate_id, selection }); assert.equal(fresh.status, 200); assert.notEqual(fresh.body.character.character_id, id);
});
