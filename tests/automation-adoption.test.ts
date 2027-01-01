import { fixtureIntegrations, serviceInstance } from "./fixtures/integration-plugins.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ONBOARDING_DOCUMENTS_INPUT_SCHEMA, ONBOARDING_DOCUMENTS_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { homeAgentDefinitions, homeIntegrationRegistry, IntegrationRegistry, offerProjectAutomation } from "@molis-ai/molis-work-app-local-host/testing";
import { homeConnectorDirectory, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { observationActions, type ObservationQueryOutput } from "@molis-ai/molis-work-contracts/services/observation";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { AUTOMATION_ADOPTION_PROVIDER_ID, automationAdoptionActions, type AutomationOfferResult, type AutomationReport, type AutomationReportSaveResult } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { AUTOMATION_OFFERS_FILE, AutomationRecommender, hideAutomationSuggestions, type AutomationCandidate, type AutomationFitPort } from "@molis-ai/molis-work-app-local-host/testing";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { sceneUsesSkill } from "@molis-ai/molis-work-service-blueprints";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, codeBundle, packageAuthor, withStage } from "./fixtures/code-package.js";
import { attachAutomationWorkspace } from "./fixtures/automation-workspace.js";
import { automationFitModel, offerSkills, turnSkillsOff } from "./fixtures/automation-fit-model.js";
import { contentBundle } from "./fixtures/content-package.js";
import { sandboxTimeout, operate, operationsOf, person } from "./fixtures/home-sandbox.js";
import { adopt, plugin, scene, states } from "./fixtures/scene-adoption.js";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";
import { homeSqlitePath, readVersionedFile } from "@molis-ai/molis-work-storage";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

/**
 * The Assistant bringing up a project's automation and turning it on (specs/automation-recommender §7; AUT-03, AUT-06, AUT-07, AUT-08; SLIM-19 BLIND-28):
 * connection suggestions come from the services' declared `project_hints`, not a list of names; the Assistant's card is placed once per
 * new find, runs as the person only, turns on exactly what was ticked and is undone without leaving anything behind.
 */
const base = (project: Pick<TestProject, "project_id">) => `/projects/${project.project_id}`;
const recommendations = (project: Pick<TestProject, "project_id">) => `${base(project)}/api/automation/recommendations`;
const offersFile = (home: string) => join(home, "config", "automation-offers.json");

async function scan(fixture: TestHome, project: TestProject): Promise<AutomationReport> {
  const response = await fetch(fixture.origin + recommendations(project), { headers: { "x-molis-work-control-token": fixture.controlToken } });
  assert.equal(response.status, 200, await response.clone().text());
  return await response.json() as AutomationReport;
}
const offer = (fixture: TestHome, project: Pick<TestProject, "project_id">) => fixture.web.post<AutomationOfferResult>(recommendations(project) + "/offer", {});
/** A look not repeated within minutes: the test moves the last look back instead of waiting. */
async function forgetLastLook(home: string) {
  const state = JSON.parse(await readFile(offersFile(home), "utf8")) as { rows: Array<{ looked_at: string | null }> };
  for (const row of state.rows) row.looked_at = "2000-01-01T00:00:00.000Z";
  await writeFile(offersFile(home), JSON.stringify(state) + "\n");
}

test("AUT-07 open reports survive scans elsewhere and keep their original save request until the project is replaced", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-automation-reports-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const owner = { actor: "person", project: "project", incarnation: "current" };
  const other = { ...owner, project: "other" };
  const service = new AutomationRecommender(home);
  const control = { assertCurrent() {}, beforeEffect() {} };
  let current = true;
  const ports = { directories: [], assertCurrent() { if (!current) throw new Error("source changed"); },
    read: async () => assert.fail("No directory to scan"), candidates: async () => ({ rows: [], gaps: [], assertCurrent() {} }) };
  const first = await service.scan(owner, ports, control);
  const second = await service.scan(owner, ports, control);
  const saves: string[] = [];
  const save = (report: AutomationReport, who = owner, target = service) =>
    target.save(who, report.save_token, control, async (input, guard) => {
      guard.assertCurrent();
      saves.push(input.request_id);
      return { status: "selection_required", candidates: [] };
    });
  const expired = { code: "actions.conflict" };
  for (let n = 1; n <= 64; n++) {
    const background = await service.scan(other, { ...ports, background: true }, control);
    if (n < 63) continue;
    await assert.rejects(save(background, other), expired);
    assert.equal(saves.length, n - 63);
    await save(first);
  }
  for (let n = 1; n <= 65; n++) await service.scan(other, ports, control);
  await save(second);
  await save(first);
  assert.notEqual(saves[0], saves[2]);
  assert.deepEqual(saves, [saves[0], saves[0], saves[2], saves[0]]);
  await assert.rejects(save(first, other), expired);
  await assert.rejects(save(first, { ...owner, actor: "different" }), expired);
  await assert.rejects(save(first, owner, new AutomationRecommender(home)), expired);
  current = false;
  await assert.rejects(save(first), /source changed/u);
  current = true;
  await service.scan({ ...owner, incarnation: "replacement" }, ports, control);
  await assert.rejects(save(first), expired);
  await assert.rejects(save(second), expired);
  assert.equal(saves.length, 4);
});

test("BLIND-28 keeps every preference and its full title across reopening and editing", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-automation-preferences-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "config"));
  const owner = { actor: "person", project: "project", incarnation: "current" };
  const longTitle = "Review the release notes for the next maintenance window. ".repeat(6) + "📚 Final sign-off";
  const suggestions = Array.from({ length: 201 }, (_, index) => ({
    id: index.toString(16).padStart(64, "0"), title: index === 0 ? longTitle : "Suggestion " + index,
  }));
  hideAutomationSuggestions(home, owner, suggestions.slice(0, -1));
  hideAutomationSuggestions(home, owner, suggestions.slice(-1));
  const ports = { directories: [], assertCurrent() {}, read: async () => assert.fail("No directory to scan"),
    candidates: async () => ({ rows: [], gaps: [], assertCurrent() {} }) };
  const control = { assertCurrent() {}, beforeEffect() {} };
  const service = new AutomationRecommender(home);
  const report = await service.scan(owner, ports, control);
  const expected = suggestions.map(item => ({ ...item, choice: "hidden" }));
  assert.deepEqual(report.preferences?.choices, expected);

  const first = suggestions[0]!;
  const changed = await service.change(owner, { save_token: report.save_token, suggestion_id: first.id, choice: "ignored" }, control);
  const ignored = { ...first, choice: "ignored" };
  assert.deepEqual(changed.choices.find(item => item.id === first.id), ignored);
  const reopenedService = new AutomationRecommender(home);
  const saved = await reopenedService.scan(owner, ports, control);
  assert.deepEqual(saved.preferences?.choices.find(item => item.id === first.id), ignored);

  await reopenedService.change(owner, { save_token: saved.save_token, suggestion_id: first.id, choice: "show" }, control);
  const reopened = await new AutomationRecommender(home).scan(owner, ports, control);
  assert.deepEqual(reopened.preferences?.choices, expected.slice(1));
});

test("§7 AUT-02: skills and roles are suggested on the text model's verdict, asked once for the same candidate and project", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-automation-fit-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "config"));
  const owner = { actor: "person", project: "project", incarnation: "current" };
  const candidate = (category: "skills" | "roles", key: string, description: string): AutomationCandidate => ({ category, key, title: key,
    purpose: { description }, reason: description, effect: "effect", requirements: [], risk: "risk",
    next: category === "roles" ? { kind: "role", owner_id: "owner", role_id: key } : { kind: "skill", ref: { source: { kind: "plugin", plugin_id: "p" }, install_id: "i", skill_id: key } as never } });
  let rows = [candidate("skills", "review", "Reviews test coverage"), candidate("skills", "slides", "Designs slide decks"), candidate("roles", "checker", "Checks builds")];
  const ports = { directories: [{ id: "w", title: "app" }], assertCurrent() {}, candidates: async () => ({ rows, gaps: [], assertCurrent() {} }),
    read: async (query: { kind: string; path: readonly string[] }) => query.kind === "directory"
      ? { outcome: "directory" as const, truncated: false, entries: [{ name: "package.json", path: ["package.json"], kind: "file" as const }] }
      : { outcome: "text" as const, text: JSON.stringify({ scripts: { test: "x" } }), fingerprint: "f" } };
  const control = { assertCurrent() {}, beforeEffect() {} };
  const asked: string[][] = [];
  let answer: "verdicts" | "fail" = "verdicts";
  const port: AutomationFitPort = { wording: () => "fixture", judge: async question => {
    asked.push(question.candidates.map(row => row.key));
    if (answer === "fail") throw new Error("model unreachable");
    const cited = question.evidence.map(entry => JSON.stringify([entry.workspace_id, entry.path]));
    return new Map(question.candidates.map(row => [JSON.stringify([row.category, row.key]),
      { fits: row.key !== "slides", already_configured: false, confidence: "high" as const, reason: "verdict on " + row.key, evidence: cited }]));
  } };
  let current: AutomationFitPort | null = port;
  const service = new AutomationRecommender(home, () => current);
  const shown = (report: AutomationReport) => report.groups.flatMap(group => group.suggestions.map(row => [group.category, row.title, row.reason, row.evidence.map(entry => entry.path)]));

  const first = await service.scan(owner, ports, control);
  assert.deepEqual(shown(first), [["skills", "review", "verdict on review", ["package.json"]], ["roles", "checker", "verdict on checker", ["package.json"]]]);
  assert.deepEqual(asked, [["review", "slides", "checker"]]);
  await service.scan(owner, ports, control);
  assert.equal(asked.length, 1, "the same candidates and evidence are not asked again");
  rows = [candidate("skills", "review", "Reviews test coverage and lint"), ...rows.slice(1)];
  await service.scan(owner, ports, control);
  assert.deepEqual(asked.at(-1), ["review"], "only the candidate whose words changed is asked again");

  rows = [...rows, candidate("skills", "fresh", "Writes release notes")];
  answer = "fail";
  const failed = await service.scan(owner, ports, control);
  assert.ok(!shown(failed).some(row => row[1] === "fresh"));
  assert.deepEqual(failed.gaps.filter(gap => gap.code === "judgment-unavailable").map(gap => gap.category), ["skills"]);
  answer = "verdicts";
  const quiet = await service.scan(owner, { ...ports, background: true }, control);
  assert.deepEqual(asked.at(-1), ["fresh"], "a look the person did not ask for does not ask again after a failure");
  assert.ok(quiet.gaps.some(gap => gap.code === "judgment-unavailable"));
  const retried = await service.scan(owner, ports, control);
  assert.deepEqual([asked.length, shown(retried).some(row => row[1] === "fresh")], [4, true], "the person's own look asks again");
  current = null;
  const none = await new AutomationRecommender(home, () => current).scan(owner, ports, control);
  assert.deepEqual(shown(none), [], "without a text model no skill or role is matched");
  assert.deepEqual(none.gaps.filter(gap => gap.code === "judgment-unavailable").map(gap => gap.category), ["skills", "roles"]);
});

test("§7 AUT-03 SCAF-04: a cold report takes hints from declared dependencies, files and Git remotes", { timeout: 60_000 }, async t => {
  const fixture = await openTestHome(t);
  // Register in a separate instance so the cold scan sees only the services saved in the Home.
  await fixtureIntegrations(() => assert.fail("a scan never binds a provider"), undefined, new IntegrationRegistry({}, fixture.home));
  const project = await fixture.createProject("Hints project");
  const folder = join(fixture.home, "hinted");
  await mkdir(join(folder, ".git"), { recursive: true });
  await writeFile(join(folder, "package.json"), JSON.stringify({ dependencies: { "@linear/sdk": "^20.0.0", "@sentry/node": "*" } }));
  await writeFile(join(folder, ".gitlab-ci.yml"), "stages: [test]\n");
  await writeFile(join(folder, ".git", "config"), "[remote \"origin\"]\n\turl = https://someone:secret-token@gitlab.com/team/private-repo.git\n[lfs]\n\turl = https://bitbucket.org/project/assets\n");
  await writeFile(join(folder, "pyproject.toml"), '[project]\ndescription = "dropbox"\ndependencies = [\n  "lark-oapi>=1", # "discord.py"\n]\n');
  await attachAutomationWorkspace(fixture, project, folder);
  const report = await scan(fixture, project);
  assert.ok(!report.gaps.some(gap => gap.code === "directory-unavailable" && gap.category === "connections"));
  const hinted = report.evidence.flatMap(row => (row.hints ?? []).map(hint => `${row.path}:${hint.service_id}:${hint.kind}:${hint.hint}`));
  assert.ok(hinted.includes("package.json:linear:dependency:@linear/sdk"), hinted.join("\n"));
  assert.ok(hinted.includes("package.json:sentry:dependency:@sentry/*"), `a scope hint matches any package of the scope: ${hinted.join(" | ")}`);
  assert.ok(hinted.includes(".gitlab-ci.yml:gitlab:file:.gitlab-ci.yml"));
  assert.ok(hinted.includes(".git/config:gitlab:git_host:gitlab.com"), "a remote on a declared host is matched by its host only");
  assert.doesNotMatch(JSON.stringify(report), /secret-token|someone|private-repo|\^20/, "nothing of the remote address or the versions is kept");
  assert.ok(hinted.includes("pyproject.toml:feishu:dependency:lark-oapi"), hinted.join("\n"));
  assert.ok(!hinted.some(row => /:(dropbox|discord|bitbucket|slack):/u.test(row)), "descriptions, comments and non-remote URL fields do not count");
  const connections = report.groups.find(group => group.category === "connections")!.suggestions;
  assert.ok(connections.length > 0 && connections.length <= 2);
  for (const row of connections) {
    assert.equal(row.next.kind, "connection");
    const service = row.next.kind === "connection" ? row.next.service_id : "";
    assert.ok(row.evidence.every(entry => (entry.hints ?? []).every(hint => hint.service_id === service)), "a suggestion's evidence names only its own service");
  }
});

test("§7 AUT-06 AUT-07: the Assistant's card is said once, never asks to turn a Skill back on, and stops with the person's switch", { timeout: 120_000 }, async t => {
  const fixture = await openTestHome(t);
  await automationFitModel(t, fixture);
  const project = await fixture.createProject("Said once"), folder = join(fixture.home, "said-once");
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), JSON.stringify({ scripts: { test: "fixture" }, devDependencies: { vitest: "*" }, dependencies: { "@linear/sdk": "*" } }));
  await attachAutomationWorkspace(fixture, project, folder);
  await homeConnectorDirectory(fixture.home);
  await installSamplePack(fixture, project);
  await turnSkillsOff(fixture, project.project_id, ["review-tests", "coverage-tests"]);

  // No folder: nothing is said (a project of its own, so this project's look is not spent).
  const empty = await fixture.createProject("No folder");
  assert.deepEqual(await offer(fixture, empty), { offered: false, reason: "no-workspace" });

  const simultaneous = await Promise.all([offer(fixture, project), offer(fixture, project)]);
  const first = simultaneous.find(result => result.offered);
  assert.equal(simultaneous.filter(result => result.offered).length, 1, "SCAF-04: two tabs make one suggestion card");
  assert.ok(first?.offered);
  const view = await fixture.web.get<AssistantWorkView>(`${base(project)}/api/assistant/works/${first.work_id}`);
  const card = view.cards.find(row => row.capability_id === automationAdoptionActions.adopt.capability_id)!;
  assert.deepEqual(card.fields.find(field => field.key === "adopt")!.options!.map(option => option.label), ["Linear"], "a Skill that fits and is off was turned off by the person");

  // Said once: the same find does not make the Assistant speak again; the look itself is not repeated within minutes.
  assert.deepEqual(await offer(fixture, project), { offered: false, reason: "recent" });
  await forgetLastLook(fixture.home);
  assert.deepEqual(await offer(fixture, project), { offered: false, reason: "nothing-new" });

  // The person's switch: off, the Assistant says nothing in any project.
  assert.deepEqual(await fixture.web.post(recommendations(project) + "/offers", { enabled: false }), { enabled: false });
  await forgetLastLook(fixture.home);
  assert.deepEqual(await offer(fixture, project), { offered: false, reason: "off" });
  const setting = await fetch(fixture.origin + recommendations(project) + "/offers", { headers: { "x-molis-work-control-token": fixture.controlToken } });
  assert.deepEqual(await setting.json(), { enabled: false });
});

test("§7 AUT-06 AUT-07 AUT-08: the Assistant's card runs as the person, turns on what was ticked and undoes it", { timeout: 120_000 }, async t => {
  const fixture = await openTestHome(t);
  await automationFitModel(t, fixture);
  const project = await fixture.createProject("Card project");
  const folder = join(fixture.home, "card-folder");
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), JSON.stringify({ scripts: { test: "fixture" }, devDependencies: { vitest: "*" }, dependencies: { "@linear/sdk": "*" } }));
  await attachAutomationWorkspace(fixture, project, folder);
  await homeConnectorDirectory(fixture.home);
  const longTitle = "📚".repeat(251);
  const bundle = contentBundle(packageAuthor(), { skills: [{ id: "review-tests" }, { id: "coverage-tests" }] }, (files, manifest) => {
    manifest.ui.locales = { default: "zh", available: ["zh"], text_prefix: "review-tools" };
    files["locales/zh.json"] = JSON.stringify({ format_version: 1, owner: manifest.plugin_uuid, locale: "zh",
      messages: { "review-tools.skill.review-tests.name": longTitle } });
  });
  const preview = await fixture.web.post<{ preview_id: string }>(base(project) + "/api/plugin-trust/install/preview", { bundle });
  await fixture.web.post(base(project) + "/api/plugin-trust/install/confirm", { preview_id: preview.preview_id, consent: true });
  const workId = await offerSkills(fixture, project, ["review-tests", "coverage-tests"]);
  const read = () => fixture.web.get<AssistantWorkView>(`${base(project)}/api/assistant/works/${workId}`);
  const view = await read();
  const card = view.cards.find(row => row.capability_id === automationAdoptionActions.adopt.capability_id)!;
  assert.ok(card, "the card is in the project's work for it");
  assert.equal(card.status, "ready");
  const adopt = card.fields.find(field => field.key === "adopt")!, never = card.fields.find(field => field.key === "never")!;
  assert.equal(adopt.multiple, true);
  assert.ok(adopt.options!.length >= 2 && adopt.options!.length <= 3, "at most three, the most worth having");
  assert.deepEqual(JSON.parse(adopt.raw!), adopt.options!.map(option => option.value), "all start ticked");
  assert.deepEqual(JSON.parse(never.raw!), [], "nothing is hidden unless ticked");
  assert.ok(adopt.options!.every(option => option.description), "each says where it comes from or why");
  assert.ok(adopt.options!.filter(option => /Linear/u.test(option.label)).length <= 1, "at most one connection");

  // Only the person runs it: no Agent can reach the adoption, and the card ran nothing yet.
  const agent = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
  await assert.rejects(fixture.host.actionClient(project.reference).invoke(agent, { ...automationAdoptionActions.adopt, provider_id: AUTOMATION_ADOPTION_PROVIDER_ID },
    { adopt: [], never: [], skill_state: "auto" }), { code: "actions.forbidden" });
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...SKILLS_PERMISSIONS] };
  const skills = async () => (await fixture.host.actionClient(project.reference).invoke(person, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] }).skills
    .filter(row => ["review-tests", "coverage-tests"].includes(row.ref.skill_id));
  assert.ok((await skills()).every(row => row.state === "off"));

  // Tick one skill and hide another; how skills are used is the person's pick.
  // SLIM-20: select the skill by its full display name as read back from the stored card.
  const on = adopt.options!.find(option => option.label === longTitle);
  const hide = adopt.options!.find(option => option.label === "coverage-tests");
  assert.ok(on && hide);
  const ran = await fixture.web.post<{ status: string; outcome?: unknown }>(`${base(project)}/api/assistant/works/${workId}/cards/${card.card_id}/run`,
    { revision: card.revision, values: { adopt: [on.value], never: [hide.value], skill_state: "manual" } });
  assert.equal(ran.status, "done", JSON.stringify(ran));
  const after = await skills();
  assert.equal(after.find(row => row.name === on.label)?.state, "manual", "the ticked skill is on, only when named");
  assert.equal(after.find(row => row.name === hide.label)?.state, "off", "the hidden one is not turned on");
  const report = await scan(fixture, project);
  assert.ok(report.preferences?.choices.some(choice => choice.id === hide.value && choice.choice === "hidden"), "「以后别再提」 is the project's preference (AUT-07)");

  // Undo turns back exactly what this adoption turned on (AUT-08).
  const undoable = (await read()).undoable?.find(row => row.state === "available");
  assert.ok(undoable, "the work offers to undo it");
  await fixture.web.post(`${base(project)}/api/assistant/works/${workId}/undo/${undoable.undo_id}`, {});
  assert.ok((await skills()).every(row => row.state === "off"), "nothing turned on is left behind");
  assert.equal((await read()).undoable?.find(row => row.undo_id === undoable.undo_id)?.state, "undone");
  const saved = readVersionedFile(AUTOMATION_OFFERS_FILE, offersFile(fixture.home));
  assert.ok(saved.status === "current");
  const record = saved.value.rows.find(row => row.project === project.project_id);
  assert.ok(record);
  assert.equal(record.offered.find(item => item.id === on.value)?.title, longTitle);
  assert.deepEqual(record.adoptions.flatMap(adoption => adoption.skills.map(skill => skill.title)), [longTitle]);

  const actor = await fixture.host.localPersonContext();
  const steps = await fixture.host.homeActionClient().invoke(actor, observationActions.recordsQuery,
    { use: "evaluation", project_id: project.project_id, work_ref: workId, fact: "automation.adoption" }) as ObservationQueryOutput;
  const enabled = after.find(row => row.name === on.label)!;
  assert.deepEqual(steps.records.map(row => [row.stage, row.subjects[0]?.id, row.subjects[0]?.version, row.detail.install_id]), [
    ["adopted", enabled.ref.skill_id, enabled.settings_revision, enabled.ref.install_id],
    ["undone", enabled.ref.skill_id, enabled.settings_revision, enabled.ref.install_id],
  ], "QRF-04: hiding a candidate does not count as adopting it");
  assert.equal(steps.records[0]!.detail.receipt_id, steps.records[1]!.detail.receipt_id);
});

for (const fromHome of [true, false]) test(`§7 AUT-06: ${fromHome ? "Home confirms a personal card" : "only its project confirms a project card"} and prepares the selected connection`, { timeout: 90_000 }, async t => {
  const fixture = await openTestHome(t);
  const other = await fixture.createProject("Other project");
  const project = fromHome ? { project_id: PERSONAL_SPACE_PROJECT_ID } : await fixture.createProject("Connection card");
  const folder = join(fixture.home, "linear-folder");
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), JSON.stringify({ dependencies: { "@linear/sdk": "*" } }));
  await attachAutomationWorkspace(fixture, project, folder);
  await homeConnectorDirectory(fixture.home);
  const first = await offer(fixture, project);
  assert.equal(first.offered, true);
  if (!first.offered) return;
  const view = await fixture.web.get<AssistantWorkView>(`${base(project)}/api/assistant/works/${first.work_id}`);
  const card = view.cards.find(row => row.capability_id === automationAdoptionActions.adopt.capability_id)!;
  const linear = card.fields.find(field => field.key === "adopt")!.options!.find(option => option.label === "Linear");
  assert.ok(linear, "the declared hint made Linear an option");
  assert.match(linear.description ?? "", /package\.json · @linear\/sdk/u, "the option says what in the project points at it");
  const run = (from: string) => fixture.web.post<{ status: string; presentation?: { pending_connection?: { authorization_id: string } } }>(
    `${from}/api/assistant/works/${first.work_id}/cards/${card.card_id}/run`, { revision: card.revision, values: { adopt: [linear.value], never: [], skill_state: "auto" } });
  await assert.rejects(run(base(other)), { code: "assistant.scope" });
  if (!fromHome) await assert.rejects(run(""), { code: "assistant.scope" });
  const path = (fromHome ? "" : base(project)) + `/api/assistant/works/${first.work_id}/cards/${card.card_id}/run`;
  const values = { adopt: [linear.value], never: [], skill_state: "auto" };
  await assert.rejects(fixture.web.post(path, { revision: [card.revision], values }), { code: "assistant.invalid" });
  await assert.rejects(fixture.web.post(path, { revision: card.revision, values: [] }), { code: "assistant.invalid" });
  const ran = await run(fromHome ? "" : base(project));
  assert.equal(ran.status, "done", JSON.stringify(ran));
  assert.ok(ran.presentation?.pending_connection?.authorization_id, "the result carries the connection to finish in the card");
  const accounts = withConnectorConnections(fixture.home, store => store.list().filter(row => row.service_id === "linear"), true) ?? [];
  assert.deepEqual(accounts, [], "nothing is connected until the person finishes it");
});

test("SCAF-02 AUT-06 a failed preference save restores the skill and cancels only the setup created by that adoption", { timeout: 60_000 }, async t => {
  const fixture = await openTestHome(t);
  await automationFitModel(t, fixture);
  for (const reuse of [false, true]) {
    const project = await fixture.createProject(`Write failure, reuse ${reuse}`);
    const sample = await adoptionSample(fixture, project);
    const request = { service_id: "linear", method: "token", display_name: "Linear", expected_revision: null };
    const setup = () => fixture.host.actionClient(project.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id,
      audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["connectors:management:write"] }, { capability_id: "connectors.setup.prepare" }, request) as Promise<{ authorization_id: string }>;
    const previous = reuse ? (await setup()).authorization_id : undefined;
    const preferences = join(fixture.home, "config", "automation-recommendations.json");
    await mkdir(preferences);
    try {
      const failed = await sample.run();
      assert.equal(failed.status, "failed", JSON.stringify(failed));
      assert.deepEqual(homeAgentDefinitions(fixture.home).skills.settings(project.project_id).map(row => row.state), ["off", "off"], "as the person had them");
      assert.deepEqual((await sample.read()).undoable ?? [], []);
    } finally {
      await rmdir(preferences);
    }
    const saved = JSON.parse(await readFile(offersFile(fixture.home), "utf8")) as { rows: Array<{ adoptions: unknown[] }> };
    assert.ok(saved.rows.every(row => row.adoptions.length === 0));
    assert.equal((await scan(fixture, project)).preferences?.choices.length, 0);
    using db = new DatabaseSync(homeSqlitePath(fixture.home, "home"), { readOnly: true });
    const rows = db.prepare("SELECT id, status FROM connector_authorization_results WHERE json_extract(initiator_json,'$.project_id')=?")
      .all(project.project_id) as Array<{ id: string; status: string }>;
    assert.equal(rows.length, 1, "the real setup owner ran before preferences failed");
    if (reuse) assert.deepEqual({ ...rows[0] }, { id: previous, status: "prepared" }, "the original pending request remains reusable");
    else assert.equal(rows[0]?.status, "cancelled");
    assert.deepEqual(withConnectorConnections(fixture.home, store => store.list("linear")), []);
  }
});

test("SCAF-02 SCAF-03 an interrupted adoption leaves an undo receipt which a fresh person request can use", { timeout: 60_000 }, async t => {
  let fault: (() => void) | undefined;
  const fixture = await openTestHome(t, { assertAccountCurrent: () => fault?.() });
  await automationFitModel(t, fixture);
  for (const code of ["actions.cancelled", "actions.forbidden"] as const) {
    const project = await fixture.createProject(`Adoption interrupted by ${code}`);
    const sample = await adoptionSample(fixture, project);
    const skills = () => homeAgentDefinitions(fixture.home).skills.settings(project.project_id);
    let reached = false;
    fault = () => {
      if (!skills().some(row => row.state === "auto")) return;
      reached = true;
      throw new ActionError(code, "Fixture stopped the original call after its skill write", { text_key: "" });
    };
    try {
      // The refusal keeps the fault's code; its words are the Workbench dictionary's, since the skill write could not be restored while the fault lasted.
      await assert.rejects(sample.run(), {
        code,
        message: pageTextForPacks("zh", [shippedPagePack("workbench", "zh")])("workbench.automation-adoption.reconcile-skills"),
      });
    } finally { fault = undefined; }
    assert.ok(reached, "the skill owner committed before the fault");
    assert.equal(skills().filter(row => row.state === "auto").length, 1);
    assert.equal((await scan(fixture, project)).preferences?.choices.length, 0);
    const work = await sample.read(), undo = work.undoable?.find(row => row.state === "available");
    assert.ok(undo, "a durable work receipt exists for the skill which already changed");
    const saved = await fixture.web.post<AssistantWorkView>(sample.path + "/undo/" + undo.undo_id, {});
    assert.equal(saved.undoable?.find(row => row.undo_id === undo.undo_id)?.state, "undone");
    assert.deepEqual(skills().map(row => row.state), ["off", "off"], "as the person had them");
    const viewer = await fixture.host.localPersonContext();
    const records = await fixture.host.homeActionClient().invoke(viewer, observationActions.recordsQuery,
      { use: "evaluation", project_id: project.project_id, fact: "automation.adoption" }) as ObservationQueryOutput;
    assert.deepEqual(records.records.map(row => row.stage), ["adopted","undone"], "the committed partial change and its later reversal remain attributable");
  }
});

test("SCAF-02 AUT-06 a downstream preparation failure after a skill write restores the skill", { timeout: 60_000 }, async t => {
  let failPrepare: (() => void) | undefined;
  const fixture = await openTestHome(t, { assertAccountCurrent: () => failPrepare?.() });
  await automationFitModel(t, fixture);
  const project = await fixture.createProject("Setup refused after skill commit");
  const sample = await adoptionSample(fixture, project);
  const skills = () => homeAgentDefinitions(fixture.home).skills.settings(project.project_id);
  let reached = false;
  failPrepare = () => {
    if (!skills().some(row => row.state === "auto")) return;
    reached = true;
    failPrepare = undefined;
    throw new ActionError("actions.service_unavailable", "Fixture preparation failed after skill commit", { text_key: "" });
  };
  try { assert.equal((await sample.run()).status, "failed"); }
  finally { failPrepare = undefined; }
  assert.ok(reached);
  assert.deepEqual(skills().map(row => row.state), ["off", "off"], "as the person had them");
  assert.deepEqual((await sample.read()).undoable ?? [], []);
  assert.equal((await scan(fixture, project)).preferences?.choices.length, 0);
});

test("SCAF-03 AUT-08 undo preserves a previously enabled skill and a skill the person edited afterward", { timeout: 60_000 }, async t => {
  const fixture = await openTestHome(t), project = await fixture.createProject("Preserve original skills");
  await automationFitModel(t, fixture);
  const sample = await adoptionSample(fixture, project);
  const client = fixture.host.actionClient(project.reference), person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id,
    audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...SKILLS_PERMISSIONS] };
  const skills = async () => (await client.invoke(person, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] }).skills;
  const set = (skill: SkillCatalogEntry, state: "manual" | "auto") => client.invoke(person, skillCatalogActions.setState,
    { scope: "project", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state });
  const named = (rows: SkillCatalogEntry[], label: string) => rows.find(row => row.name === label)!;
  await set(named(await skills(), sample.on.label), "manual");
  const before = named(await skills(), sample.on.label);
  const result = await sample.run({ adopt: [sample.on.value, sample.hide.value], never: [], skill_state: "auto" });
  assert.equal(result.status, "done");
  const adopted = named(await skills(), sample.hide.label);
  assert.equal(adopted.state, "auto");
  await set(adopted, "manual");
  const edited = named(await skills(), sample.hide.label);
  const undo = (await sample.read()).undoable?.find(row => row.state === "available");
  assert.ok(undo);
  const after = await fixture.web.post<AssistantWorkView>(sample.path + "/undo/" + undo.undo_id, {}), current = await skills();
  assert.equal(after.undoable?.find(row => row.undo_id === undo.undo_id)?.state, "undone");
  assert.match(after.undoable?.find(row => row.undo_id === undo.undo_id)?.detail ?? "", /修改|changed/u);
  assert.deepEqual([named(current, sample.on.label).state, named(current, sample.on.label).settings_revision], ["manual", before.settings_revision]);
  assert.deepEqual([named(current, sample.hide.label).state, named(current, sample.hide.label).settings_revision], ["manual", edited.settings_revision]);
});

test("AUT-08 undo leaves on a skill that a scene adopted since still uses", { timeout: 60_000 }, async t => {
  const fixture = await openTestHome(t), project = await fixture.createProject("Shared skill");
  await automationFitModel(t, fixture);
  const sample = await adoptionSample(fixture, project);
  const caller = await fixture.host.localPersonContext(project.reference), user = bindActionClient(fixture.host.actionClient(project.reference), () => caller);
  const named = async () => (await user.invoke(skillCatalogActions.list, {})).skills.find(row => row.name === sample.on.label)!;
  assert.equal((await sample.run({ adopt: [sample.on.value], never: [], skill_state: "auto" })).status, "done");
  const { pack, ref, settings_revision: revision } = await named();
  // The scene finds the skill on and writes nothing, so the skill's own revision says nothing of it.
  const adopted = await adopt(user, scene({ method: { kind: "skill", skill: { pack: pack.plugin_id, skill_id: ref.skill_id }, state: "auto" }, inbox: plugin(builtinPluginUuid("inbox")) }), "shared-skill");
  assert.equal(states(adopted.applied.steps).method, "reused");
  const subject = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id };
  const uses = (where = subject, seen = revision) => sceneUsesSkill(fixture.home, where, { ...ref, revision: seen });
  assert.deepEqual([uses(), uses({ ...subject, project_id: "another-project" }), uses(subject, revision + 1)], [true, false, false]);
  const undo = (await sample.read()).undoable?.find(row => row.state === "available");
  assert.ok(undo);
  const after = await fixture.web.post<AssistantWorkView>(sample.path + "/undo/" + undo.undo_id, {});
  const sceneUsesDetail = after.undoable?.find(row => row.undo_id === undo.undo_id)?.detail ?? "";
  assert.ok(
    sceneUsesDetail.includes(pageTextForPacks("zh", [shippedPagePack("workbench", "zh")])("workbench.automation-adoption.scene-uses")),
    sceneUsesDetail,
  );
  assert.equal((await named()).state, "auto");
  await user.invoke(blueprintActions.revert, { adoption_id: adopted.applied.adoption_id, request_id: "let-go" });
  assert.equal(uses(), false);
  assert.equal((await named()).state, "auto", "the suggestion was taken back already and the scene had written nothing, so the skill stays on: the reason said where to turn it off");
});

test("AUT-08 undo turns off a skill the person had turned off since the scene, which the suggestion turned on again", { timeout: 60_000 }, async t => {
  const fixture = await openTestHome(t), project = await fixture.createProject("Skill turned off after a scene");
  await automationFitModel(t, fixture);
  const sample = await adoptionSample(fixture, project);
  const caller = await fixture.host.localPersonContext(project.reference), user = bindActionClient(fixture.host.actionClient(project.reference), () => caller);
  const named = async () => (await user.invoke(skillCatalogActions.list, {})).skills.find(row => row.name === sample.on.label)!;
  const { pack, ref } = await named();
  const adopted = await adopt(user, scene({ method: { kind: "skill", skill: { pack: pack.plugin_id, skill_id: ref.skill_id }, state: "auto" }, inbox: plugin(builtinPluginUuid("inbox")) }), "scene-first");
  assert.equal(states(adopted.applied.steps).method, "modified");
  await user.invoke(skillCatalogActions.setState, { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state: "off" });
  assert.equal((await sample.run({ adopt: [sample.on.value], never: [], skill_state: "auto" })).status, "done");
  assert.equal((await named()).state, "auto");
  const undo = (await sample.read()).undoable?.find(row => row.state === "available");
  assert.ok(undo);
  await fixture.web.post(sample.path + "/undo/" + undo.undo_id, {});
  assert.equal((await named()).state, "off");
});

/** One publisher for the sample pack: the Home's one install table holds one installation of a plugin id, shared by the projects that enable it (batch 109-3). */
const samplePublisher = packageAuthor();

async function installSamplePack(fixture: TestHome, project: TestProject) {
  const bundle = contentBundle(samplePublisher, { skills: [{ id: "review-tests" }, { id: "coverage-tests" }] }), plugin = base(project) + "/api/plugin-trust/install";
  const preview = await fixture.web.post<{ preview_id: string }>(plugin + "/preview", { bundle });
  await fixture.web.post(plugin + "/confirm", { preview_id: preview.preview_id, consent: true });
}

async function adoptionSample(fixture: TestHome, project: TestProject) {
  const folder = join(fixture.home, `workspace-${project.project_id}`);
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), JSON.stringify({ devDependencies: { vitest: "*" }, dependencies: { "@linear/sdk": "*" } }));
  await attachAutomationWorkspace(fixture, project, folder);
  await installSamplePack(fixture, project);
  const path = base(project) + "/api/assistant/works/" + await offerSkills(fixture, project, ["review-tests", "coverage-tests"]);
  const read = () => fixture.web.get<AssistantWorkView>(path);
  const [card] = (await read()).cards;
  assert.ok(card);
  const choices = card.fields.find(field => field.key === "adopt")?.options ?? [];
  const linear = choices.find(row => row.label === "Linear");
  const [on, hide] = choices.filter(row => row !== linear);
  assert.ok(linear && on && hide);
  return { path, read, on, hide, run: (values = { adopt: [on.value, linear.value], never: [hide.value], skill_state: "auto" }) =>
    fixture.web.post<{ status: string }>(path + "/cards/" + card.card_id + "/run", { revision: card.revision, values }) };
}

test("B61 P1-E5: Home-scoped skill packs can be adopted and undone per project, while CLI-only services stay off the proactive card", { timeout: 120_000 }, async t => {
  const fixture = await openTestHome(t);
  await automationFitModel(t, fixture);
  const project = await fixture.createProject("Home skill & CLI");
  const other = await fixture.createProject("Other untouched");
  const folder = join(fixture.home, "home-skill-cli");
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), JSON.stringify({ scripts: { test: "fixture" }, devDependencies: { vitest: "*" } }));
  await attachAutomationWorkspace(fixture, project, folder);

  // 1. Register a CLI-only service (no token, no ready OAuth) and verify offerProjectAutomation never puts CLI-only or MCP-only services onto a proactive card.
  const registry = await homeIntegrationRegistry(fixture.home);
  const attached = registry.attach(serviceInstance({
    plugin_uuid: "a7d2b72b-0aed-4273-9b68-82bb9fe11e8d",
    name: "CLI Only Fixture",
    publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./plugin.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    runtime: { scope: "home" },
    connection_services: [{
      service_id: "cli-only-fixture",
      title: "CLI Only Service",
      group_id: "work",
      summary: "CLI-only service fixture",
      auth_kind: "none",
      auth: { methods: registry.connectionService("github")!.declaration.auth.methods.filter(method => method.kind === "cli") },
      capabilities: [{ label: "阅读", fulfillment: "live" }],
      project_hints: { files: ["cli-only.marker"] },
    }],
    integrations: [{ integration_id: "cli-only-fixture", kind: "source", service_id: "cli-only-fixture" }],
  }, "install-cli-only"));
  assert.equal(attached, true);

  let placedCards = 0;
  const cliOnlyReport: AutomationReport = {
    evidence: [{ workspace_id: "ws-cli", workspace: "home-skill-cli", path: "cli-only.marker", hints: [{ service_id: "cli-only-fixture", kind: "file", hint: "cli-only.marker" }] }],
    groups: [{
      category: "connections",
      suggestions: [{
        id: "connection:cli-only-fixture",
        category: "connections",
        title: "CLI Only Service",
        confidence: "high",
        reason: "CLI-only service",
        effect: "Reads via CLI",
        requirements: ["CLI login"],
        risk: "Uses CLI rules",
        evidence: [{ workspace_id: "ws-cli", workspace: "home-skill-cli", path: "cli-only.marker", hints: [{ service_id: "cli-only-fixture", kind: "file", hint: "cli-only.marker" }] }],
        next: { kind: "connection", service_id: "cli-only-fixture" },
      }, {
        id: "connection:loom",
        category: "connections",
        title: "Loom",
        confidence: "high",
        reason: "MCP-only service",
        effect: "Reads via MCP",
        requirements: ["MCP"],
        risk: "Uses MCP rules",
        evidence: [{ workspace_id: "ws-cli", workspace: "home-skill-cli", path: "cli-only.marker" }],
        next: { kind: "connection", service_id: "loom" },
      }],
    }],
    gaps: [],
    preferences: null,
    save_token: "save-token-cli-only",
  };
  const cliOffer = await offerProjectAutomation(
    fixture.home,
    { actor: LOCAL_PERSON_ACTOR_ID, project: project.project_id, incarnation: "inc-cli-only" },
    cliOnlyReport,
    {
      place: async () => {
        placedCards += 1;
        return { work_id: "unexpected" };
      },
    },
    () => {},
  );
  assert.deepEqual(cliOffer, { offered: false, reason: "nothing-new" }, "CLI-only and MCP-only services are excluded from proactive adoption cards");
  assert.equal(placedCards, 0);

  // 2. Install a skill pack at Home scope (not project scope), then offer & adopt in project: succeeds and stays isolated to this project.
  const homeBundle = contentBundle(packageAuthor(), { scope: "home", skills: [{ id: "home-review-tests" }] });
  const preview = await fixture.web.post<{ preview_id: string }>(base(project) + "/api/plugin-trust/install/preview", { bundle: homeBundle });
  await fixture.web.post(base(project) + "/api/plugin-trust/install/confirm", { preview_id: preview.preview_id, consent: true });
  await addProjectPlugin(fixture.web, project.project_id, homeBundle.payload.manifest.plugin_uuid);
  const workPath = `${base(project)}/api/assistant/works/${await offerSkills(fixture, project, ["home-review-tests"], null)}`;
  const view = await fixture.web.get<AssistantWorkView>(workPath);
  const card = view.cards.find(row => row.capability_id === automationAdoptionActions.adopt.capability_id)!;
  const options = card.fields.find(field => field.key === "adopt")!.options ?? [];
  assert.equal(options.some(option => /CLI Only Service|Loom/u.test(option.label)), false, "CLI-only service is never placed on the proactive card");
  assert.equal(options.length, 1);

  const ran = await fixture.web.post<{ status: string }>(
    `${workPath}/cards/${card.card_id}/run`,
    { revision: card.revision, values: { adopt: [options[0]!.value], never: [], skill_state: "auto" } },
  );
  assert.equal(ran.status, "done", JSON.stringify(ran));

  const listSkillsIn = async (targetProject: TestProject | null) => {
    const client = targetProject ? fixture.host.actionClient(targetProject.reference) : fixture.host.homeActionClient();
    const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: targetProject?.project_id ?? null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...SKILLS_PERMISSIONS] };
    return ((await client.invoke(caller, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] }).skills)
      .find(row => row.ref.skill_id === "home-review-tests");
  };
  assert.equal((await listSkillsIn(project))?.state, "auto", "Home-scoped skill pack enabled for this project");
  assert.equal((await listSkillsIn(other))?.state, "off", "other project stays off");
  assert.equal((await listSkillsIn(null))?.state, "off", "Home scope stays off");

  const undoable = (await fixture.web.get<AssistantWorkView>(workPath)).undoable?.find(row => row.state === "available");
  assert.ok(undoable);
  await fixture.web.post(`${workPath}/undo/${undoable.undo_id}`, {});
  assert.equal((await listSkillsIn(project))?.state, "off", "undo turns the Home-scoped skill pack back off for this project");
});

// A signed package runs only in the macOS sandbox: the macOS CI job runs this case.
test("BLIND-28 saves an automation report only to the document plugin the person selects in this project", { ...sandboxTimeout, timeout: 95_000 }, async t => {
  const fixture = await openTestHome(t);
  await automationFitModel(t, fixture);
  const project = await fixture.createProject("Multi-document save target", [builtinPluginUuid("pages")]);
  const folder = join(fixture.home, "multi-doc-project");
  await mkdir(folder);
  await writeFile(join(folder, "package.json"), JSON.stringify({ dependencies: { "@linear/sdk": "*" } }));
  await attachAutomationWorkspace(fixture, project, folder);
  await homeConnectorDirectory(fixture.home);

  const pagesId = "94020ba8-1177-4976-a21a-f2ee58b702e2";
  const bundle = codeBundle(undefined, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start({ services }) {
      const notes = () => JSON.parse(services.storage.get("notes") ?? "[]");
      return { views: [], actions: [
        { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: () => notes() },
        { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, version: 1, handle: (_caller, input) => {
          const id = input.request_id, rows = notes();
          if (!rows.some(row => row.id === id)) {
            rows.push({ id, text: input.markdown });
            services.storage.set("notes", JSON.stringify(rows));
          }
          return { parts: [{ subject: { kind: "note", id }, open: { surface: ${JSON.stringify(manifest.plugin_uuid)}, id, title: input.title } }] };
        } }
      ] };
    } };`;
    withStage(files, manifest);
    return { ...manifest, actions: manifest.actions!.map(def => def.capability_id !== PACKAGE_ACTIONS.add ? def : {
      ...def, action: { ...def.action, audiences: ["user"], subject_kinds: ["note"],
        input_schema: ONBOARDING_DOCUMENTS_INPUT_SCHEMA, output_schema: ONBOARDING_DOCUMENTS_RESULT_SCHEMA,
        intake: { intake_id: "notes.documents", item_kind: "note", accepts: [{ kind: "documents" }] } },
    }) };
  });
  const preview = await fixture.web.post<{ preview_id: string }>(base(project) + "/api/plugin-trust/install/preview", { bundle });
  await fixture.web.post(base(project) + "/api/plugin-trust/install/confirm", { preview_id: preview.preview_id, consent: true });
  const other = await fixture.createProject("Pages only", [builtinPluginUuid("pages")]);

  await fixture.host.closeProject(project.reference);
  const save_token = (await scan(fixture, project)).save_token;
  const choice = await fixture.web.post<AutomationReportSaveResult>(recommendations(project) + "/save", { save_token });
  assert.ok("status" in choice && choice.status === "selection_required");
  assert.deepEqual(choice.candidates.map(item => item.plugin_uuid).sort(), [pagesId, PACKAGE_PLUGIN_ID].sort());
  assert.equal(choice.candidates.find(item => item.plugin_uuid === PACKAGE_PLUGIN_ID)?.name, bundle.payload.manifest.name);

  const otherToken = (await scan(fixture, other)).save_token;
  await assert.rejects(
    fixture.web.post(recommendations(other) + "/save", { save_token: otherToken, plugin_uuid: PACKAGE_PLUGIN_ID }),
    { code: "actions.input_invalid" },
  );
  const pages = async (id: string) => (await fixture.web.get<{ items: { id: string }[] }>(`/projects/${id}/api/plugins/${pagesId}/pages`)).items;
  const client = fixture.host.actionClient(project.reference), caller = person(project.project_id);
  const list = async () => await operate(client, caller, await operationsOf(client, caller), "notes.list", {}) as { id: string; text: string }[];
  assert.deepEqual(await list(), []);
  assert.deepEqual(await pages(project.project_id), []);
  assert.deepEqual(await pages(other.project_id), []);

  const saved = await fixture.web.post<AutomationReportSaveResult>(
    recommendations(project) + "/save",
    { save_token: (await scan(fixture, project)).save_token, plugin_uuid: PACKAGE_PLUGIN_ID },
  );
  assert.ok(!("status" in saved), `expected saved document result, got ${JSON.stringify(saved)}`);
  const notes = await list();
  assert.equal(notes.length, 1);
  assert.ok(notes[0]!.text.includes("Linear"));
  assert.deepEqual(await pages(project.project_id), [], "selecting the third-party document plugin leaves Pages untouched");
  assert.deepEqual(await pages(other.project_id), []);
});
