import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillCatalogEntry, SkillScope, SkillSettingsSetRequest } from "@molis-ai/molis-work-contracts/services/skills";
import { SkillCatalog, homeAgentDefinitions, type CatalogSkill } from "@molis-ai/molis-work-app-local-host/testing";
import { packageAuthor } from "./fixtures/code-package.js";
import { CONTENT_PLUGIN_ID, MEETING_NOTES, contentBundle } from "./fixtures/content-package.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

test("personal and project Skill overrides are independent; uses follow the round even when it inherits its setting", async t => {
  const home = await mkdtemp(join(tmpdir(), "skill-settings-layers-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const definitions = homeAgentDefinitions(home);
  const plugin = "39118601-276f-43fe-84ee-2dbb379fd92b";
  const ref = { source: { kind: "plugin" as const, plugin_id: plugin }, install_id: "shared", skill_id: "review" };
  const skill: CatalogSkill = { ref, declaration: { skill_id: ref.skill_id, name: "Review", summary: "Review", description: "Review a document", tools: [], applies_to: "both" },
    body: "Review it", pack: { plugin_id: plugin, title: "Reviews", publisher_label: "Example", scope: "home" }, availability: { available: true }, assertCurrent() {} };
  const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([skill]), resource: () => { throw new Error("unused"); } });
  const caller = (project_id: string | null): ActionExecutionContext => ({ actor_id: "person", project_id, audience: "user", permissions: [],
    principal: { kind: "human", entry: "workbench" }, beforeEffect: async () => {} });
  const personal = caller(PERSONAL_SPACE_PROJECT_ID), project = caller("project-a"), global = caller(null);
  const set = (who: ActionExecutionContext, scope: SkillScope, state: SkillSettingsSetRequest["state"]) =>
    catalog.setState(who, { scope, state, install_id: ref.install_id, skill_id: ref.skill_id });
  const entry = async (who: ActionExecutionContext) => (await catalog.list(who, {})).skills[0]!;

  await assert.rejects(set(global, "project", "auto"), { code: "skills.scope_mismatch" });
  await set(personal, "home", "auto");
  for (const who of [personal, project, global]) {
    const inherited = await entry(who);
    assert.deepEqual([inherited.state, inherited.enabled?.scope], ["auto", "home"]);
  }

  // A round's automatic read in personal space and an accepted named read in the project both inherit home.
  const autoRead = await catalog.readBodies({ ...personal, skill_round: { consumer: "assistant", named: [], round: "personal-round", auto_chars: skill.body.length } }, [ref]);
  assert.deepEqual(autoRead.results, [{ ref, ok: true, name: "Review", body: skill.body }]);
  await catalog.recordAcceptedUses({ ...project, skill_round: { consumer: "coding", named: [ref] } }, { accepted: true, refs: [ref], run_ref: "project-run" });
  assert.deepEqual((await entry(personal)).recent_uses, { assistant: 1 });
  assert.deepEqual((await entry(project)).recent_uses, { coding: 1 });
  assert.equal((await entry(global)).last_used, undefined);
  assert.deepEqual(definitions.skills.uses(ref.install_id, ref.skill_id).map(use => use.scope_ref).sort(), [personal.project_id, project.project_id].sort());

  await catalog.recordAcceptedUses({ ...global, skill_round: { consumer: "assistant", named: [ref] } }, { accepted: true, refs: [ref], run_ref: "home-run" });
  assert.equal((await entry(global)).last_used?.run_ref, "home-run");
  assert.deepEqual((await entry(personal)).recent_uses, { assistant: 1 });

  await set(personal, "project", "manual");
  assert.equal((await entry(personal)).enabled?.scope, "project");
  assert.equal(definitions.skills.setting("home", ref.install_id, ref.skill_id)?.state, "auto");
  assert.equal(definitions.skills.setting(PERSONAL_SPACE_PROJECT_ID, ref.install_id, ref.skill_id)?.state, "manual");
  assert.deepEqual((await catalog.readBodies(personal, [ref])).results, [{ ref, ok: false, reason: "not_named" }]);
  assert.equal((await entry(project)).state, "auto");
  await set(project, "project", "off");
  await set(personal, "home", "off");
  assert.equal((await entry(personal)).state, "manual");
  await set(personal, "home", "auto");
  assert.deepEqual((await catalog.readBodies(project, [ref])).results, [{ ref, ok: false, reason: "off" }]);
  assert.equal((await entry(global)).state, "auto");
  const restored = await set(project, "project", "inherit");
  assert.deepEqual([restored.state, restored.enabled?.scope, restored.local_state], ["auto", "home", undefined]);
  await set(global, "home", "manual");
  assert.equal((await entry(project)).state, "manual");
  assert.equal((await entry(personal)).local_state, "manual");
});

test("the personal-space settings page and the global page address their respective Skill layers", async t => {
  const home = await mkdtemp(join(tmpdir(), "skill-pages-"));
  const controlToken = randomUUID();
  const server = createSingleHomeTestWebServer({ homeDirectory: home, controlToken });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(home, { recursive: true, force: true });
  });
  // Dispatch to the desktop HTTP listener, including routing, entry credentials and action authorization.
  const request = async (path: string, body?: object, expectedStatus = 200) => {
    const incoming = new IncomingMessage(new Socket()), response = new ServerResponse(incoming);
    incoming.method = body ? "POST" : "GET";
    incoming.url = path;
    incoming.headers = { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json",
      "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() };
    if (body) incoming.push(Buffer.from(JSON.stringify(body)));
    incoming.complete = true;
    incoming.push(null);
    const end = t.mock.method(response, "end");
    await server.listeners("request")[0]!.call(server, incoming, response);
    const text = String(end.mock.calls[0]!.arguments[0]);
    assert.equal(response.statusCode, expectedStatus, path + " " + text);
    return text;
  };
  const prefix = `/projects/${PERSONAL_SPACE_PROJECT_ID}`;
  const localPage = await request(prefix + "/settings/kit");
  assert.ok(localPage.includes(`data-kit-settings data-project="${PERSONAL_SPACE_PROJECT_ID}"`));
  assert.ok(localPage.includes(`href="/settings/kit?project=${PERSONAL_SPACE_PROJECT_ID}"`));
  const globalPage = await request(`/settings/kit?project=${PERSONAL_SPACE_PROJECT_ID}`);
  assert.ok(globalPage.includes('data-kit-settings data-project=""'));
  assert.ok(globalPage.includes(`href="${prefix}/settings/kit"`));

  const list = async (base: string) => (JSON.parse(await request(base + "/api/skills/list", {})) as { skills: SkillCatalogEntry[] }).skills;
  const install = prefix + "/api/plugin-trust";
  const { preview_id } = JSON.parse(await request(install + "/install/preview", { bundle: contentBundle(packageAuthor(), { scope: "home" }) }));
  await request(install + "/install/confirm", { preview_id, consent: true });
  const skill = (await list("")).find(row => row.pack.plugin_id === CONTENT_PLUGIN_ID && row.ref.skill_id === MEETING_NOTES.id);
  assert.ok(skill);
  const input = { install_id: skill.ref.install_id, skill_id: skill.ref.skill_id };
  const { project } = JSON.parse(await request("/api/settings/projects", { display_name: "Review", user_confirmed: true }, 201)) as { project: { project_id: string } };
  const other = `/projects/${project.project_id}`;
  const selected = async (base: string) => (await list(base)).find(row => row.ref.install_id === input.install_id && row.ref.skill_id === input.skill_id)!;
  await request(prefix + "/api/skills/set", { ...input, scope: "home", state: "manual" });
  assert.equal((await selected(prefix)).enabled?.scope, "home");
  await request(prefix + "/api/skills/set", { ...input, scope: "project", state: "auto" });
  assert.equal((await selected(prefix)).enabled?.scope, "project");
  assert.equal((await selected("")).state, "manual");
  assert.equal((await selected(other)).enabled?.scope, "home");
  assert.equal((await selected(other)).state, "manual");
  await request(prefix + "/api/skills/set", { ...input, scope: "project", state: "inherit" });
  const inherited = await selected(prefix);
  assert.deepEqual([inherited.state, inherited.enabled?.scope, inherited.local_state], ["manual", "home", undefined]);

  await request(other + "/api/skills/set", { ...input, scope: "project", state: "off" });
  const overview = JSON.parse(await request(install + "/overview")) as { plugins: { plugin_id: string; uninstall_target?: object }[] };
  const target = overview.plugins.find(plugin => plugin.plugin_id === CONTENT_PLUGIN_ID)?.uninstall_target;
  assert.ok(target);
  await request(install + "/installed/uninstall", { plugin_id: CONTENT_PLUGIN_ID, keep_data: true, target });
  assert.deepEqual(homeAgentDefinitions(home).skills.scopes(input.install_id), []);
  for (const base of ["", prefix, other]) assert.equal((await list(base)).some(row => row.ref.install_id === input.install_id), false);
});
